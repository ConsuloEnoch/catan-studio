"""Resident CUDA inference for offline GNN and MLP experiments."""

from __future__ import annotations

from importlib import import_module

import numpy as np

from catan_coach.models.gnn import Batch, Forward
from catan_coach.models.gnn_model import GnnModel


class CudaPolicy:
    """Copy weights once. Segment the softmax by decision, including short menus."""

    def __init__(self, model: GnnModel) -> None:
        self.torch = import_module("torch")
        if not self.torch.cuda.is_available():
            raise RuntimeError("CUDA policy requested but CUDA is unavailable")
        self.forward = Forward(model.layout, graph=model.graph, torch=self.torch, device="cuda")
        self.weights = {k: self.forward.tensor(v.copy()) for k, v in model.weights.items()}
        self.mean = self.forward.tensor(model.mean.copy())
        self.std = self.forward.tensor(model.std.copy())

    def predict(self, batch: Batch, offsets: np.ndarray) -> np.ndarray:
        sizes = np.diff(offsets)
        if (
            not len(sizes)
            or offsets[0] != 0
            or offsets[-1] != len(batch.owner)
            or np.any(sizes <= 0)
            or not np.array_equal(batch.owner, np.repeat(np.arange(len(sizes)), sizes))
        ):
            raise ValueError("inconsistent CUDA decision offsets")
        torch = self.torch
        with torch.inference_mode():
            logits = self.forward(self.weights, batch, self.mean, self.std).double()
            if len(sizes) == 1:
                pred = logits.softmax(0)
            else:
                owner = self.forward.tensor(batch.owner)
                peak = logits.new_zeros(len(sizes)).scatter_reduce_(
                    0, owner, logits, reduce="amax", include_self=False
                )
                values = (logits - peak[owner]).exp()
                totals = torch.zeros_like(peak).scatter_add_(0, owner, values)
                pred = values / totals[owner]
            scores = np.asarray(pred.cpu().numpy(), dtype=np.float64)
        if not np.isfinite(scores).all():
            raise ValueError("nonfinite CUDA policy output")
        return scores
