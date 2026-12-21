"""Tests for Coach bot guardrails, opening alignment, and multi-step scoring."""

from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest

pytestmark = pytest.mark.engine

catanatron = pytest.importorskip("catanatron")

from catanatron.game import Game  # noqa: E402
from catanatron.models.actions import generate_playable_actions  # noqa: E402
from catanatron.models.enums import Action, ActionPrompt, ActionType  # noqa: E402
from catanatron.models.player import Color, SimplePlayer  # noqa: E402
from catanatron.state_functions import (  # noqa: E402
    player_freqdeck_add,
    player_key,
)

from catan_coach.engine.bot_registry import CoachSearchPlayer  # noqa: E402
from catan_coach.engine.coach_policy import (  # noqa: E402
    opening_settlement_scores,
    select_coach_action,
)
from catan_coach.engine.features import index_of  # noqa: E402
from catan_coach.engine.position import action_label  # noqa: E402
from catan_coach.engine.scoring import rank_resolved  # noqa: E402
from catan_coach.engine.trades import listed_actions  # noqa: E402
from catan_coach.engine.web import create_local_app  # noqa: E402

COLORS = (Color.RED, Color.BLUE, Color.WHITE, Color.ORANGE)


class _ConstantModel:
    name = "constant"

    def __init__(self, value: float = 0.25) -> None:
        self._value = value

    def predict(self, features: np.ndarray) -> np.ndarray:
        return np.full(features.shape[0], self._value, dtype=np.float64)


class _HandModel:
    name = "hand"

    def predict(self, features: np.ndarray) -> np.ndarray:
        col = index_of("P0_NUM_RESOURCES_IN_HAND", 4)
        return np.clip(0.05 * features[:, col], 0.0, 0.95)


def _setup_game(seed: int = 1) -> Game:
    return Game([SimplePlayer(color) for color in COLORS], seed=seed)


def _set_vp(game: Game, color: Color, visible: int, actual: int | None = None) -> None:
    key = player_key(game.state, color)
    game.state.player_state[f"{key}_VICTORY_POINTS"] = visible
    game.state.player_state[f"{key}_ACTUAL_VICTORY_POINTS"] = visible if actual is None else actual


def _clear_hand(game: Game, color: Color) -> None:
    key = player_key(game.state, color)
    for res in ("WOOD", "BRICK", "SHEEP", "WHEAT", "ORE"):
        game.state.player_state[f"{key}_{res}_IN_HAND"] = 0


def test_coach_search_defaults_to_upgraded_budget() -> None:
    assert CoachSearchPlayer.Params().simulations == 24


def test_guardrail_refuses_trade_from_match_point_leader() -> None:
    game = _setup_game()
    state = game.state
    state.is_initial_build_phase = False
    state.current_prompt = ActionPrompt.PLAY_TURN
    proposer, responder = COLORS[0], COLORS[1]
    state.current_turn_index = state.current_player_index = state.colors.index(proposer)
    state.player_state[f"{player_key(state, proposer)}_HAS_ROLLED"] = True
    _set_vp(game, proposer, 9)
    _set_vp(game, responder, 3)
    _clear_hand(game, proposer)
    _clear_hand(game, responder)
    player_freqdeck_add(state, proposer, [0, 2, 0, 0, 0])
    player_freqdeck_add(state, responder, [0, 0, 0, 1, 0])
    game.execute(Action(proposer, ActionType.OFFER_TRADE, (0, 2, 0, 0, 0, 0, 0, 0, 1, 0)))

    assert state.current_color() == responder
    probs = {
        action_label(a): 0.9 if a.action_type == ActionType.ACCEPT_TRADE else 0.1
        for a in game.playable_actions
    }
    chosen = select_coach_action(game, game.playable_actions, probs)
    assert chosen.action_type == ActionType.REJECT_TRADE


