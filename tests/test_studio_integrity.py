"""Studio regressions using isolated games and the actual HTTP/persistence boundary."""

import random
import shutil
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Barrier

import numpy as np
import pytest
from catanatron.game import Game
from catanatron.models.actions import generate_playable_actions
from catanatron.models.enums import Action, ActionPrompt, ActionType
from catanatron.models.player import Color
from catanatron.registry import REGISTRY
from catanatron.state_functions import player_freqdeck_add, player_key
from catanatron.web.models import db, upsert_game_state
from flask import Flask
from sqlalchemy import event

from catan_coach.domain.search import Budget
from catan_coach.engine.features import index_of
from catan_coach.engine.position import action_label
from catan_coach.engine.review import match_played_label
from catan_coach.engine.scoring import rank_resolved
from catan_coach.engine.search import refine_position
from catan_coach.engine.web import create_local_app
from catan_coach.models.gbdt import calibration_sidecar

pytestmark = pytest.mark.engine


def _turn(hand: list[int], *, bot: bool = False) -> tuple[Game, Color]:
    game = Game(REGISTRY.build_all(["HUMAN", "R", "R", "R"]), seed=42)
    state = game.state
    actor = next(player.color for player in state.players if player.is_bot == bot)
    state.current_player_index = state.current_turn_index = state.colors.index(actor)
    state.is_initial_build_phase = False
    state.current_prompt = ActionPrompt.PLAY_TURN
    key = player_key(state, actor)
    state.player_state[f"{key}_HAS_ROLLED"] = True
    state.player_state[f"{key}_VICTORY_POINTS"] = 2
    state.player_state[f"{key}_ACTUAL_VICTORY_POINTS"] = 2
    player_freqdeck_add(state, actor, hand)
    game.playable_actions = generate_playable_actions(state)
    return game, actor


def _save(app: Flask, game: Game) -> str:
    with app.app_context():
        upsert_game_state(game)
    return f"/api/games/{game.id}"


