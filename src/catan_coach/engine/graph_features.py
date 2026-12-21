"""Collect a finite, actor-relative observation and unpack it for the graph policy."""

from __future__ import annotations

import hashlib
import json
from functools import lru_cache

import numpy as np
from catanatron.game import Game
from catanatron.models.enums import DEVELOPMENT_CARDS, RESOURCES, ActionPrompt
from catanatron.models.map import PORT_DIRECTION_TO_NODEREFS, CatanMap
from catanatron.state_functions import player_key

from catan_coach.engine.action_encoding import ACTION_TYPES, ACTION_WIDTH
from catan_coach.engine.board import corpus_map
from catan_coach.engine.features import feature_names, feature_vector
from catan_coach.engine.trades import _already_offered
from catan_coach.models.gnn import Batch, Layout

_FORMAT = 1
_PROMPTS = tuple(p.name for p in ActionPrompt)
_CARDS = tuple(k for k in DEVELOPMENT_CARDS if k != "VICTORY_POINT")
_NUMBERS = (2, 3, 4, 5, 6, 8, 9, 10, 11, 12)
_CONTEXT = 4 + len(_PROMPTS) + len(_CARDS) + 4 + 10 + 4

Geometry = tuple[
    tuple[tuple[int, ...], ...], tuple[tuple[int, int], ...], tuple[tuple[int, int], ...]
]


@lru_cache(maxsize=32)
def _geometry(board: CatanMap) -> Geometry:
    if len(board.land_tiles) != 19 or len(board.ports_by_id) != 9:
        raise ValueError("graph policy needs a standard board")
    tiles = tuple(tuple(sorted(board.tiles_by_id[i].nodes.values())) for i in range(19))
    edges = tuple(
        sorted(
            {(min(e), max(e)) for tile in board.land_tiles.values() for e in tile.edges.values()}
        )
    )
    ports = []
    for i in range(9):
        p = board.ports_by_id[i]
        a, b = PORT_DIRECTION_TO_NODEREFS[p.direction]
        u, v = p.nodes[a], p.nodes[b]
        pair = (min(u, v), max(u, v))
        if pair not in edges or not set(pair).issubset(board.port_nodes[p.resource]):
            raise ValueError("invalid port endpoints")
        ports.append(pair)
    if set(board.land_nodes) != set(range(54)) or len(edges) != 72 or len(set(ports)) != 9:
        raise ValueError("invalid standard board topology")
    return tiles, edges, tuple(ports)