def test_guardrail_confirms_safe_partner_or_cancels_nine_vp_leader() -> None:
    game = _setup_game()
    state = game.state
    state.is_initial_build_phase = False
    state.current_prompt = ActionPrompt.PLAY_TURN
    proposer, safe, leader = COLORS[0], COLORS[1], COLORS[2]
    state.current_turn_index = state.current_player_index = state.colors.index(proposer)
    state.player_state[f"{player_key(state, proposer)}_HAS_ROLLED"] = True
    _set_vp(game, proposer, 4)
    _set_vp(game, safe, 3)
    _set_vp(game, leader, 9)
    _set_vp(game, COLORS[3], 2)
    for col, cards in (
        (proposer, [0, 0, 0, 2, 0]),
        (safe, [0, 1, 0, 0, 0]),
        (leader, [0, 1, 0, 0, 0]),
    ):
        _clear_hand(game, col)
        player_freqdeck_add(state, col, cards)
    game.execute(Action(proposer, ActionType.OFFER_TRADE, (0, 0, 0, 2, 0, 0, 1, 0, 0, 0)))
    while state.current_prompt == ActionPrompt.DECIDE_TRADE:
        accept = state.current_color() in (safe, leader)
        atype = ActionType.ACCEPT_TRADE if accept else ActionType.REJECT_TRADE
        game.execute(next(a for a in game.playable_actions if a.action_type == atype))

    probs = {action_label(a): 0.2 for a in game.playable_actions}
    for act in game.playable_actions:
        if act.action_type == ActionType.CONFIRM_TRADE and act.value[10] == leader:
            probs[action_label(act)] = 0.9
        elif act.action_type == ActionType.CONFIRM_TRADE and act.value[10] == safe:
            probs[action_label(act)] = 0.5
    chosen = select_coach_action(game, game.playable_actions, probs)
    assert chosen.action_type == ActionType.CONFIRM_TRADE
    assert chosen.value[10] == safe

    only_leader = [
        act
        for act in game.playable_actions
        if act.action_type != ActionType.CONFIRM_TRADE or act.value[10] == leader
    ]
    assert select_coach_action(game, only_leader, probs).action_type == ActionType.CANCEL_TRADE


def test_guardrail_spends_when_over_discard_limit() -> None:
    game = _setup_game()
    for _ in range(16):
        game.play_tick()
    state = game.state
    actor = state.current_color()
    state.player_state[f"{player_key(state, actor)}_HAS_ROLLED"] = True
    _clear_hand(game, actor)
    player_freqdeck_add(state, actor, [4, 4, 0, 2, 2])
    game.playable_actions = generate_playable_actions(state)
    actions = listed_actions(game)
    assert any(a.action_type == ActionType.END_TURN for a in actions)
    assert any(a.action_type == ActionType.BUILD_ROAD for a in actions)

    probs = {action_label(a): 0.9 if a.action_type == ActionType.END_TURN else 0.1 for a in actions}
    chosen = select_coach_action(game, actions, probs)
    assert chosen.action_type != ActionType.END_TURN


def test_guardrail_robs_visible_leader_without_seeing_hidden_vp() -> None:
    game = _setup_game()
    for _ in range(16):
        game.play_tick()
    state = game.state
    actor = state.current_color()
    opponents = [color for color in state.colors if color != actor]
    leader, decoy = opponents[0], opponents[1]
    _set_vp(game, actor, 3)
    _set_vp(game, leader, 7, actual=7)
    _set_vp(game, decoy, 3, actual=9)  # hidden VP cards must not leak!
    _set_vp(game, opponents[2], 3)
    for col in opponents:
        _clear_hand(game, col)
        player_freqdeck_add(state, col, [1, 0, 0, 0, 0])

    # Place robber options by finding tiles belonging to leader and decoy.
    state.current_prompt = ActionPrompt.MOVE_ROBBER
    game.playable_actions = generate_playable_actions(state)
    leader_moves = [a for a in game.playable_actions if a.value[1] == leader]
    decoy_moves = [a for a in game.playable_actions if a.value[1] == decoy]
    assert leader_moves and decoy_moves

    probs = {action_label(a): 0.1 for a in game.playable_actions}
    probs[action_label(decoy_moves[0])] = 0.99
    chosen = select_coach_action(game, game.playable_actions, probs)
    assert chosen.value[1] == leader


