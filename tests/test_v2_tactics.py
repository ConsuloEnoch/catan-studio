"""Small, reproducible V2 regression positions. No user saves required."""

from pathlib import Path

import numpy as np
import pytest
from catanatron.game import Game
from catanatron.models.actions import generate_playable_actions
from catanatron.models.enums import RESOURCES, ActionType
from catanatron.models.player import Color
from catanatron.registry import REGISTRY
from catanatron.state_functions import player_key
from catanatron.web.models import upsert_game_state

from catan_coach.domain.analysis import Contribution
from catan_coach.domain.position import Action
from catan_coach.domain.review import Decision, review_decisions
from catan_coach.engine.coach_policy import select_coach_action
from catan_coach.engine.features import index_of
from catan_coach.engine.lines import position_lines
from catan_coach.engine.position import EnginePosition, action_label
from catan_coach.engine.scoring import rank_resolved
from catan_coach.engine.tactical_solver import winning_lines
from catan_coach.engine.timeline import previous_probabilities, seat_win_probabilities
from catan_coach.engine.trades import listed_actions
from catan_coach.engine.web import create_local_app
from catan_coach.models.baselines import ConstantModel

pytestmark = pytest.mark.engine


def _give(game: Game, color: Color, cards: list[int]) -> None:
    key = player_key(game.state, color)
    for resource, n in zip(RESOURCES, cards, strict=True):
        game.state.player_state[f"{key}_{resource}_IN_HAND"] = n


def _turn(cards: list[int], *, bot: bool = False, points: int = 9) -> Game:
    game = Game(REGISTRY.build_all(["HUMAN", "R", "R", "R"]), seed=51)
    while game.state.is_initial_build_phase:
        game.execute(game.playable_actions[0])
    state = game.state
    actor = next(p.color for p in state.players if p.is_bot == bot)
    state.current_turn_index = state.current_player_index = state.colors.index(actor)
    key = player_key(state, actor)
    state.player_state[f"{key}_VICTORY_POINTS"] = points
    state.player_state[f"{key}_ACTUAL_VICTORY_POINTS"] = points
    state.player_state[f"{key}_HAS_ROLLED"] = True
    _give(game, actor, cards)
    game.playable_actions = generate_playable_actions(state)
    return game


def test_both_maritime_starts_win_and_are_accepted_in_review() -> None:
    game = _turn([4, 4, 0, 1, 3])
    actor = game.state.current_color()
    before = (len(game.state.action_records), game.state.random.getstate())
    model = ConstantModel(4)
    starts = winning_lines(game)
    assert len(starts) >= 2
    assert all(label.startswith("MARITIME_TRADE") for label in starts)
    for label, line in starts.items():
        assert len(line) == 2 and label == line[0] and line[1].startswith("BUILD_CITY")
        check = game.copy()
        for step in line:
            check.execute(next(a for a in check.playable_actions if action_label(a) == step))
        assert check.winning_color() == actor
    analysis = rank_resolved(game, model)
    assert {r.action.label for r in analysis.ranked if r.winning_line} == set(starts)
    assert all(r.win_probability == 1 and r.loss == 0 for r in analysis.ranked if r.winning_line)
    played = max(starts)
    row = review_decisions(
        [Decision(before[0], Action(played), EnginePosition(game))],
        model,
        analyzer=lambda *_: analysis,
    )[0]
    assert (row.best, row.grade, row.winning_line) == (played, "best", starts[played])
    lines = position_lines(game, model, played=played)["lines"]
    assert isinstance(lines, list)
    assert {r["action"] for r in lines if r["winning_line"]} == set(starts)
    assert before == (len(game.state.action_records), game.state.random.getstate())


def test_a_saturated_prediction_is_not_a_proof_or_a_spent_offer() -> None:
    game = _turn([4, 4, 0, 1, 3])
    actions = listed_actions(game)
    scores = {
        action_label(a): 1.0 if a.action_type == ActionType.OFFER_TRADE else 0.2 for a in actions
    }
    assert 1.0 in scores.values()
    starts = frozenset(winning_lines(game))
    assert action_label(select_coach_action(game, actions, scores, winning_starts=starts)) in starts
    chosen = select_coach_action(game, actions, scores)
    assert chosen.action_type in (ActionType.MARITIME_TRADE, ActionType.BUILD_ROAD)


@pytest.mark.parametrize("available", [True, False])
def test_only_a_playable_year_of_plenty_can_fund_a_winning_city(available: bool) -> None:
    game = _turn([0, 0, 0, 0, 3])
    key = player_key(game.state, game.state.current_color())
    game.state.player_state[f"{key}_YEAR_OF_PLENTY_IN_HAND"] = 1
    game.state.player_state[f"{key}_YEAR_OF_PLENTY_OWNED_AT_START"] = available
    game.playable_actions = generate_playable_actions(game.state)
    wins = winning_lines(game)
    assert bool(wins) is available
    assert all(k.startswith("PLAY_YEAR_OF_PLENTY") for k in wins)
    assert not any(k.startswith("OFFER_TRADE") for k in wins)


def test_immediate_wins_and_later_wins_keep_all_equivalent_starts() -> None:
    game = _turn([4, 4, 0, 2, 3])
    result = rank_resolved(game, ConstantModel(4))
    assert len(result.ranked[0].winning_line) == 1
    wins = [row for row in result.ranked if row.winning_line]
    assert {len(row.winning_line) for row in wins} == {1, 2}
    assert len(wins) > 5
    payload = position_lines(game, ConstantModel(4))
    lines = payload["lines"]
    assert isinstance(lines, list)
    assert {r["action"] for r in lines} == {r.action.label for r in wins}


