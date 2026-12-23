"""Corrections at the pinned Catanatron board/action boundary for Studio games."""

from __future__ import annotations

from collections import defaultdict

import catanatron.apply_action as actions
import catanatron.models.board as boards
from catanatron.game import Game
from catanatron.models.actions import generate_playable_actions
from catanatron.models.board import Board
from catanatron.models.enums import Action, ActionRecord, ActionType
from catanatron.models.player import Color
from catanatron.state import State
from catanatron.state_functions import player_key

from catan_coach.domain.roads import MINIMUM, Edge, holder, longest_trail

_place_settlement = Board.build_settlement
_apply_road = actions.apply_build_road


def _path(board: Board, component: set[int], color: Color) -> list[Edge]:
    # The engine stores both directions. An opponent's endpoint is usually
    # absent from the expandable component but its incident piece still counts.
    blocked = frozenset(n for n, (owner, _) in board.buildings.items() if owner != color)
    nodes = component - blocked
    pieces = frozenset(
        (a, b)
        for (a, b), owner in board.roads.items()
        if owner == color and a < b and (a in nodes or b in nodes)
    )
    return list(longest_trail(pieces, blocked))


def _clean_components(board: Board, color: Color) -> None:
    # A cut through a loop can create two copies of the same component. The
    # upstream walk also keeps blocked vertices, allowing illegal extensions.
    cleaned: list[set[int]] = []
    for part in board.connected_components[color]:
        nodes = {n for n in part if not board.is_enemy_node(n, color)}
        if nodes and nodes not in cleaned:
            cleaned.append(nodes)
    board.connected_components[color] = cleaned


def _award(board: Board, previous: Color | None) -> None:
    board.road_color = holder(board.road_lengths, previous)
    longest = max(board.road_lengths.values(), default=0)
    # Even an unclaimed tie must be beaten before a new builder wins the card.
    board.road_length = longest if longest >= MINIMUM else 0


def _settlement(
    board: Board, color: Color, node_id: int, initial_build_phase: bool = False
) -> tuple[Color | None, Color | None, dict[Color, int]]:
    previous = board.road_color
    _place_settlement(board, color, node_id, initial_build_phase)
    if not initial_build_phase:
        for rival in board.connected_components:
            if rival != color:
                _clean_components(board, rival)
        _award(board, previous)
    return previous, board.road_color, board.road_lengths


def _sync(
    state: State, previous: Color | None, winner: Color | None, lengths: dict[Color, int]
) -> None:
    # Use the recorded flag as the source of the old bonus, so repeated reads
    # are idempotent and a transfer to nobody also removes the two points.
    for color in state.colors:
        key = player_key(state, color)
        player = state.player_state
        player[f"{key}_LONGEST_ROAD_LENGTH"] = lengths.get(color, 0)
        gained = color == winner
        delta = 2 * (int(gained) - int(player[f"{key}_HAS_ROAD"]))
        player[f"{key}_HAS_ROAD"] = gained
        if delta:
            player[f"{key}_VICTORY_POINTS"] += delta
            player[f"{key}_ACTUAL_VICTORY_POINTS"] += delta


def _road(state: State, action: Action) -> ActionRecord:
    opening = state.is_initial_build_phase
    record = _apply_road(state, action)
    if opening:
        # The upstream setup branch skips maintain_longest_road entirely.
        _sync(state, None, state.board.road_color, state.board.road_lengths)
    return record


def install_road_rules() -> None:
    """The same hooks apply to moves, copied search positions and historical replays."""
    boards.longest_acyclic_path = _path
    Board.build_settlement = _settlement
    actions.maintain_longest_road = _sync
    actions.apply_build_road = _road


def _historical_holder(state: State) -> Color | None:
    """Recover tie priority from the building log of an older saved position."""
    roads: dict[Color, set[Edge]] = defaultdict(set)
    buildings: dict[int, Color] = {}
    lengths: dict[Color, int] = {}
    previous = None
    for record in state.action_records:
        action = record.action
        if action.action_type == ActionType.BUILD_ROAD:
            a, b = action.value
            roads[action.color].add((min(a, b), max(a, b)))
            changed = [action.color]
        elif action.action_type == ActionType.BUILD_SETTLEMENT:
            buildings[action.value] = action.color
            changed = [
                c
                for c, edges in roads.items()
                if c != action.color and any(action.value in edge for edge in edges)
            ]
        else:
            continue
        for c in changed:
            blocked = frozenset(n for n, owner in buildings.items() if owner != c)
            lengths[c] = len(longest_trail(frozenset(roads[c]), blocked))
        previous = holder(lengths, previous)
    if sum(map(len, roads.values())) * 2 != len(state.board.roads):
        return state.board.road_color
    return previous


def restore_roads(game: Game) -> None:
    """Repair old snapshots in memory. Never write a save just because it was opened."""
    board = game.state.board
    for color in list(board.connected_components):
        _clean_components(board, color)
    board.buildable_edges_cache.clear()
    for color in game.state.colors:
        pieces = frozenset(
            (a, b) for (a, b), owner in board.roads.items() if a < b and owner == color
        )
        if pieces or color in board.road_lengths:
            blocked = frozenset(n for n, (owner, _) in board.buildings.items() if owner != color)
            board.road_lengths[color] = len(longest_trail(pieces, blocked))
    longest = max(board.road_lengths.values(), default=0)
    previous = board.road_color
    if longest >= MINIMUM and list(board.road_lengths.values()).count(longest) > 1:
        previous = _historical_holder(game.state)
    _award(board, previous)
    _sync(game.state, previous, board.road_color, board.road_lengths)
    game.playable_actions = generate_playable_actions(game.state)