class GraphEncoder:
    """Store column lookups and geometry once. Color and dice assignments are per game."""

    def __init__(self) -> None:
        names = feature_names(4)
        self.geometry = _geometry(corpus_map(0))
        tiles, edges, ports = self.geometry
        index = {name: i for i, name in enumerate(names)}
        self.building = np.array(
            [
                [index[f"NODE{n}_P{i}_{b}"] for i in range(4) for b in ("CITY", "SETTLEMENT")]
                for n in range(54)
            ]
        )
        self.road = np.array([[index[f"EDGE{e}_P{i}_ROAD"] for i in range(4)] for e in edges])
        self.tile = np.array(
            [
                [index[f"TILE{n}_IS_{r}"] for r in (*RESOURCES, "DESERT")]
                + [index[f"TILE{n}_PROBA"], index[f"TILE{n}_HAS_ROBBER"]]
                for n in range(19)
            ]
        )
        self.port = np.array(
            [[index[f"PORT{n}_IS_{r}"] for r in (*RESOURCES, "THREE_TO_ONE")] for n in range(9)]
        )
        self.distance = np.array([i for i, s in enumerate(names) if s.endswith("_PORT_DISTANCE")])
        self.raw_width = len(names)
        other = [
            i for i, s in enumerate(names) if not s.startswith(("NODE", "EDGE", "TILE", "PORT"))
        ]
        if self.raw_width != 1190 or len(self.distance) != 24 or len(other) != 264:
            raise ValueError("incompatible observation columns")
        # Extra fields follow the unchanged 1190-column ordering. Missing distance
        # is distinct from a player already at the port.
        self.context_start = self.raw_width + len(self.distance)
        self.dice_start = self.context_start + _CONTEXT
        self.free_start = self.dice_start + 19
        self.global_columns = np.array([*other, *range(self.raw_width, self.dice_start)])
        self.node_port = np.zeros((54, 9), dtype=np.float32)
        for col, pair in enumerate(ports):
            self.node_port[list(pair), col] = 1
        node_tile = np.zeros((54, 19), dtype=np.float32)
        for col, group in enumerate(tiles):
            node_tile[list(group), col] = 1
        neighbors = np.zeros((54, 3), dtype=np.int64)
        edge_index = np.full((54, 3), 72, dtype=np.int64)
        count = np.zeros(54, dtype=np.int64)
        for col, (left, right) in enumerate(edges):
            for i, j in ((left, right), (right, left)):
                neighbors[i, count[i]] = j
                edge_index[i, count[i]] = col
                count[i] += 1
        # Each intersection has at most 3 x 2 distinct two-hop extensions.
        self.extensions = np.zeros((54, 6, 4), dtype=np.int64)
        self.extensions[:, :, :2] = 72
        for i in range(54):
            n = 0
            for a in range(count[i]):
                mid = neighbors[i, a]
                for b in range(count[mid]):
                    end = neighbors[mid, b]
                    if end != i:
                        self.extensions[i, n] = edge_index[i, a], edge_index[mid, b], mid, end
                        n += 1
        self.number_codes = np.zeros((13, 10), dtype=np.float32)
        self.number_codes[list(_NUMBERS)] = np.eye(10, dtype=np.float32)
        self.owner_code = np.arange(1, 5, dtype=np.float32)
        self.owner_eye = np.eye(6, dtype=np.float32)[:, 1:5]
        self.type_eye = np.eye(len(ACTION_TYPES), dtype=np.float32)
        self.partner_eye = np.eye(5, dtype=np.float32)[:, :4]
        identity = (
            _FORMAT,
            names,
            self.geometry,
            ACTION_TYPES,
            RESOURCES,
            _NUMBERS,
            _PROMPTS,
            _CARDS,
        )
        digest = hashlib.sha256(json.dumps(identity).encode()).hexdigest()
        self.layout = Layout(
            schema=digest,
            observation_width=self.free_start + 54,
            global_dim=len(self.global_columns),
            node_dim=8 + 6 + 5 + 4 + 3,
            tile_dim=18,
            action_dim=len(ACTION_TYPES) + 14,
            node_tile=node_tile,
            neighbors=neighbors,
            edge_index=edge_index,
        )

    def observe(self, game: Game) -> np.ndarray:
        st = game.state
        actor = st.current_color()
        if len(st.colors) != 4 or _geometry(st.board.map) != self.geometry:
            raise ValueError("graph policy needs a standard four-player board")
        vec = np.zeros(self.layout.observation_width, dtype=np.float32)
        vec[: self.raw_width] = feature_vector(game, actor)
        missing = ~np.isfinite(vec[self.distance])
        vec[self.distance[missing]] = 0
        vec[self.raw_width : self.context_start] = missing
        seat = st.colors.index(actor)
        context = vec[self.context_start : self.dice_start]
        context[(st.current_turn_index - seat) % 4] = 1
        context[4 + _PROMPTS.index(st.current_prompt.name)] = 1
        i = 4 + len(_PROMPTS)
        key = player_key(st, actor)
        for card in _CARDS:
            context[i] = st.player_state[f"{key}_{card}_OWNED_AT_START"]
            i += 1
        context[i : i + 4] = [
            st.is_road_building,
            st.free_roads_available,
            st.is_initial_build_phase,
            _already_offered(game),
        ]
        if st.is_resolving_trade:
            context[i + 4 : i + 14] = st.current_trade[:10]
            context[i + 14 :] = [st.acceptees[(seat + j) % 4] for j in range(4)]
        for tile_id, tile in st.board.map.tiles_by_id.items():
            vec[self.dice_start + tile_id] = tile.number or 0
        free = st.board.buildable_node_ids(actor, True)
        vec[self.free_start :][free] = 1
        if not np.isfinite(vec).all():
            raise ValueError("non-finite graph input")
        return vec

    def _expansion(self, f: np.ndarray, roads: np.ndarray, production: np.ndarray) -> np.ndarray:
        # Exact geometry at one and two unused edges; ignore cost and future turns.
        valid = f[:, self.free_start :]
        pips = production.sum(axis=2) * valid
        blocked = f[:, self.building[:, 2:]].sum(axis=2) > 0
        clear = (roads[:, self.layout.edge_index] == 0) & (~blocked[:, :, None])
        near = np.where(clear, pips[:, self.layout.neighbors], 0).max(axis=2)
        a, b, mid, end = self.extensions.transpose(2, 0, 1)
        two = (roads[:, a] == 0) & (roads[:, b] == 0) & ~blocked[:, mid] & ~blocked[:, :, None]
        far = np.where(two, pips[:, end], 0).max(axis=2)
        return np.stack((valid, near, far), axis=2)

    def validated(
        self, observations: np.ndarray, actions: np.ndarray, offsets: np.ndarray
    ) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
        f = np.asarray(observations, dtype=np.float32)
        a = np.asarray(actions, dtype=np.int64)
        if f.ndim != 2 or f.shape[1] != self.layout.observation_width or not np.isfinite(f).all():
            raise ValueError("invalid graph observations")
        if a.ndim != 2 or a.shape[1] != ACTION_WIDTH or not len(a):
            raise ValueError("invalid or empty action menu")
        if (
            offsets.shape != (len(f) + 1,)
            or offsets[0] != 0
            or offsets[-1] != len(a)
            or np.any(np.diff(offsets) <= 0)
        ):
            raise ValueError("invalid graph decision boundaries")
        if (
            (a[:, 0] < 0).any()
            or (a[:, 0] >= len(ACTION_TYPES)).any()
            or (a[:, 1:5] < -1).any()
            or (a[:, 1:3] >= 54).any()
            or (a[:, 3] >= 19).any()
            or (a[:, 4] >= 4).any()
            or (a[:, 5:] < 0).any()
        ):
            raise ValueError("invalid graph action index")
        numbers = f[:, self.dice_start : self.free_start].astype(np.int64)
        if np.any((numbers < 0) | (numbers > 12) | (numbers == 1) | (numbers == 7)):
            raise ValueError("invalid token number")
        return f, a, numbers

    def prepare(self, observations: np.ndarray, actions: np.ndarray, offsets: np.ndarray) -> Batch:
        f, a, numbers = self.validated(observations, actions, offsets)
        land = f[:, self.tile]
        tiles = np.concatenate((land, self.number_codes[numbers]), axis=2)
        production = self.layout.node_tile @ (land[:, :, :5] * land[:, :, 6:7] * 3)
        roads = np.full((len(f), 73), 5, np.int64)
        roads[:, :72] = f[:, self.road] @ self.owner_code
        owners = self.owner_eye[roads[:, self.layout.edge_index]].sum(axis=2) / 3
        node = np.concatenate(
            (
                f[:, self.building],
                self.node_port @ f[:, self.port],
                production,
                owners,
                self._expansion(f, roads, production),
            ),
            axis=2,
        )
        details = np.concatenate(
            (self.type_eye[a[:, 0]], self.partner_eye[a[:, 4]], a[:, 5:].astype(np.float32)), axis=1
        )
        return Batch(
            globals=f[:, self.global_columns],
            nodes=node,
            tiles=tiles,
            roads=roads,
            actions=details,
            refs=a[:, 1:4],
            owner=np.repeat(np.arange(len(f), dtype=np.int64), np.diff(offsets)),
        )


@lru_cache(maxsize=1)
def graph_encoder() -> GraphEncoder:
    return GraphEncoder()


def schema_id() -> str:
    return graph_encoder().layout.schema


def graph_observation(game: Game) -> np.ndarray:
    return graph_encoder().observe(game)
