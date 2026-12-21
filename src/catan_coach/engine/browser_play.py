"""Rules shared by local and network browser games."""

from __future__ import annotations

from typing import Any

from catanatron.game import Game
from catanatron.serialization import action_from_json, web_view
from catanatron.state_functions import get_player_freqdeck
from flask import abort


def player_view(game: Game, perspective: str | None) -> dict[str, Any]:
    view: dict[str, Any] = web_view(game, perspective)
    if perspective is not None:
        # Exact deck composition also gives away the card another seat just bought.
        view["development_listdeck"] = {"UNKNOWN": len(game.state.development_listdeck)}
        for record in view["action_records"]:
            if record[0][0] != perspective and record[0][1] == "DISCARD_RESOURCE":
                record[0][2] = record[1] = None
    return view


def execute_human_action(game: Game, payload: object) -> None:
    if payload is None or payload == {}:
        abort(409, description="A human action is required")
    if not isinstance(payload, list) or len(payload) != 3:
        abort(400, description="Expected a player action")
    if payload[0] != game.state.current_color().value:
        abort(409, description="The active seat has changed")
    if payload[1] == "OFFER_TRADE":
        quantities = payload[2]
        hand = get_player_freqdeck(game.state, game.state.current_color())
        if (
            not isinstance(quantities, list)
            or len(quantities) != 10
            or any(type(n) is not int or not 0 <= n <= 19 for n in quantities)
            or any(n > hand[i] for i, n in enumerate(quantities[:5]))
            or game.state.is_road_building
        ):
            abort(400, description="Invalid trade quantities")
    try:
        game.execute(action_from_json(payload))
    except (ValueError, KeyError, IndexError, TypeError):
        abort(400, description="Illegal action")