def test_rank_resolved_marks_immediate_win_as_one() -> None:
    game = _setup_game()
    for _ in range(16):
        game.play_tick()
    state = game.state
    actor = state.current_color()
    state.player_state[f"{player_key(state, actor)}_HAS_ROLLED"] = True
    _set_vp(game, actor, 9)
    _clear_hand(game, actor)
    player_freqdeck_add(state, actor, [0, 0, 0, 2, 3])
    game.playable_actions = generate_playable_actions(state)
    assert any(a.action_type == ActionType.BUILD_CITY for a in game.playable_actions)

    analysis = rank_resolved(game, _ConstantModel(0.2))
    assert analysis.ranked[0].action.label.startswith("BUILD_CITY")
    assert analysis.ranked[0].win_probability == pytest.approx(1.0)


def test_rank_resolved_expands_knight_through_robber_without_leaking_cards() -> None:
    game = _setup_game()
    for _ in range(16):
        game.play_tick()
    state = game.state
    actor = state.current_color()
    key = player_key(state, actor)
    state.player_state[f"{key}_KNIGHT_IN_HAND"] = 1
    state.player_state[f"{key}_KNIGHT_OWNED_AT_START"] = True
    state.player_state[f"{key}_HAS_ROLLED"] = True
    opponents = [c for c in state.colors if c != actor]
    _clear_hand(game, opponents[0])
    player_freqdeck_add(state, opponents[0], [1, 0, 0, 0, 0])
    _clear_hand(game, opponents[1])
    player_freqdeck_add(state, opponents[1], [0, 0, 0, 0, 1])
    game.playable_actions = generate_playable_actions(state)

    # _HandModel scores higher after stealing a card, so 2-step knight beats pre-robber hand size.
    before_hand = sum(
        state.player_state[f"{key}_{r}_IN_HAND"] for r in ("WOOD", "BRICK", "SHEEP", "WHEAT", "ORE")
    )
    analysis = rank_resolved(game, _HandModel())
    knight = next(row for row in analysis.ranked if row.action.label == "PLAY_KNIGHT_CARD")
    assert knight.win_probability == pytest.approx(0.05 * (before_hand + 1))


def test_web_opening_recommendations_follow_board_heuristic(tmp_path: Path) -> None:
    app = create_local_app(database_path=tmp_path / "games.sqlite", testing=True)
    client = app.test_client()
    created = client.post(
        "/api/games",
        json={
            "players": ["HUMAN", "COACH_MODEL", "COACH_MODEL", "COACH_SEARCH"],
            "map_template": "BASE",
        },
    ).get_json()
    game_id = created["game_id"]

    # Step until it's the human's initial settlement turn.
    state = client.get(f"/api/games/{game_id}/states/latest").get_json()
    while state["current_color"] in state["bot_colors"]:
        state = client.post(
            f"/api/games/{game_id}/actions?state_index={state['state_index']}", json=None
        ).get_json()

    probs = client.get(f"/api/games/{game_id}/win-probabilities").get_json()
    live = client.get(f"/api/games/{game_id}/analysis").get_json()
    replay = client.get(f"/api/games/{game_id}/states/{state['state_index']}/analysis").get_json()

    assert probs["is_opening_settlement"] is True
    assert probs["opening_nodes"][0]["action"] == live["actions"][0]["action"]
    assert probs["opening_nodes"][0]["action"] == replay["lines"][0]["action"]
    assert probs["opening_nodes"][0]["pips"] >= 9
    assert "board pips" in live["notice"]
    assert "board pips" in replay["notice"]

    # Verify helper matches direct scoring on the live position.
    from catan_coach.engine.history import get_game_state

    with app.app_context():
        live_game = get_game_state(game_id)
    scores = opening_settlement_scores(live_game)
    assert live["actions"][0]["action"] == min(scores, key=lambda label: (-scores[label], label))

    # Even if a client posts continuous search on an opening settlement, return heuristic order.
    searched = client.post(
        f"/api/games/{game_id}/search",
        json={"mode": "continuous", "state_index": state["state_index"]},
    ).get_json()
    assert searched["source"] == "immediate"
    assert searched["running"] is False
    assert searched["lines"][0]["action"] == live["actions"][0]["action"]
    assert "board pips" in searched["notice"]

    # Play the opening settlement and verify review skips raw GBDT opening settlement grading.
    played = state["current_playable_actions"][0]
    client.post(f"/api/games/{game_id}/actions?state_index={state['state_index']}", json=played)
    review = client.get(f"/api/games/{game_id}/review").get_json()
    assert all(row["ply"] != state["state_index"] for row in review["decisions"])


