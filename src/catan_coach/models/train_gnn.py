"""Imitate legal choices on variable-length menus, streaming one shard at a time.

Training and GPU scoring import PyTorch lazily. Checkpoints are data-only NPZ
arrays shared with desktop inference. No test or calibration split is read here.
"""

from __future__ import annotations

import hashlib
import io
import json
import math
import os
import time
from collections.abc import Iterator, Sequence
from dataclasses import dataclass
from importlib import import_module
from pathlib import Path
from typing import TYPE_CHECKING, Any
from uuid import uuid4

import numpy as np

from catan_coach.models.cuda_policy import CudaPolicy
from catan_coach.models.gnn import Batch, Forward, TensorBatch, initial_weights
from catan_coach.models.gnn_model import GnnModel

if TYPE_CHECKING:
    from catan_coach.engine.cuda_graph import CudaGraph
    from catan_coach.engine.graph_features import GraphEncoder


@dataclass(frozen=True, slots=True)
class _Shard:
    observations: np.ndarray
    actions: np.ndarray
    offsets: np.ndarray
    targets: np.ndarray
    weights: np.ndarray

    @property
    def eligible(self) -> np.ndarray:
        return np.flatnonzero((self.weights > 0) & (np.diff(self.offsets) > 1))


def _read(path: Path, encoder: GraphEncoder) -> _Shard:
    with np.load(path, allow_pickle=False) as data:
        if "schema" not in data or str(data["schema"].item()) != encoder.layout.schema:
            raise ValueError(f"incompatible graph corpus schema in {path}")
        obs = data["observations"].astype(np.float32, copy=False)
        actions = data["actions"]
        offsets = data["offsets"]
        targets = data["targets"].astype(np.float32, copy=False)
        weights = data["weights"].astype(np.float32, copy=False)
    n = len(obs)
    if (
        obs.shape != (n, encoder.layout.observation_width)
        or actions.shape != (len(actions), 15)
        or actions.dtype.kind not in "iu"
        or targets.shape != (len(actions),)
        or weights.shape != (n,)
        or offsets.dtype.kind not in "iu"
        or offsets.shape != (n + 1,)
        or offsets[0] != 0
        or offsets[-1] != len(actions)
        or np.any(offsets[1:] <= offsets[:-1])
        or any(not np.isfinite(v).all() for v in (obs, targets, weights))
        or np.any(targets < 0)
        or np.any(weights < 0)
    ):
        raise ValueError(f"invalid decision arrays in {path}")
    offsets = offsets.astype(np.int64, copy=False)
    sums = np.add.reduceat(targets, offsets[:-1])
    if not np.all((sums == 0) | np.isclose(sums, 1, atol=1e-5)):
        raise ValueError(f"invalid target probabilities in {path}")
    weights[sums == 0] = 0
    return _Shard(obs, actions, offsets, targets, weights)


def _join(shards: list[_Shard]) -> _Shard:
    if len(shards) == 1:
        return shards[0]
    counts = np.concatenate([np.diff(s.offsets) for s in shards])
    return _Shard(
        np.vstack([s.observations for s in shards]),
        np.vstack([s.actions for s in shards]),
        np.r_[0, np.cumsum(counts)],
        np.concatenate([s.targets for s in shards]),
        np.concatenate([s.weights for s in shards]),
    )


def _shards(paths: Sequence[Path], encoder: GraphEncoder) -> Iterator[_Shard]:
    """Pool neighboring files for cross-game shuffling without holding the full corpus."""
    ready: list[_Shard] = []
    size = 0
    for path in paths:
        shard = _read(path, encoder)
        if not len(shard.eligible):
            continue
        ready.append(shard)
        size += len(shard.weights)
        if size >= 4096:
            yield _join(ready)
            ready = []
            size = 0
    if ready:
        yield _join(ready)


