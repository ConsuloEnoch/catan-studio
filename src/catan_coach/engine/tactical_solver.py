"""Prove short wins by executing legal moves on copies of the position.

The solver never assumes the next dice, draw, steal or trade response. Each
winning first action gets one deterministic continuation, shortest first.
"""

from __future__ import annotations

from catanatron.game import Game
from catanatron.models.enums import ROAD, Action, ActionPrompt, ActionType
from catanatron.models.player import Color
from catanatron.state_functions import (
    get_actual_victory_points,
    get_dev_cards_in_hand,
    get_longest_road_color,
    get_played_dev_cards,
    get_visible_victory_points,
    player_num_dev_cards,
)

from catan_coach.engine.position import _copy_without_sharing_rng, action_label

_FINISH = frozenset(
    {
        ActionType.BUILD_CITY,
        ActionType.BUILD_SETTLEMENT,
        ActionType.BUILD_ROAD,
        ActionType.PLAY_KNIGHT_CARD,
    }
)
_SETUP = frozenset(
    {
        ActionType.MARITIME_TRADE,
        ActionType.PLAY_YEAR_OF_PLENTY,
        ActionType.PLAY_ROAD_BUILDING,
    }
)


def _rival_may_win(before: Game, after: Game, actor: Color) -> bool:
    """Cutting a road can give a rival the award. Never inspect their VP cards."""
    unknown_vps = max(0, 5 - int(get_dev_cards_in_hand(before.state, actor, "VICTORY_POINT")))
    for rival in before.state.colors:
        if rival == actor:
            continue
        visible = get_visible_victory_points(after.state, rival)
        if visible > get_visible_victory_points(before.state, rival):
            hidden = min(unknown_vps, player_num_dev_cards(after.state, rival))
            if visible + hidden >= after.vps_to_win:
                return True
    return False


def _step(game: Game, action: Action) -> Game | None:
    clone = _copy_without_sharing_rng(game)
    clone.execute(action)
    if action.action_type == ActionType.BUILD_SETTLEMENT and _rival_may_win(
        game, clone, action.color
    ):
        return None
    return clone


def _finisher(game: Game, actor: Color) -> str | None:
    gap = int(game.vps_to_win - get_actual_victory_points(game.state, actor))
    if gap > 3 or game.state.current_color() != actor:
        return None
    # A new road can join two components. Count pieces, not the current
    # longest path, as a safe upper bound on what one more road might do.
    roads = len(game.state.buildings_by_color[actor].get(ROAD, ()))
    can_claim_road = get_longest_road_color(game.state) != actor
    for action in sorted(game.playable_actions, key=action_label):
        kind = action.action_type
        if kind not in _FINISH:
            continue
        if kind == ActionType.BUILD_CITY and gap > 1:
            continue
        if kind == ActionType.BUILD_SETTLEMENT and gap > 1 and (roads < 5 or not can_claim_road):
            continue
        if kind == ActionType.BUILD_ROAD and (gap > 2 or roads < 4 or not can_claim_road):
            continue
        if kind == ActionType.PLAY_KNIGHT_CARD and (
            gap > 2 or get_played_dev_cards(game.state, actor, "KNIGHT") < 2
        ):
            continue
        after = _step(game, action)
        if after is not None and after.winning_color() == actor:
            return action_label(action)
    return None


def winning_lines(game: Game) -> dict[str, tuple[str, ...]]:
    """Return all proven starts, with one legal one- or two-action line apiece."""
    state = game.state
    if state.is_initial_build_phase or state.current_prompt != ActionPrompt.PLAY_TURN:
        return {}
    actor = state.current_color()
    gap = int(game.vps_to_win - get_actual_victory_points(state, actor))
    # Maximum from two moves: a village, Longest Road and Largest Army.
    if not 0 < gap <= 5 or game.winning_color() is not None:
        return {}
    if gap > 2:
        roads = len(state.buildings_by_color[actor].get(ROAD, ()))
        road_possible = roads >= 4 and get_longest_road_color(state) != actor
        army_possible = get_played_dev_cards(state, actor, "KNIGHT") >= 2 and any(
            a.action_type == ActionType.PLAY_KNIGHT_CARD for a in game.playable_actions
        )
        if not road_possible and not army_possible:
            return {}
    result: dict[str, tuple[str, ...]] = {}
    for action in game.playable_actions:
        kind = action.action_type
        if kind not in _FINISH and (kind not in _SETUP or gap > 3):
            continue
        after = _step(game, action)
        if after is None:
            continue
        label = action_label(action)
        winner = after.winning_color()
        if winner == actor:
            result[label] = (label,)
        elif winner is None and after.state.current_prompt == ActionPrompt.PLAY_TURN:
            second = _finisher(after, actor)
            if second is not None:
                result[label] = (label, second)
    return result
