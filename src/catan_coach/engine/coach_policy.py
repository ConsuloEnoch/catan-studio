"""Strategic policy helpers shared by Studio Coach bots and opening rankings.

Every rule uses only information visible to the acting Seat (visible victory
points, public board occupancy, and the acting Seat's own hand). Raw model Win
Probabilities remain untouched in Analysis and Blunder Reports.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence

from catanatron.game import Game
from catanatron.models.enums import CITY, SETTLEMENT, Action, ActionPrompt, ActionType
from catanatron.models.map import LandTile
from catanatron.models.player import Color
from catanatron.state_functions import (
    get_actual_victory_points,
    get_dev_cards_in_hand,
    get_player_freqdeck,
    get_visible_victory_points,
    player_has_rolled,
    player_num_dev_cards,
)

from catan_coach.domain.policy import OpeningSpot, opening_spot_score, rank_opening_spots
from catan_coach.engine.behavior import opening_pips
from catan_coach.engine.position import _copy_without_sharing_rng, action_label

_TOTAL_VP_CARDS = 5
_DIRECT_SPEND_TYPES = frozenset(
    {
        ActionType.BUILD_CITY,
        ActionType.BUILD_SETTLEMENT,
        ActionType.BUY_DEVELOPMENT_CARD,
        ActionType.BUILD_ROAD,
        ActionType.MARITIME_TRADE,
    }
)


def opening_settlement_scores(game: Game) -> dict[str, float]:
    """Score every legal initial settlement by pips, diversity, port synergy, and road."""
    color = game.state.current_color()
    buildings = game.state.buildings_by_color[color]
    placed_nodes = tuple(buildings[SETTLEMENT]) + tuple(buildings[CITY])
    existing_resources: set[str] = set()
    existing_pips_by_res: dict[str, int] = {}
    for node_id in placed_nodes:
        for tile in _producing_tiles(game, node_id):
            res = str(tile.resource)
            existing_resources.add(res)
            existing_pips_by_res[res] = existing_pips_by_res.get(res, 0) + _tile_pips(tile)

    scores: dict[str, float] = {}
    for action in game.playable_actions:
        if action.action_type != ActionType.BUILD_SETTLEMENT:
            continue
        label = action_label(action)
        spot = _opening_spot(game, action, label, existing_resources, existing_pips_by_res)
        scores[label] = opening_spot_score(spot)
    return scores


def choose_coach_opening_settlement(game: Game, actions: Sequence[Action]) -> Action:
    """Select the strongest legal initial settlement using board-based heuristics."""
    color = game.state.current_color()
    buildings = game.state.buildings_by_color[color]
    placed_nodes = tuple(buildings[SETTLEMENT]) + tuple(buildings[CITY])
    existing_resources: set[str] = set()
    existing_pips_by_res: dict[str, int] = {}
    for node_id in placed_nodes:
        for tile in _producing_tiles(game, node_id):
            res = str(tile.resource)
            existing_resources.add(res)
            existing_pips_by_res[res] = existing_pips_by_res.get(res, 0) + _tile_pips(tile)

    spots = tuple(
        _opening_spot(game, action, action_label(action), existing_resources, existing_pips_by_res)
        for action in actions
    )
    chosen_label = rank_opening_spots(spots)[0].label
    for action in actions:
        if action_label(action) == chosen_label:
            return action
    raise ValueError(f"opening settlement {chosen_label} is not playable")


def select_coach_action(
    game: Game,
    actions: Sequence[Action],
    probabilities: Mapping[str, float],
    *,
    winning_starts: frozenset[str] = frozenset(),
) -> Action:
    """Apply visible-information tactical guardrails before choosing by Win Probability."""
    wins = [action for action in actions if action_label(action) in winning_starts]
    if wins:
        return _pick_best(wins, probabilities)
    scored = [action for action in actions if action_label(action) in probabilities]
    candidates = scored if scored else list(actions)
    if len(candidates) == 1:
        return candidates[0]

    prompt = game.state.current_prompt
    if prompt == ActionPrompt.DECIDE_TRADE:
        return _guard_trade_reply(game, candidates, probabilities)
    if prompt == ActionPrompt.DECIDE_ACCEPTEES:
        return _guard_trade_confirm(game, candidates, probabilities)
    if prompt == ActionPrompt.MOVE_ROBBER:
        return _guard_robber(game, candidates, probabilities)
    if prompt == ActionPrompt.PLAY_TURN:
        return _guard_hoarding(game, candidates, probabilities)
    return _pick_best(candidates, probabilities)


def _public_trade_threat(game: Game, partner: Color, me: Color) -> tuple[bool, bool]:
    """Return (is_match_point, is_threat) using only visible VP and public dev counts."""
    state = game.state
    target = int(game.vps_to_win)
    partner_vis = int(get_visible_victory_points(state, partner))
    my_vis = int(get_visible_victory_points(state, me))
    my_actual = int(get_actual_victory_points(state, me))
    unplayed_devs = int(player_num_dev_cards(state, partner))
    my_vp_cards = int(get_dev_cards_in_hand(state, me, "VICTORY_POINT"))
    max_hidden_vp = min(unplayed_devs, max(0, _TOTAL_VP_CARDS - my_vp_cards))
    max_vp = partner_vis + max_hidden_vp

    hidden_match_point = unplayed_devs >= 2 and max_vp >= target - 1 and max_vp > my_actual
    is_match_point = partner_vis >= target - 1 or hidden_match_point
    is_threat = is_match_point or (partner_vis >= target - 2 and partner_vis > my_vis)
    return is_match_point, is_threat


def _guard_trade_reply(
    game: Game,
    candidates: list[Action],
    probabilities: Mapping[str, float],
) -> Action:
    state = game.state
    me = state.current_color()
    proposer = state.colors[state.current_turn_index]
    _match_point, is_threat = _public_trade_threat(game, proposer, me)
    if is_threat:
        reject = _find_type(candidates, ActionType.REJECT_TRADE)
        if reject is not None:
            return reject
    return _pick_best(candidates, probabilities)


def _guard_trade_confirm(
    game: Game,
    candidates: list[Action],
    probabilities: Mapping[str, float],
) -> Action:
    state = game.state
    me = state.current_color()
    cancel = _find_type(candidates, ActionType.CANCEL_TRADE)
    confirms = [action for action in candidates if action.action_type == ActionType.CONFIRM_TRADE]
    if not confirms:
        return _pick_best(candidates, probabilities)

    safe_confirms: list[Action] = []
    match_point_only = True
    for action in confirms:
        partner = action.value[10]
        is_match_point, is_threat = _public_trade_threat(game, partner, me)
        if not is_match_point:
            match_point_only = False
        if not is_threat:
            safe_confirms.append(action)

    if safe_confirms:
        pool = [*safe_confirms, cancel] if cancel is not None else safe_confirms
        return _pick_best(pool, probabilities)
    if match_point_only and cancel is not None:
        return cancel
    return _pick_best(candidates, probabilities)


def _guard_robber(
    game: Game,
    candidates: list[Action],
    probabilities: Mapping[str, float],
) -> Action:
    state = game.state
    me = state.current_color()
    opponents = {
        color: int(get_visible_victory_points(state, color))
        for color in state.colors
        if color != me
    }
    if not opponents:
        return _pick_best(candidates, probabilities)
    ranked_vps = sorted(opponents.values(), reverse=True)
    max_vp = ranked_vps[0]
    second_vp = ranked_vps[1] if len(ranked_vps) >= 2 else 0
    target = int(game.vps_to_win)
    if max_vp < target - 3 and not (max_vp >= 6 and max_vp - second_vp >= 2):
        return _pick_best(candidates, probabilities)

    leaders = {color for color, vp in opponents.items() if vp == max_vp}
    leader_steals = [
        action
        for action in candidates
        if action.action_type == ActionType.MOVE_ROBBER and action.value[1] in leaders
    ]
    if leader_steals:
        clean_steals = [
            action for action in leader_steals if not _tile_touches_color(game, action.value[0], me)
        ]
        return _pick_best(clean_steals or leader_steals, probabilities)

    leader_blocks = [
        action
        for action in candidates
        if action.action_type == ActionType.MOVE_ROBBER
        and any(_tile_touches_color(game, action.value[0], leader) for leader in leaders)
        and not _tile_touches_color(game, action.value[0], me)
    ]
    if leader_blocks:
        return _pick_best(leader_blocks, probabilities)
    return _pick_best(candidates, probabilities)


def _guard_hoarding(
    game: Game,
    candidates: list[Action],
    probabilities: Mapping[str, float],
) -> Action:
    state = game.state
    me = state.current_color()
    if state.is_road_building or not player_has_rolled(state, me):
        return _pick_best(candidates, probabilities)
    end_turn = _find_type(candidates, ActionType.END_TURN)
    if end_turn is None:
        return _pick_best(candidates, probabilities)

    hand_size = sum(int(count) for count in get_player_freqdeck(state, me))
    discard_limit = int(state.discard_limit)
    if hand_size <= discard_limit:
        return _pick_best(candidates, probabilities)

    direct_spends = [action for action in candidates if action.action_type in _DIRECT_SPEND_TYPES]
    if direct_spends:
        return _pick_best(direct_spends, probabilities)

    return _pick_best(candidates, probabilities)


def _opening_spot(
    game: Game,
    action: Action,
    label: str,
    existing_resources: set[str],
    existing_pips_by_res: Mapping[str, int],
) -> OpeningSpot:
    node_id = int(action.value)
    tiles = _producing_tiles(game, node_id)
    node_resources = {str(tile.resource) for tile in tiles}
    node_pips_by_res: dict[str, int] = {}
    for tile in tiles:
        res = str(tile.resource)
        node_pips_by_res[res] = node_pips_by_res.get(res, 0) + _tile_pips(tile)

    port = _node_port(game, node_id)
    matching_port_pips = 0
    if port is not None and port != "3:1":
        matching_port_pips = node_pips_by_res.get(port, 0) + existing_pips_by_res.get(port, 0)

    return OpeningSpot(
        label=label,
        pips=opening_pips(game, node_id),
        distinct_resources=len(node_resources),
        new_resources=len(node_resources - existing_resources),
        port=port,
        matching_port_pips=matching_port_pips,
        best_road_pips=_best_road_pips(game, action, node_id),
    )


def _best_road_pips(game: Game, settlement_action: Action, node_id: int) -> int:
    clone = _copy_without_sharing_rng(game)
    clone.execute(settlement_action)
    existing_ids = {tile.id for tile in _producing_tiles(game, node_id)}
    best = 0
    for road in clone.playable_actions:
        if road.action_type != ActionType.BUILD_ROAD:
            continue
        start, end = road.value
        far = end if start == node_id else start
        fresh_pips = sum(
            _tile_pips(tile) for tile in _producing_tiles(game, far) if tile.id not in existing_ids
        )
        if fresh_pips > best:
            best = fresh_pips
    return best


def _producing_tiles(game: Game, node_id: int) -> list[LandTile]:
    return [
        tile
        for tile in game.state.board.map.adjacent_tiles[node_id]
        if tile.resource is not None and tile.number is not None
    ]


def _tile_pips(tile: LandTile) -> int:
    if tile.number is None:
        return 0
    return 6 - abs(7 - int(tile.number))


def _node_port(game: Game, node_id: int) -> str | None:
    for port_resource, nodes in game.state.board.map.port_nodes.items():
        if node_id in nodes:
            return "3:1" if port_resource is None else str(port_resource)
    return None


def _tile_touches_color(game: Game, coord: object, color: Color) -> bool:
    tile = game.state.board.map.land_tiles.get(coord)
    if tile is None:
        return False
    buildings = game.state.board.buildings
    for node_id in tile.nodes.values():
        building = buildings.get(node_id)
        if building is not None and building[0] == color:
            return True
    return False


def _find_type(actions: Sequence[Action], action_type: ActionType) -> Action | None:
    for action in actions:
        if action.action_type == action_type:
            return action
    return None


def _pick_best(candidates: Sequence[Action], probabilities: Mapping[str, float]) -> Action:
    return min(
        candidates,
        key=lambda action: (-probabilities.get(action_label(action), -1.0), action_label(action)),
    )