def _stats(paths: Sequence[Path], encoder: GraphEncoder) -> tuple[np.ndarray, np.ndarray, int]:
    """Fit standardization using eligible *training* rows. Never sample other splits."""
    total = np.zeros(encoder.layout.global_dim, dtype=np.float64)
    squares = np.zeros_like(total)
    valid = np.zeros_like(total)
    distances = np.searchsorted(encoder.global_columns, encoder.distance)
    missing = np.searchsorted(
        encoder.global_columns, np.arange(encoder.raw_width, encoder.context_start)
    )
    count = 0
    for shard in _shards(paths, encoder):
        # Index global columns only, not all possible observations at once.
        x = shard.observations[np.ix_(shard.eligible, encoder.global_columns)].astype(np.float64)
        total += x.sum(0)
        squares += np.square(x).sum(0)
        valid += len(x)
        valid[distances] -= x[:, missing].sum(0)
        count += len(x)
    if not count:
        raise ValueError("no eligible training decisions")
    mean = total / np.maximum(valid, 1)
    std = np.sqrt(np.maximum(squares / np.maximum(valid, 1) - mean**2, 0))
    std[std < 1e-5] = 1
    return mean.astype(np.float32), std.astype(np.float32), count


def _blocks(
    paths: Sequence[Path],
    encoder: GraphEncoder,
    size: int,
    rng: np.random.Generator | None = None,
) -> Iterator[tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray]]:
    order = list(paths)
    if rng is not None:
        rng.shuffle(order)
    for shard in _shards(order, encoder):
        indices = shard.eligible
        if rng is not None:
            rng.shuffle(indices)
        for i in range(0, len(indices), size):
            idx = indices[i : i + size]
            starts = shard.offsets[idx]
            sizes = shard.offsets[idx + 1] - starts
            boundaries = np.r_[0, np.cumsum(sizes)]
            take = np.arange(boundaries[-1]) + np.repeat(starts - boundaries[:-1], sizes)
            yield (
                shard.observations[idx],
                shard.actions[take],
                boundaries,
                shard.targets[take],
                shard.weights[idx],
            )


def _batches(
    paths: Sequence[Path],
    encoder: GraphEncoder,
    batch_size: int,
    rng: np.random.Generator | None = None,
) -> Iterator[tuple[Batch, np.ndarray, np.ndarray, np.ndarray]]:
    for obs, actions, offsets, y, w in _blocks(paths, encoder, batch_size, rng):
        yield encoder.prepare(obs, actions, offsets), offsets, y, w