def test_concurrent_actions_commit_exactly_one_ply(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from catan_coach.engine import web
    from catan_coach.engine.history import get_game_state

    app = create_local_app(database_path=tmp_path / "games.sqlite", testing=True)
    game, actor = _turn([0, 0, 1, 1, 1])
    url = _save(app, game)
    rendezvous = Barrier(2, timeout=10)

    def same_head(game_id: str) -> Game:
        current = get_game_state(game_id)
        rendezvous.wait()
        return current

    def submit() -> int:
        client = app.test_client()
        return client.post(
            url + "/actions?state_index=0", json=[actor.value, "END_TURN", None]
        ).status_code

    with monkeypatch.context() as patch, ThreadPoolExecutor(max_workers=2) as workers:
        patch.setattr(web, "get_game_state", same_head)
        first, second = workers.submit(submit), workers.submit(submit)
        assert sorted([first.result(), second.result()]) == [200, 409]
    client = app.test_client()
    assert client.get(url + "/states/latest").get_json()["state_index"] == 1
    assert client.get(url + "/analysis?state_index=0").status_code == 409
    assert len(client.get(url + "/timeline").get_json()["points"]) == 2


def test_review_keeps_exact_custom_offers_across_batches(tmp_path: Path) -> None:
    app = create_local_app(database_path=tmp_path / "games.sqlite", testing=True)
    client = app.test_client()
    game, actor = _turn([3, 1, 2, 0, 0])
    url = _save(app, game)
    labels = []
    for amounts in [(1, 0, 0, 0, 0, 0, 0, 0, 0, 2), (1, 1, 0, 0, 0, 0, 0, 0, 1, 1)]:
        index = len(game.state.action_records)
        offer = Action(actor, ActionType.OFFER_TRADE, amounts)
        labels.append(action_label(offer))
        if index == 0:
            response = client.post(
                f"{url}/actions?state_index=0", json=[actor.value, "OFFER_TRADE", amounts]
            )
            assert response.status_code == 200
        game.execute(offer)
        while game.state.current_color() != actor:
            game.execute(
                next(a for a in game.playable_actions if a.action_type == ActionType.REJECT_TRADE)
            )
        _save(app, game)
        lines = client.get(f"{url}/states/{index}/analysis").get_json()
        assert lines["played"] == labels[-1]
        assert labels[-1] in {row["action"] for row in lines["lines"]}
    first = client.get(url + "/review?batch=1").get_json()
    assert not first["complete"]
    second = client.get(url + "/review?batch=1").get_json()
    assert [row["played"] for row in second["decisions"]] == labels
    # A final batch advances past the last bot responses.
    final = client.get(url + "/review?batch=1").get_json()
    assert final["complete"] and final["through_index"] == len(game.state.action_records)
    assert final["decisions"] == second["decisions"]
    with pytest.raises(ValueError):
        match_played_label(labels[0], [labels[1]])


@pytest.mark.parametrize("bot", [True, False])
def test_private_development_card_and_vp_respect_human_seat(tmp_path: Path, bot: bool) -> None:
    app = create_local_app(database_path=tmp_path / "games.sqlite", testing=True)
    client = app.test_client()
    game, actor = _turn([0, 0, 1, 1, 1], bot=bot)
    deck = game.state.development_listdeck
    deck.append(deck.pop(deck.index("VICTORY_POINT")))
    url = _save(app, game)
    game.execute(Action(actor, ActionType.BUY_DEVELOPMENT_CARD, None))
    _save(app, game)
    summary = client.get("/api/games?details=1").get_json()[0]
    assert summary["vps"][actor.value] == (2 if bot else 3)
    for _ in range(2):
        point = client.get(url + "/timeline").get_json()["points"][-1]
        assert point["detail"] == (None if bot else "VICTORY_POINT")
        assert ("VICTORY_POINT" in point["played"]) != bot


def test_draw_is_weighted_and_search_cannot_see_future_cards() -> None:
    game, _ = _turn([0, 0, 1, 1, 1])
    game.state.development_listdeck = ["KNIGHT", "KNIGHT", "VICTORY_POINT"]

    class Points:
        name = "points"

        def predict(self, features: np.ndarray) -> np.ndarray:
            return np.asarray(features[:, index_of("P0_VICTORY_POINT_IN_HAND", 4)] ** 2)

    def scores() -> list[object]:
        return list(
            refine_position(
                game,
                Points(),
                budget=Budget("simulations", simulations=6),
                clock=lambda: 0,
                rng=random.Random(51),
                stop=lambda: False,
                max_depth=2,
            )
        )

    before = game.state.random.getstate()
    first = scores()
    draw = next(
        row
        for row in rank_resolved(game, Points()).ranked
        if row.action.label == "BUY_DEVELOPMENT_CARD"
    )
    assert draw.win_probability == pytest.approx(1 / 3)
    assert game.state.random.getstate() == before
    assert game.state.development_listdeck[-1] == "VICTORY_POINT"
    game.state.development_listdeck.reverse()
    game.state.random.seed(999)
    assert scores() == first


def test_roll_integrates_all_36_dice_outcomes_without_using_saved_rng() -> None:
    from catan_coach.domain.position import Action as Label
    from catan_coach.engine.position import EnginePosition

    game = Game(REGISTRY.build_all(["HUMAN", "R", "R"]), seed=7)
    while game.state.is_initial_build_phase:
        game.play_tick()
    position = EnginePosition(game)
    original = position.weighted_observations(Label("ROLL"))
    assert [round(w * 36) for w, _ in original] == [1, 2, 3, 4, 5, 6, 5, 4, 3, 2, 1]
    game.state.random.seed(987)
    changed = position.weighted_observations(Label("ROLL"))
    for (_, before), (_, after) in zip(original, changed, strict=True):
        assert np.array_equal(before, after)


def test_robber_odds_pool_hidden_resources_and_redact_the_result() -> None:
    from catanatron.models.enums import ActionRecord

    from catan_coach.engine.chance import outcomes
    from catan_coach.engine.timeline import _visible_action

    game, actor = _turn([0, 0, 0, 1, 0], bot=True)
    others = [player for player in game.state.players if player.color != actor]
    victim = others[0].color
    player_freqdeck_add(game.state, victim, [1, 0, 0, 0, 0])
    player_freqdeck_add(game.state, others[1].color, [0, 0, 0, 0, 3])
    move = Action(actor, ActionType.MOVE_ROBBER, ((0, 0, 0), victim))
    assert dict(outcomes(game, move) or ()) == {"WOOD": 0.25, "ORE": 0.75}
    record = ActionRecord(move, "WOOD")
    detail, label = _visible_action(record, victim.value)
    assert detail is None and "WOOD" not in label
    assert _visible_action(record, actor.value)[0] == "WOOD"


def test_live_query_count_is_bounded_at_long_histories(tmp_path: Path) -> None:
    app = create_local_app(database_path=tmp_path / "games.sqlite", testing=True)
    client = app.test_client()
    game = Game(REGISTRY.build_all(["HUMAN", "R", "R"]), seed=41, vps_to_win=20)
    url = _save(app, game)
    queries: list[str] = []

    def record(_conn: object, _cursor: object, sql: str, *_args: object) -> None:
        if sql.startswith("SELECT"):
            queries.append(sql)

    with app.app_context():
        engine = db.engine
    event.listen(engine, "before_cursor_execute", record)
    try:
        for ply in (5, 50, 200):
            while len(game.state.action_records) < ply:
                game.play_tick()
            _save(app, game)
            queries.clear()
            endpoint = f"{url}/win-probabilities?state_index={ply}"
            first = client.get(endpoint).get_json()
            assert first["state_index"] == ply
            assert len(queries) <= 3
            queries.clear()
            assert client.get(endpoint).get_json() == first
            assert len(queries) == 1
            game.play_tick()
            _save(app, game)
            queries.clear()
            after = client.get(url + "/win-probabilities").get_json()
            assert len(queries) == 1
            for color, before in first["win_probabilities"].items():
                assert after["deltas"][color] == pytest.approx(
                    after["win_probabilities"][color] - before
                )
    finally:
        event.remove(engine, "before_cursor_execute", record)


def test_sidecar_change_invalidates_analysis_review_timeline_and_search(tmp_path: Path) -> None:
    bundled = Path(__file__).parents[1] / "model.txt"
    tree = tmp_path / "model.txt"
    shutil.copyfile(bundled, tree)
    sidecar = calibration_sidecar(tree)
    app = create_local_app(database_path=tmp_path / "game.sqlite", model_path=tree, testing=True)
    client = app.test_client()
    game, actor = _turn([0, 0, 1, 1, 1])
    url = _save(app, game)
    game.execute(Action(actor, ActionType.END_TURN, None))
    _save(app, game)

    def results() -> tuple[float, float, float, float]:
        review = client.get(url + "/review").get_json()
        timeline = client.get(url + "/timeline").get_json()
        live = client.get(url + "/win-probabilities").get_json()
        search = client.post(
            url + "/search", json={"mode": "immediate", "state_index": 0}
        ).get_json()
        return (
            review["decisions"][0]["win_probability"],
            timeline["points"][-1]["win_probs"][actor.value],
            live["win_probabilities"][actor.value],
            search["lines"][0]["win_probability"],
        )

    raw = results()
    assert raw[0] != 0.25 and raw[1] != 0.25 and raw[3] != 0.25
    sidecar.write_text('{"knots":[[0,0.25],[1,0.25]]}', encoding="utf-8")
    assert results() == pytest.approx((0.25, 0.25, 0.25, 0.25))
    sidecar.unlink()
    assert results() == pytest.approx(raw)

    from catan_coach.models.train import train_matrix

    # An alternative tree with the same display name must also miss every cache.
    features = np.zeros((40, 4))
    train_matrix(features, np.tile([1.0, 0.0], 20), seed=5, rounds=1).save(tree)
    assert results() == pytest.approx((0.5, 0.25, 0.25, 0.5))
