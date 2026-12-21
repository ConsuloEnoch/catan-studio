"""Bounded, worker-local reuse of public board columns during offline search."""

from __future__ import annotations

from collections import OrderedDict
from functools import lru_cache
from typing import Any

import numpy as np
from catanatron import Color, Game
from catanatron.features import (
    game_features,
    graph_features,
    player_features,
    port_features,
    resource_hand_features,
    tile_features,
)
from catanatron.models.enums import CITY, ROAD, SETTLEMENT

from catan_coach.engine.features import _EXTRACTORS, _production, feature_names

Key = tuple[Any, ...]


def _geometry(game: Game) -> Key:
    # A copied board shares its immutable map. Never key a cache on a mutable Game,
    # an action count, a player's hand or just the number of roads.
    s = game.state
    board = s.board
    return (
        board.map,
        s.colors,
        tuple(
            (
                tuple(s.buildings_by_color[c][SETTLEMENT]),
                tuple(s.buildings_by_color[c][CITY]),
                tuple(s.buildings_by_color[c][ROAD]),
                tuple(frozenset(part) for part in board.connected_components[c]),
            )
            for c in s.colors
        ),
        frozenset(board.board_buildable_ids),
        tuple(board.buildings.items()),
        tuple(board.roads.items()),
    )


@lru_cache(maxsize=64)
def _indices(n: int, fields: tuple[str, ...]) -> np.ndarray:
    index = {name: i for i, name in enumerate(feature_names(n))}
    return np.array([index[key] for key in fields], dtype=np.intp)


def _fill(vector: np.ndarray, n: int, fields: dict[str, Any]) -> None:
    vector[_indices(n, tuple(fields))] = list(fields.values())


class BoardColumns:
    """Share geometric features across dice, trades and robber branches."""

    def __init__(self, capacity: int = 512) -> None:
        self.capacity = capacity
        self.geometry: OrderedDict[Key, np.ndarray] = OrderedDict()
        self.templates: OrderedDict[Key, np.ndarray] = OrderedDict()

    def _keep(self, cache: OrderedDict[Key, np.ndarray], key: Key, vector: np.ndarray) -> None:
        vector.flags.writeable = False
        cache[key] = vector
        if len(cache) > self.capacity:
            cache.popitem(last=False)

    def vector(self, game: Game, color: Color) -> np.ndarray:
        n = len(game.state.colors)
        layout = (_geometry(game), color)
        key = (layout, game.state.board.robber_coordinate)
        template = self.templates.get(key)
        if template is None:
            board = self.geometry.get(layout)
            if board is None:
                fields = graph_features(game, color)
                fields.update(port_features(game, color))
                for extractor in _EXTRACTORS[1:]:
                    fields.update(extractor(game, color))
                board = np.zeros(len(feature_names(n)), dtype=np.float64)
                _fill(board, n, fields)
                self._keep(self.geometry, layout, board)
            else:
                self.geometry.move_to_end(layout)
            template = board.copy()
            _fill(template, n, tile_features(game, color))
            _fill(template, n, dict(_production(game, color)))
            self._keep(self.templates, key, template)
        else:
            self.templates.move_to_end(key)
        # Even identical boards can have different private cards, public counts,
        # roll/discard flags and bank contents. Recompute every one on every call.
        result = template.copy()
        live = player_features(game, color)
        live.update(resource_hand_features(game, color))
        live.update(game_features(game, color))
        _fill(result, n, live)
        return result