def _training_batches(
    paths: Sequence[Path],
    encoder: GraphEncoder,
    batch_size: int,
    rng: np.random.Generator,
    cuda: CudaGraph | None,
) -> Iterator[tuple[Batch | TensorBatch, Any, Any]]:
    if cuda is None:
        for batch, _, y, w in _batches(paths, encoder, batch_size, rng):
            yield batch, y, w
    else:
        # Never change the grouping or the order of optimizer updates. Cap
        # staging allocations independently of the number of training games.
        size = batch_size * max(1, 4096 // batch_size)
        for block in _blocks(paths, encoder, size, rng):
            yield from cuda.batches(*block, batch_size)


def _loss(
    torch: Any, forward: Forward, logits: Any, owner: Any, targets: np.ndarray, weights: np.ndarray
) -> Any:
    # Segment log-softmax. An unlisted candidate can never affect the normalizer.
    y = forward.tensor(targets)
    w = forward.tensor(weights)
    peak = torch.zeros_like(w).scatter_reduce_(
        0, owner, logits.detach(), reduce="amax", include_self=False
    )
    centered = logits - peak[owner]
    z = torch.zeros_like(w).scatter_add_(0, owner, centered.exp())
    logp = centered - z.log()[owner]
    return -(y * logp * w[owner]).sum() / w.sum()


def _dev(
    model: GnnModel,
    paths: list[Path],
    encoder: GraphEncoder,
    batch_size: int,
    device: str = "cpu",
) -> dict[str, Any]:
    from catan_coach.engine.action_encoding import ACTION_TYPES

    if device not in ("cpu", "cuda"):
        raise ValueError("unknown validation device")
    scorer = CudaPolicy(model) if device == "cuda" else model
    totals = np.zeros((len(ACTION_TYPES), 3), dtype=np.int64)
    count = 0
    loss = weight = 0.0
    for batch, offsets, target, w in _batches(paths, encoder, batch_size):
        pred = scorer.predict(batch, offsets)
        loss += float(-(np.log(np.maximum(pred, 1e-30)) * target * w[batch.owner]).sum())
        weight += float(w.sum())
        starts = offsets[:-1]
        # Stable tie-break by menu order. All equivalent winning starts get credit.
        best = np.maximum.reduceat(pred, starts)
        tied = pred == best[batch.owner]
        choice = np.minimum.reduceat(np.where(tied, np.arange(len(pred)), len(pred)), starts)
        ok = target[choice] > 0
        max_accepted = np.maximum.reduceat(np.where(target > 0, pred, -1.0), starts)
        rank = 1 + np.add.reduceat((pred > max_accepted[batch.owner]).astype(np.int64), starts)
        representative = starts + np.array(
            [int(np.argmax(target[a:b])) for a, b in zip(starts, offsets[1:], strict=True)]
        )
        kinds = batch.actions[representative, : len(ACTION_TYPES)].argmax(1)
        np.add.at(totals[:, 0], kinds, 1)
        np.add.at(totals[:, 1], kinds, ok)
        np.add.at(totals[:, 2], kinds, rank <= 4)
        count += len(starts)
    if not count or not weight:
        raise ValueError("no eligible development decisions")
    return {
        "count": count,
        "loss": loss / weight,
        "top1": float(totals[:, 1].sum() / count),
        "top4": float(totals[:, 2].sum() / count),
        "by_action": {
            name: {"count": int(n), "top1": float(correct / n), "top4": float(near / n)}
            for name, (n, correct, near) in zip(ACTION_TYPES, totals, strict=True)
            if n
        },
    }


def evaluate_policy(
    files: list[Path], model_path: Path, *, batch_size: int = 128, device: str = "cpu"
) -> dict[str, Any]:
    """Apply a frozen checkpoint to one explicitly chosen set of board groups."""
    from catan_coach.engine.graph_features import graph_encoder

    encoder = graph_encoder()
    model = GnnModel.from_bytes(Path(model_path).read_bytes(), encoder.layout)
    return _dev(model, files, encoder, batch_size, device)


def _checkpoint(path: Path, torch: Any, payload: dict[str, Any]) -> None:
    """Write a complete epoch atomically. Optimizer state never enters a deployable file."""
    stream = io.BytesIO()
    torch.save(payload, stream)
    blob = stream.getvalue()
    tmp = path.with_name(f"{path.name}.{uuid4().hex}.tmp")
    try:
        path.parent.mkdir(exist_ok=True, parents=True)
        tmp.write_bytes(hashlib.sha256(blob).digest() + blob)
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


def _restore(path: Path, torch: Any, key: str) -> dict[str, Any]:
    raw = path.read_bytes()
    blob = raw[32:]
    if raw[:32] != hashlib.sha256(blob).digest():
        raise ValueError(f"damaged training checkpoint {path}")
    payload = torch.load(io.BytesIO(blob), map_location="cpu", weights_only=True)
    if not isinstance(payload, dict) or payload.get("key") != key:
        raise ValueError(f"training checkpoint configuration mismatch {path}")
    return payload


def train_policy(
    train_files: list[Path],
    dev_files: list[Path],
    out: Path,
    *,
    seed: int = 0,
    epochs: int = 15,
    graph: bool = True,
    batch_size: int = 128,
    device: str = "cuda",
    patience: int = 3,
    learning_rate: float = 0.0003,
    weight_decay: float = 0.0001,
    resume_path: Path | None = None,
    dataset_id: str = "",
) -> dict[str, Any]:
    """Learn a policy from teacher menus. Save only improved development checkpoints."""
    from catan_coach.engine.graph_features import graph_encoder

    if (
        min(batch_size, epochs, patience) <= 0
        or not math.isfinite(learning_rate)
        or learning_rate <= 0
    ):
        raise ValueError("batch size, learning rate, epochs and patience must be positive")
    if not math.isfinite(weight_decay) or weight_decay < 0:
        raise ValueError("weight_decay must be non-negative")
    if not train_files or not dev_files:
        raise ValueError("both train and dev files are required")
    out = Path(out)
    paths = [Path(path).resolve() for path in [*train_files, *dev_files, out]]
    if out.suffix.lower() != ".npz" or len(paths) != len(set(paths)):
        raise ValueError("training, validation and .npz output paths must be distinct")
    if resume_path is not None and (not dataset_id or resume_path.resolve() in paths):
        raise ValueError("resume requires a frozen dataset id and a distinct checkpoint path")
    try:
        torch = import_module("torch")
    except (ImportError, OSError) as error:
        raise RuntimeError("GNN training needs PyTorch. Inference uses NumPy alone.") from error
    if device == "auto":
        device = "cuda" if torch.cuda.is_available() else "cpu"
    if device.startswith("cuda") and not torch.cuda.is_available():
        raise RuntimeError("CUDA training requested but CUDA is unavailable")
    torch.manual_seed(seed)
    rng = np.random.default_rng(seed)
    encoder = graph_encoder()
    mean, std, train_count = _stats(train_files, encoder)
    forward = Forward(encoder.layout, graph=graph, torch=torch, device=device)
    cuda = None
    if device == "cuda":
        from catan_coach.engine.cuda_graph import CudaGraph

        cuda = CudaGraph(encoder, forward)
    center = forward.tensor(mean)
    scale = forward.tensor(std)
    initial = initial_weights(encoder.layout, seed)
    params = {k: torch.nn.Parameter(forward.tensor(arr)) for k, arr in initial.items()}
    optimizer = torch.optim.AdamW(
        list(params.values()), lr=learning_rate, weight_decay=weight_decay
    )
    best_loss = float("inf")
    best_epoch = 0
    best: dict[str, Any] = {}
    history: list[dict[str, Any]] = []
    best_weights: dict[str, Any] = {}
    key = json.dumps(
        (
            dataset_id,
            encoder.layout.schema,
            graph,
            seed,
            batch_size,
            device,
            patience,
            learning_rate,
            weight_decay,
            train_count,
            str(torch.__version__),
        )
    )
    if resume_path is not None and resume_path.exists():
        state = _restore(resume_path, torch, key)
        with torch.no_grad():
            for k, p in params.items():
                p.copy_(state["params"][k])
        optimizer.load_state_dict(state["optimizer"])
        rng.bit_generator.state = json.loads(state["rng"])
        best_epoch, best, best_weights, history = (
            state["best_epoch"],
            state["best"],
            state["best_weights"],
            state["history"],
        )
        best_loss = best["loss"]
        if len(history) > epochs:
            raise ValueError("checkpoint exceeds requested training length")
    for epoch in range(len(history) + 1, epochs + 1):
        if len(history) - best_epoch >= patience:
            break
        started = time.perf_counter()
        accumulated = forward.tensor(np.zeros((), dtype=np.float32))
        n = 0
        for batch, y, w in _training_batches(train_files, encoder, batch_size, rng, cuda):
            optimizer.zero_grad(set_to_none=True)
            logits = forward(params, batch, center, scale)
            loss = _loss(torch, forward, logits, forward.tensor(batch.owner), y, w)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(list(params.values()), 1.0)
            optimizer.step()
            count = len(w)
            accumulated += loss.detach() * count
            n += count
        training_loss = float(accumulated.item()) / n
        if not math.isfinite(training_loss) or n != train_count:
            raise ValueError("invalid training loss or changed training set")
        model = GnnModel(
            encoder.layout,
            {k: v.detach().cpu().numpy().copy() for k, v in params.items()},
            mean,
            std,
            graph=graph,
        )
        dev = _dev(model, dev_files, encoder, batch_size, device)
        history.append(
            {
                "epoch": epoch,
                "train_loss": training_loss,
                "dev_loss": dev["loss"],
                "dev_top1": dev["top1"],
                "dev_top4": dev["top4"],
                "seconds": round(time.perf_counter() - started, 3),
            }
        )
        if dev["loss"] < best_loss:
            best_epoch = epoch
            best_loss = dev["loss"]
            best = dev
            best_weights = {k: v.detach().cpu().clone() for k, v in params.items()}
        if resume_path is not None:
            _checkpoint(
                resume_path,
                torch,
                {
                    "key": key,
                    "params": {k: v.detach().cpu() for k, v in params.items()},
                    "optimizer": optimizer.state_dict(),
                    "rng": json.dumps(rng.bit_generator.state),
                    "best_epoch": best_epoch,
                    "best": best,
                    "best_weights": best_weights,
                    "history": history,
                },
            )
            print(f"{out.stem}: epoch {epoch}/{epochs}, dev loss {dev['loss']:.5f}", flush=True)
    GnnModel(
        encoder.layout, {k: v.numpy() for k, v in best_weights.items()}, mean, std, graph=graph
    ).save(out)
    return {
        "seed": seed,
        "architecture": "gnn-s" if graph else "mlp",
        "parameters": sum(v.size for v in initial.values()),
        "device": device,
        "torch_version": str(torch.__version__),
        "batch_size": batch_size,
        "schema": encoder.layout.schema,
        "training_count": train_count,
        "best_epoch": best_epoch,
        "dev_loss": best_loss,
        "dev_top1": best["top1"],
        "dev": best,
        "history": history,
    }
