"""Encode shuffled blocks once on CUDA, then expose the original minibatch views."""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

import numpy as np

from catan_coach.engine.graph_features import GraphEncoder
from catan_coach.models.gnn import Forward, TensorBatch


class CudaGraph:
    """Keep graph topology on the device across all shards and epochs."""

    def __init__(self, encoder: GraphEncoder, forward: Forward) -> None:
        self.encoder = encoder
        self.forward = forward
        t = forward.tensor
        self.nt = forward.nt
        self.edges = forward.edge_index
        self.neighbors = t(encoder.layout.neighbors)
        self.building = t(encoder.building)
        self.roads = t(encoder.road)
        self.tile = t(encoder.tile)
        self.port = t(encoder.port)
        self.node_port = t(encoder.node_port)
        self.owner_eye = t(encoder.owner_eye)
        self.owner_code = t(encoder.owner_code)
        self.type_eye = t(encoder.type_eye)
        self.partner_eye = t(encoder.partner_eye)
        self.number_codes = t(encoder.number_codes)
        self.columns = t(encoder.global_columns)
        self.extensions = t(encoder.extensions).unbind(2)

    def encode(
        self, observations: np.ndarray, actions: np.ndarray, offsets: np.ndarray
    ) -> TensorBatch:
        raw, menu, numbers = self.encoder.validated(observations, actions, offsets)
        torch = self.forward.torch
        t = self.forward.tensor
        f, a = t(raw), t(menu)
        land = f[:, self.tile]
        tiles = torch.cat((land, self.number_codes[t(numbers)]), dim=2)
        production = self.nt @ (land[:, :, :5] * land[:, :, 6:7] * 3)
        roads = torch.full((len(f), 73), 5, device=f.device, dtype=torch.long)
        roads[:, :72] = (f[:, self.roads] @ self.owner_code).long()
        incident = roads[:, self.edges]
        owners = self.owner_eye[incident].sum(2) / 3
        buildings = f[:, self.building]
        valid = f[:, self.encoder.free_start :]
        pips = production.sum(2) * valid
        blocked = buildings[:, :, 2:].sum(2) > 0
        clear = (incident == 0) & ~blocked[:, :, None]
        near = torch.where(clear, pips[:, self.neighbors], 0).amax(2)
        first, second, mid, end = self.extensions
        two = (roads[:, first] == 0) & (roads[:, second] == 0) & ~blocked[:, mid]
        far = torch.where(two & ~blocked[:, :, None], pips[:, end], 0).amax(2)
        expansion = torch.stack((valid, near, far), dim=2)
        nodes = torch.cat(
            (buildings, self.node_port @ f[:, self.port], production, owners, expansion), dim=2
        )
        details = torch.cat(
            (self.type_eye[a[:, 0]], self.partner_eye[a[:, 4]], a[:, 5:].float()), dim=1
        )
        owner = t(np.repeat(np.arange(len(f), dtype=np.int64), np.diff(offsets)))
        return TensorBatch(f[:, self.columns], nodes, tiles, roads, details, a[:, 1:4], owner)

    def batches(
        self,
        observations: np.ndarray,
        actions: np.ndarray,
        offsets: np.ndarray,
        targets: np.ndarray,
        weights: np.ndarray,
        batch_size: int,
    ) -> Iterator[tuple[TensorBatch, Any, Any]]:
        block = self.encode(observations, actions, offsets)
        y = self.forward.tensor(targets)
        w = self.forward.tensor(weights)
        for start in range(0, len(weights), batch_size):
            stop = min(start + batch_size, len(weights))
            rows = slice(start, stop)
            menu = slice(int(offsets[start]), int(offsets[stop]))
            yield (
                TensorBatch(
                    block.globals[rows],
                    block.nodes[rows],
                    block.tiles[rows],
                    block.roads[rows],
                    block.actions[menu],
                    block.refs[menu],
                    block.owner[menu] - start,
                ),
                y[menu],
                w[rows],
            )
