"""One actor-visible graph per search root. Desktop inference stays portable."""

from __future__ import annotations

from collections.abc import Sequence
from pathlib import Path

import numpy as np
from catanatron.game import Game
from catanatron.models.enums import Action

from catan_coach.engine.action_encoding import encode_actions
from catan_coach.engine.graph_features import graph_encoder
from catan_coach.engine.position import action_label
from catan_coach.models.cuda_policy import CudaPolicy
from catan_coach.models.gnn_model import GnnModel


class GraphPolicy:
    def __init__(self, model: GnnModel, *, device: str = "cpu") -> None:
        if device not in ("cuda", "cpu"):
            raise ValueError(f"unknown inference device: {device}")
        self.model = model
        self.scorer = CudaPolicy(model) if device == "cuda" else model
        self.name = model.name
        self.cache_key = model.cache_key

    @classmethod
    def load(cls, path: Path, *, device: str = "cpu") -> GraphPolicy:
        model = GnnModel.from_bytes(Path(path).read_bytes(), graph_encoder().layout)
        return cls(model, device=device)

    @classmethod
    def from_bytes(cls, blob: bytes) -> GraphPolicy:
        return cls(GnnModel.from_bytes(blob, graph_encoder().layout))

    def priors(self, game: Game, actions: Sequence[Action]) -> dict[str, float]:
        if not actions:
            return {}
        if len(actions) == 1:
            return {action_label(actions[0]): 1.0}
        enc = graph_encoder()
        offsets = np.array([0, len(actions)], dtype=np.int64)
        batch = enc.prepare(enc.observe(game)[None, :], encode_actions(game, actions), offsets)
        scores = self.scorer.predict(batch, offsets)
        return {action_label(a): float(p) for a, p in zip(actions, scores, strict=True)}