def test_guardrail_refuses_trade_from_hidden_dev_card_threat() -> None:
    game = _setup_game()
    state = game.state
    state.is_initial_build_phase = False
    state.current_prompt = ActionPrompt.PLAY_TURN
    proposer, responder = COLORS[0], COLORS[1]
    state.current_turn_index = state.current_player_index = state.colors.index(proposer)
    p_key = player_key(state, proposer)
    r_key = player_key(state, responder)
    state.player_state[f"{p_key}_HAS_ROLLED"] = True
    _set_vp(game, proposer, 6)
    _set_vp(game, responder, 5)
    # Use 3 KNIGHT cards (not VP cards) to verify rule uses public count, never card identities.
    state.player_state[f"{p_key}_KNIGHT_IN_HAND"] = 3
    _clear_hand(game, proposer)
    _clear_hand(game, responder)
    player_freqdeck_add(state, proposer, [0, 0, 0, 1, 0])
    player_freqdeck_add(state, responder, [0, 0, 0, 0, 1])
    game.execute(Action(proposer, ActionType.OFFER_TRADE, (0, 0, 0, 1, 0, 0, 0, 0, 0, 1)))

    probs = {
        action_label(a): 0.9 if a.action_type == ActionType.ACCEPT_TRADE else 0.1
        for a in game.playable_actions
    }
    assert select_coach_action(game, game.playable_actions, probs).action_type == (
        ActionType.REJECT_TRADE
    )

    # Holding 3 VP cards caps remaining hidden VP cards at 2 (6 + 2 = 8 < 9), allowing trade.
    state.player_state[f"{r_key}_VICTORY_POINT_IN_HAND"] = 3
    assert select_coach_action(game, game.playable_actions, probs).action_type == (
        ActionType.ACCEPT_TRADE
    )

    # Early-game opponent with 3 unplayed dev cards (2 + 3 = 5 < 9) stays tradeable.
    state.player_state[f"{r_key}_VICTORY_POINT_IN_HAND"] = 0
    _set_vp(game, proposer, 2)
    assert select_coach_action(game, game.playable_actions, probs).action_type == (
        ActionType.ACCEPT_TRADE
    )


def test_guardrail_cancels_confirm_when_only_hidden_dev_threat_accepts() -> None:
    game = _setup_game()
    state = game.state
    state.is_initial_build_phase = False
    state.current_prompt = ActionPrompt.PLAY_TURN
    proposer, leader = COLORS[0], COLORS[1]
    state.current_turn_index = state.current_player_index = state.colors.index(proposer)
    state.player_state[f"{player_key(state, proposer)}_HAS_ROLLED"] = True
    _set_vp(game, proposer, 4)
    _set_vp(game, leader, 6)
    state.player_state[f"{player_key(state, leader)}_KNIGHT_IN_HAND"] = 3
    _clear_hand(game, proposer)
    _clear_hand(game, leader)
    player_freqdeck_add(state, proposer, [0, 0, 0, 1, 0])
    player_freqdeck_add(state, leader, [0, 0, 0, 0, 1])
    game.execute(Action(proposer, ActionType.OFFER_TRADE, (0, 0, 0, 1, 0, 0, 0, 0, 0, 1)))
    while state.current_prompt == ActionPrompt.DECIDE_TRADE:
        accept = state.current_color() == leader
        atype = ActionType.ACCEPT_TRADE if accept else ActionType.REJECT_TRADE
        game.execute(next(a for a in game.playable_actions if a.action_type == atype))

    probs = {
        action_label(a): 0.9 if a.action_type == ActionType.CONFIRM_TRADE else 0.1
        for a in game.playable_actions
    }
    assert select_coach_action(game, game.playable_actions, probs).action_type == (
        ActionType.CANCEL_TRADE
    )
