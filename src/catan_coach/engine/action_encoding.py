"""Compact action intents in the acting player's coordinate frame.

The same representation is used for collection and for the root policy.
The only table index is within this specific list of legal actions.
"""

from __future__ import annotations

from collections.abc import Sequence

import numpy as np
from catanatron.game import Game
from catanatron.models.enums import RESOURCES, Action, ActionType

ACTION_TYPES = tuple(kind.name for kind in ActionType)
_TYPE_ID = {kind: index for index, kind in enumerate(ActionType)}
_RESOURCE_ID = {name: index for index, name in enumerate(RESOURCES)}
# kind, endpoints (2), target tile, relative partner, offered (5), asked (5).
ACTION_WIDTH = 15


def encode_actions(game: Game, actions: Sequence[Action]) -> np.ndarray:
    """Encode only the supplied legal menu. Never append unobserved alternatives.

    The -1 sentinel stands for an absent node, tile or partner. Outcome-bearing
    logged ROLL and BUY actions encode identically to their pre-draw choices.
    """
    state = game.state
    actor = state.current_color()
    if len(state.colors) != 4:
        raise ValueError("the graph policy requires four players")
    seat = state.colors.index(actor)
    result = np.zeros((len(actions), ACTION_WIDTH), dtype=np.int16)
    result[:, 1:5] = -1
    for row, action in zip(result, actions, strict=True):
        if action.color != actor:
            raise ValueError("action belongs to another player")
        kind, val = action.action_type, action.value
        row[0] = _TYPE_ID[kind]
        if kind in (ActionType.BUILD_CITY, ActionType.BUILD_SETTLEMENT):
            row[1] = val
        elif kind == ActionType.BUILD_ROAD:
            row[1:3] = sorted(val)
        elif kind == ActionType.MOVE_ROBBER:
            row[3] = state.board.map.land_tiles[val[0]].id
            if val[1] is not None:
                row[4] = (state.colors.index(val[1]) - seat) % 4
        elif kind in (ActionType.DISCARD_RESOURCE, ActionType.PLAY_MONOPOLY):
            row[5 + _RESOURCE_ID[val]] = 1
        elif kind == ActionType.PLAY_YEAR_OF_PLENTY:
            for resource in val:
                row[10 + _RESOURCE_ID[resource]] += 1
        elif kind == ActionType.MARITIME_TRADE:
            for resource in val[:4]:
                if resource is not None:
                    row[5 + _RESOURCE_ID[resource]] += 1
            row[10 + _RESOURCE_ID[val[4]]] = 1
        elif kind in (
            ActionType.OFFER_TRADE,
            ActionType.ACCEPT_TRADE,
            ActionType.REJECT_TRADE,
            ActionType.CONFIRM_TRADE,
        ):
            row[5:] = val[:10]
            if kind == ActionType.CONFIRM_TRADE:
                row[4] = (state.colors.index(val[10]) - seat) % 4
            elif kind != ActionType.OFFER_TRADE:
                row[4] = (state.current_turn_index - seat) % 4
        elif kind not in (
            ActionType.ROLL,
            ActionType.BUY_DEVELOPMENT_CARD,
            ActionType.PLAY_KNIGHT_CARD,
            ActionType.PLAY_ROAD_BUILDING,
            ActionType.CANCEL_TRADE,
            ActionType.END_TURN,
        ):
            raise ValueError(f"unencoded action type {kind}")
    if len({row.tobytes() for row in result}) != len(result):
        raise ValueError("duplicate action intent")
    return result