def test_interior_node_prior_uses_terminal_payoff_without_two_step_search(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def unexpected(_: Game) -> dict[str, tuple[str, ...]]:
        raise AssertionError("interior prior attempted another search")

    monkeypatch.setattr("catan_coach.engine.scoring.winning_lines", unexpected)
    game = _turn([0, 0, 0, 2, 3])
    result = rank_resolved(game, ConstantModel(4), expand_knight=False)
    assert result.ranked[0].win_probability == 1.0


@pytest.mark.parametrize(
    ("deck", "expected"),
    [(["KNIGHT"], 0.25), (["VICTORY_POINT"], 1.0), (["VICTORY_POINT", "KNIGHT"], 0.625)],
)
def test_draw_only_uses_the_model_for_nonterminal_outcomes(
    deck: list[str], expected: float
) -> None:
    class NonTerminal:
        name = "nonterminal"

        def predict(self, features: np.ndarray) -> np.ndarray:
            assert (features[:, index_of("P0_ACTUAL_VPS", 4)] < 10).all()
            return np.full(len(features), 0.25)

        def explain(self, features: np.ndarray) -> tuple[tuple[Contribution, ...], ...]:
            assert (features[:, index_of("P0_ACTUAL_VPS", 4)] < 10).all()
            return tuple((Contribution("hand", 0.2),) for _ in features)

    game = _turn([0, 0, 1, 1, 1])
    game.state.development_listdeck = deck.copy()
    result = rank_resolved(game, NonTerminal())
    buy = next(r for r in result.ranked if r.action.label == "BUY_DEVELOPMENT_CARD")
    assert buy.win_probability == pytest.approx(expected)
    assert buy.winning_line == ()
    if expected == 1:
        assert buy.reasons == ()
    if expected == 0.625:
        assert buy.reasons == (Contribution("hand", 0.1),)
    assert game.state.development_listdeck == deck


class _Sensitive:
    name = "sensitive"

    def predict(self, features: np.ndarray) -> np.ndarray:
        held = features[:, index_of("P0_VICTORY_POINT_IN_HAND", 4)]
        own = features[:, index_of("P0_WOOD_IN_HAND", 4)]
        rival = features[:, index_of("P1_NUM_RESOURCES_IN_HAND", 4)]
        return np.asarray(0.1 + 0.3 * held + 0.04 * own + 0.02 * rival)

    def explain(self, features: np.ndarray) -> tuple[tuple[Contribution, ...], ...]:
        return tuple((Contribution("hand", float(x)),) for x in self.predict(features))


def test_monopoly_uses_only_public_hand_sizes_and_aggregate_resources() -> None:
    game = _turn([0, 0, 0, 0, 0], points=3)
    actor = game.state.current_color()
    key = player_key(game.state, actor)
    game.state.player_state[f"{key}_MONOPOLY_IN_HAND"] = 1
    game.state.player_state[f"{key}_MONOPOLY_OWNED_AT_START"] = True
    game.playable_actions = generate_playable_actions(game.state)
    rivals = [c for c in game.state.colors if c != actor]
    first = [2, 0, 0, 0, 0]
    second = [0, 0, 2, 0, 0]
    _give(game, rivals[0], first)
    _give(game, rivals[1], second)
    prior = game.state.random.getstate()
    original = rank_resolved(game, _Sensitive())
    original_bar = seat_win_probabilities(game, _Sensitive(), fallback=False, state_index=16)
    _give(game, rivals[0], second)
    _give(game, rivals[1], first)
    assert any(r.action.label.startswith("PLAY_MONOPOLY") for r in original.ranked)
    assert rank_resolved(game, _Sensitive()) == original
    assert (
        seat_win_probabilities(game, _Sensitive(), fallback=False, state_index=16) == original_bar
    )
    assert game.state.random.getstate() == prior


def test_live_previous_and_cached_timeline_ignore_opponents_private_draw(tmp_path: Path) -> None:
    app = create_local_app(database_path=tmp_path / "tests.sqlite", testing=True)
    client = app.test_client()
    results = []
    for card in ("KNIGHT", "VICTORY_POINT"):
        game = _turn([0, 0, 1, 1, 1], bot=True, points=3)
        actor = game.state.current_color()
        deck = game.state.development_listdeck
        deck.append(deck.pop(deck.index(card)))
        with app.app_context():
            upsert_game_state(game)
            game.execute(
                next(
                    a
                    for a in game.playable_actions
                    if a.action_type == ActionType.BUY_DEVELOPMENT_CARD
                )
            )
            upsert_game_state(game)
        url = f"/api/games/{game.id}"
        live = client.get(url + "/win-probabilities").get_json()
        history = client.get(url + "/timeline").get_json()
        assert client.get(url + "/timeline").get_json()["points"] == history["points"]
        assert live["win_probabilities"] == pytest.approx(history["points"][-1]["win_probs"])
        assert sum(live["win_probabilities"].values()) == pytest.approx(1)
        rival = next(s for s in live["seats"] if s["color"] == actor.value)
        assert rival["estimated"] and not rival["reasons"]
        results.append((live, history["points"], previous_probabilities(game, _Sensitive())))
    assert results[0] == results[1]
