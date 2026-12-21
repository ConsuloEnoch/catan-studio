"""Portable NumPy inference weights bound to the observation and action schema."""

from __future__ import annotations

import hashlib
import io
import os
from pathlib import Path
from typing import Any
from uuid import uuid4
from zipfile import BadZipFile

import numpy as np

from catan_coach.models.gnn import Batch, Forward, Layout, probabilities, weight_shapes

_FORMAT = "catan-coach-graph-policy-1"


class GnnModel:
    """A GNN or a matched MLP policy. Predictions are search shares only."""

    def __init__(
        self,
        layout: Layout,
        weights: dict[str, np.ndarray],
        mean: np.ndarray,
        std: np.ndarray,
        *,
        graph: bool,
    ) -> None:
        shapes = weight_shapes(layout)
        if set(weights) != set(shapes):
            raise ValueError("unexpected policy weight names")
        for name, shape in shapes.items():
            item = weights[name]
            if item.shape != shape or item.dtype != np.float32 or not np.isfinite(item).all():
                raise ValueError(f"invalid policy weights for {name}")
        for stats in (mean, std):
            if (
                stats.shape != (layout.global_dim,)
                or stats.dtype != np.float32
                or not np.isfinite(stats).all()
            ):
                raise ValueError("invalid policy normalization statistics")
        if np.any(std <= 0):
            raise ValueError("invalid policy standard deviation")
        self.mean = mean
        self.std = std
        self.weights = weights
        self.layout = layout
        self.graph = graph
        self.forward = Forward(layout, graph=graph)
        self.name = "gnn-s" if self.graph else "mlp"
        digest = hashlib.sha256(f"{_FORMAT}:{layout.schema}:{self.name}".encode())
        for array in (mean, std, *(weights[k] for k in sorted(weights))):
            digest.update(array.tobytes())
            array.flags.writeable = False
        self.cache_key = digest.hexdigest()

    def predict(self, batch: Batch, offsets: np.ndarray) -> np.ndarray:
        logits = self.forward(self.weights, batch, self.mean, self.std)
        return probabilities(logits, offsets)

    def save(self, path: Path) -> None:
        if path.suffix.lower() != ".npz":
            raise ValueError("write GNN policies to a separate .npz file")
        path.parent.mkdir(exist_ok=True, parents=True)
        temporary = path.with_name(f"{path.name}.{uuid4().hex}.tmp")
        try:
            with temporary.open("xb") as handle:
                payload: dict[str, Any] = {
                    "format": _FORMAT,
                    "schema": self.layout.schema,
                    "architecture": self.name,
                    "mean": self.mean,
                    "std": self.std,
                    **self.weights,
                }
                np.savez_compressed(handle, **payload)
            os.replace(temporary, path)
        finally:
            temporary.unlink(missing_ok=True)

    @classmethod
    def from_bytes(cls, blob: bytes, layout: Layout) -> GnnModel:
        try:
            with np.load(io.BytesIO(blob), allow_pickle=False) as data:
                architecture = str(data["architecture"].item())
                if str(data["format"].item()) != _FORMAT or architecture not in ("gnn-s", "mlp"):
                    raise ValueError("unsupported graph policy format")
                if str(data["schema"].item()) != layout.schema:
                    raise ValueError("graph policy does not match this schema")
                metadata = {"format", "schema", "architecture", "mean", "std"}
                if set(data.files) != set(weight_shapes(layout)) | metadata:
                    raise ValueError("incomplete or incompatible graph policy")
                return cls(
                    layout,
                    {name: data[name] for name in weight_shapes(layout)},
                    data["mean"],
                    data["std"],
                    graph=architecture == "gnn-s",
                )
        except (OSError, BadZipFile, KeyError, TypeError, EOFError) as exc:
            raise ValueError("corrupt graph policy archive") from exc
