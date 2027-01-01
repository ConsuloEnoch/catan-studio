"""Rules shared by local and network browser games."""

from __future__ import annotations

from typing import Any

from catanatron.game import Game
from catanatron.models.enums import RESOURCES, ActionPrompt, ActionType
from catanatron.serialization import action_from_json, web_view
from catanatron.state_functions import get_player_freqdeck
from flask import abort


def offers_this_turn(game: Game) -> int:
    count = 0
    for record in reversed(game.state.action_records):
        if record.action.action_type in (ActionType.ROLL, ActionType.END_TURN):
            break
        count += int(record.action.action_type == ActionType.OFFER_TRADE)
    return count


def player_view(game: Game, perspective: str | None) -> dict[str, Any]:
    view: dict[str, Any] = web_view(game, perspective)
    if perspective is not None:
        # Exact deck composition also gives away the card another seat just bought.
        view["development_listdeck"] = {"UNKNOWN": len(game.state.development_listdeck)}
        for record in view["action_records"]:
            if record[0][0] != perspective and record[0][1] == "DISCARD_RESOURCE":
                record[0][2] = record[1] = None
    # Only the acting seat needs a stock cap for a compound bank order.
    # Do not expose exact stock or changes between other players' discards.
    seat = game.state.current_color()
    if perspective == seat.value and game.state.current_prompt == ActionPrompt.PLAY_TURN:
        ports = game.state.board.get_player_port_resources(seat)
        rates = [2 if r in ports else 3 if None in ports else 4 for r in RESOURCES]
        hand = get_player_freqdeck(game.state, seat)
        credits = sum(n // cost for n, cost in zip(hand, rates, strict=True))
        view["exchange"] = dict(
            rates=rates,
            stock=[min(credits, n) for n in game.state.resource_freqdeck],
            offers=offers_this_turn(game),
        )
    return view


def execute_human_action(game: Game, payload: object) -> None:
    if payload is None or payload == {}:
        abort(409, description="A human action is required")
    if isinstance(payload, dict) and "bank_trades" in payload:
        # Apply the whole maritime order to this disposable position before
        # committing any of it. Preserve one ordinary action per replay ply.
        orders = payload["bank_trades"]
        if not isinstance(orders, list) or not 1 <= len(orders) <= 47:
            abort(400, description="Invalid bank order")
        for order in orders:
            if not isinstance(order, list) or len(order) != 3 or order[1] != "MARITIME_TRADE":
                abort(400, description="Only maritime trades can be grouped")
            execute_human_action(game, order)
        return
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
            or offers_this_turn(game) >= 5
            or not any(quantities[:5])
            or not any(quantities[5:])
            or any(quantities[j] and quantities[j + 5] for j in range(5))
        ):
            abort(400, description="Invalid trade quantities")
    try:
        game.execute(action_from_json(payload))
    except (ValueError, KeyError, IndexError, TypeError):
        abort(400, description="Illegal action")


def pass_decision(game: Game) -> None:
    """Resolve exactly one expired human decision without buying, trading or playing a card."""
    seat = game.state.current_color()
    while True:
        actions = game.playable_actions
        for kind in (
            ActionType.REJECT_TRADE,
            ActionType.CANCEL_TRADE,
            ActionType.ROLL,
            ActionType.END_TURN,
        ):
            default = next((a for a in actions if a.action_type == kind), None)
            if default:
                game.execute(default)
                return
        # Opening placements, mandatory free roads, a raid or a batch discard.
        # Do not access the game's random stream or any hidden opposing hand.
        if not actions:
            abort(409, description="No playable action")
        action = actions[0]
        game.execute(action)
        if (
            action.action_type != ActionType.DISCARD_RESOURCE
            or game.state.current_prompt != ActionPrompt.DISCARD
            or game.state.current_color() != seat
            or game.winning_color() is not None
        ):
            return
