"""Fixed-topology message passing and a shared dynamic-action scoring head.

Desktop inference uses NumPy. Offline GPU inference and training use the
same forward pass. Both the GNN and its matched control see identical features.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, NamedTuple

import numpy as np

HIDDEN = 64
LAYERS = 3


@dataclass(frozen=True, slots=True)
class Layout:
    schema: str
    observation_width: int
    global_dim: int
    node_dim: int
    tile_dim: int
    action_dim: int
    node_tile: np.ndarray  # (54, 19)
    neighbors: np.ndarray  # (54, 3), padded slots masked by the final road channel
    edge_index: np.ndarray  # (54, 3), 72 denotes no edge


@dataclass(frozen=True, slots=True)
class Batch:
    globals: np.ndarray
    nodes: np.ndarray
    tiles: np.ndarray
    roads: np.ndarray
    actions: np.ndarray
    refs: np.ndarray  # (sum(K), 3) endpoints and tile
    owner: np.ndarray  # which observation each legal action belongs to


class TensorBatch(NamedTuple):
    """Same fields as Batch, backed by tensors from the optional runtime."""

    globals: Any
    nodes: Any
    tiles: Any
    roads: Any
    actions: Any
    refs: Any  # (sum(K), 3) endpoints and tile
    owner: Any  # which observation each legal action belongs to


def weight_shapes(layout: Layout) -> dict[str, tuple[int, ...]]:
    h = HIDDEN
    shapes: dict[str, tuple[int, ...]] = {
        "globals": (layout.global_dim, h),
        "global_out": (h, h),
        "nodes": (layout.node_dim, h),
        "tiles": (layout.tile_dim, h),
        "joint": (5 * h + layout.action_dim, 2 * h),
        "decision": (2 * h, h),
        "score": (h, 1),
    }
    for i in range(LAYERS):
        shapes.update(
            {
                f"message{i}": (h, h),
                f"gate{i}": (5, h),
                f"update{i}": (2 * h, h),
                f"out{i}": (h, h),
                f"scale{i}": (h,),
                f"shift{i}": (h,),
            }
        )
    return shapes


def initial_weights(layout: Layout, seed: int) -> dict[str, np.ndarray]:
    rng = np.random.default_rng(seed)
    params = {}
    for name, shape in weight_shapes(layout).items():
        if name.startswith("scale"):
            w = np.ones(shape, dtype=np.float32)
        elif name.startswith("shift"):
            w = np.zeros(shape, dtype=np.float32)
        else:
            w = rng.standard_normal(shape, dtype=np.float32) * np.float32(shape[0] ** -0.5)
        params[name] = w
    return params


class Forward:
    """The optional tensor backend is provided by offline campaign processes.

    The constants never cross the CPU/device boundary again after construction.
    Padding maps to an explicit zero gate instead of an artificial coast road.
    """

    def __init__(
        self,
        layout: Layout,
        *,
        graph: bool,
        torch: Any = None,
        device: str = "cpu",
    ) -> None:
        self.torch = torch
        self.device = device
        self.nt = self.tensor(layout.node_tile)
        self.edge_index = self.tensor(layout.edge_index)
        # The MLP control applies the same residual blocks to each node itself.
        # It still sees its incident road owners, but no neighbors' embeddings.
        own = np.repeat(np.arange(54, dtype=np.int64)[:, None], 3, axis=1)
        self.src = self.tensor(layout.neighbors if graph else own)
        self.zero = self.tensor(np.zeros((1, HIDDEN), dtype=np.float32))

    def tensor(self, x: Any) -> Any:
        if self.torch is None or self.torch.is_tensor(x):
            return x
        return self.torch.as_tensor(x).to(self.device, non_blocking=True)

    def __call__(
        self, weights: dict[str, Any], batch: Batch | TensorBatch, mean: Any, std: Any
    ) -> Any:
        """Return one unnormalized logit per supplied action, in input order."""
        torch = self.torch
        cat = np.concatenate if torch is None else torch.cat
        relu = _relu if torch is None else torch.relu
        x = (self.tensor(batch.globals) - mean) / std
        x = np.clip(x, -8, 8) if torch is None else x.clamp(-8, 8)
        context = relu(relu(x @ weights["globals"]) @ weights["global_out"])
        land = relu(self.tensor(batch.tiles) @ weights["tiles"])
        h: Any = relu(
            self.tensor(batch.nodes) @ weights["nodes"] + (self.nt @ land) / 3 + context[:, None, :]
        )
        owners = self.tensor(batch.roads)[:, self.edge_index]
        for i in range(LAYERS):
            # Each neighbor's representation is modulated by its own road.
            mask = cat((weights[f"gate{i}"], self.zero), 0)[owners]
            messages = (h @ weights[f"message{i}"])[:, self.src] * mask
            joined = cat((h, messages.sum(2) / 3), 2)
            h = h + relu(joined @ weights[f"update{i}"]) @ weights[f"out{i}"]
            if torch is None:
                centered = h - h.mean(2, keepdims=True)
                h = centered / np.sqrt((centered * centered).mean(2, keepdims=True) + 1e-5)
            else:
                h = torch.nn.functional.layer_norm(h, (HIDDEN,))
            h = h * weights[f"scale{i}"] + weights[f"shift{i}"]
        peak = h.max(1) if torch is None else h.amax(1)
        summary = cat((h.mean(1), peak, context), 1)
        pad = h[:, :1] * 0
        sites = cat((h, pad), 1)
        hexes = cat((land + self.nt.T @ h / 6, pad), 1)
        # -1 indexes the padding row, for actions without spatial references.
        owner = self.tensor(batch.owner)
        u, v, tile = self.tensor(batch.refs).T
        left = sites[owner, u]
        right = sites[owner, v]
        combined = cat(
            (
                left + right + hexes[owner, tile],
                abs(left - right),
                summary[owner],
                self.tensor(batch.actions),
            ),
            1,
        )
        joint = relu(combined @ weights["joint"])
        return (relu(joint @ weights["decision"]) @ weights["score"]).reshape(-1)


def _relu(a: np.ndarray) -> np.ndarray:
    return np.asarray(np.maximum(a, 0))


def probabilities(logits: np.ndarray, offsets: np.ndarray) -> np.ndarray:
    """Stable softmax over each variable-length menu, never over distinct roots."""
    sizes = np.diff(offsets)
    if (
        len(offsets) < 2
        or offsets[0] != 0
        or offsets[-1] != len(logits)
        or np.any(sizes <= 0)
        or not np.isfinite(logits).all()
    ):
        raise ValueError("expected a nonempty, finite score list for every decision")
    scores = np.asarray(logits, dtype=np.float64)
    shift = np.maximum.reduceat(scores, offsets[:-1])
    e = np.exp(scores - np.repeat(shift, sizes))
    return np.asarray(e / np.repeat(np.add.reduceat(e, offsets[:-1]), sizes))
