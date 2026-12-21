"""Regressions for whole-hand discard decisions and the two information boundaries."""

from __future__ import annotations

import json
import random
from collections import Counter
from pathlib import Path

import numpy as np
import pytest

from catan_coach.engine import bot_registry
from catan_coach.engine.development_belief import belief, estimates, private_world
from catan_coach.engine.discard import _scores, baskets, discard_advice
from catan_coach.engine.features import feature_vector, index_of
from catan_coach.engine.history import get_game_state
from catan_coach.engine.informed_play import _card_values, feasible_offer
from catan_coach.engine.position import _copy_without_sharing_rng, action_label
from catan_coach.engine.scoring import rank_resolved
from catan_coach.engine.web import create_local_app
from tests.test_studio_integrity import _save, _turn

pytestmark = pytest.mark.engine
enums = pytest.importorskip("catanatron.models.enums")
sf = pytest.importorskip("catanatron.state_functions")
actions = pytest.importorskip("catanatron.models.actions")
registry = pytest.importorskip("catanatron.registry").REGISTRY
storage = pytest.importorskip("catanatron.web.models")
ActionType = enums.ActionType
Action = enums.Action
RESOURCES = enums.RESOURCES


class WantsOre:
    name = "ore"

    def predict(self, features: np.ndarray) -> np.ndarray:
        return np.asarray(features[:, index_of("P0_ORE_IN_HAND", 4)] / 19)


@pytest.mark.parametrize(
    ("hand", "required", "total"),
    [((4, 3, 1, 2, 3), 6, 77), ((0, 2, 3, 1, 3), 4, 19), ((0, 0, 0, 0, 8), 4, 1)],
)
def test_all_discard_combinations_match_real_moves(
    hand: tuple[int, ...], required: int, total: int
) -> None:
    game, actor = _turn(list(hand))
    state = game.state
    state.current_prompt = enums.ActionPrompt.DISCARD
    state.is_discarding = True
    state.discard_counts[state.current_player_index] = required
    state.resource_freqdeck = [19 - x for x in hand]
    game.playable_actions = actions.generate_playable_actions(state)
    initial = game.random.getstate()
    expected = []
    for counts in baskets(hand, required):
        copy = _copy_without_sharing_rng(game)
        for res, n in zip(RESOURCES, counts, strict=True):
            for _ in range(n):
                copy.execute(Action(actor, ActionType.DISCARD_RESOURCE, res))
        expected.append(feature_vector(copy, actor))

    class CheckRows:
        name = "check"

        def predict(self, features: np.ndarray) -> np.ndarray:
            np.testing.assert_equal(features, np.stack(expected))
            return WantsOre().predict(features)

    assert len(list(_scores(game, hand, required, CheckRows()))) == len(expected) == total
    plan = discard_advice(game, WantsOre(), fallback=False)
    assert plan and plan["combinations"] == total
    rows = plan["options"]
    assert isinstance(rows, list) and len(rows) == min(total, 3)
    for row in rows:
        assert len(row["discard"]) == required
        assert Counter(row["keep"] + row["discard"]) == Counter(
            dict(zip(RESOURCES, hand, strict=True))
        )
        assert row["win_probability"] == pytest.approx(row["keep"].count("ORE") / 19)
    assert initial == game.random.getstate() and not game.state.action_records


def test_discard_api_partial_replay_fallback_and_private_turn(tmp_path: Path) -> None:
    app = create_local_app(
        database_path=tmp_path / "db.sqlite", model_path=tmp_path / "none", testing=True
    )
    client = app.test_client()
    for bot in (False, True):
        game, actor = _turn([4, 3, 1, 2, 3], bot=bot)
        state = game.state
        state.is_discarding = True
        state.current_prompt = enums.ActionPrompt.DISCARD
        state.discard_counts[state.current_player_index] = 6
        game.playable_actions = actions.generate_playable_actions(state)
        url = _save(app, game)
        live = client.get(url + "/analysis?state_index=0").get_json()
        if bot:
            assert (
                live["private_turn"]
                and not live.get("discard_plan")
                and not live.get("development_estimates")
            )
            continue
        plan = live["discard_plan"]
        assert plan["required"] == 6 and plan["combinations"] == 77
        assert plan["options"][0]["win_probability"] is None
        assert set(plan["options"][0]["affords"]) == {"settlement", "development", "road"}
        assert set(plan["options"][0]["keep"]) == set(RESOURCES)
        assert client.get(url + "/states/0/analysis").get_json()["discard_plan"] == plan
        assert client.get(url + "/states/latest").get_json()["state_index"] == 0
        move = [actor.name, "DISCARD_RESOURCE", plan["options"][0]["discard"][0]]
        assert client.post(url + "/actions?state_index=0", json=move).status_code == 200
        assert client.get(url + "/analysis?state_index=0").status_code == 409
        new = client.get(url + "/analysis?state_index=1").get_json()["discard_plan"]
        assert new["required"] == 5 and new["state_index"] == 1


def test_development_belief_uses_counts_and_respects_score_limit() -> None:
    game, viewer = _turn([0] * 5)
    rival = next(c for c in game.state.colors if c != viewer)
    key = sf.player_key(game.state, rival)
    fields = game.state.player_state
    fields[key + "_KNIGHT_IN_HAND"] = 2
    fields[key + "_PLAYED_MONOPOLY"] = 2
    fields[sf.player_key(game.state, viewer) + "_KNIGHT_IN_HAND"] = 1
    info = belief(game, viewer)
    i = info.opponents.index(rival)
    assert info.probabilities(i)["MONOPOLY"] == 0
    assert info.probabilities(i)["VICTORY_POINT"] == pytest.approx(1 - 17 * 16 / (22 * 21))
    assert info.probabilities(i)["KNIGHT"] == pytest.approx(1 - 9 * 8 / (22 * 21))
    assert sum(info.draw().values()) == pytest.approx(1)
    fields[key + "_VICTORY_POINTS"] = 9
    limited = belief(game, viewer)
    assert limited.probabilities(i)["VICTORY_POINT"] == 0
    assert limited.draw()["VICTORY_POINT"] == pytest.approx(5 / 20)
    for seed in range(10):
        world = private_world(game, limited, random.Random(seed))
        assert sf.get_actual_victory_points(world.state, rival) == 9
        assert len(world.state.development_listdeck) == 20
        assert sf.player_num_dev_cards(world.state, rival) == 2


def test_unseen_card_identities_and_draw_order_do_not_change_estimates() -> None:
    game, actor = _turn([1, 1, 0, 0, 0])
    opponent = next(c for c in game.state.colors if c != actor)
    sf.player_freqdeck_add(game.state, opponent, [0, 2, 0, 0, 3])
    key = sf.player_key(game.state, opponent)
    answers = []
    for card in ("KNIGHT", "VICTORY_POINT", "ROAD_BUILDING"):
        cp = _copy_without_sharing_rng(game)
        cp.state.player_state[key + "_" + card + "_IN_HAND"] = 1
        cp.state.player_state[key + "_ACTUAL_VICTORY_POINTS"] = int(card == "VICTORY_POINT")
        cp.state.development_listdeck.remove(card)
        cp.state.development_listdeck.reverse()
        world = private_world(cp, belief(cp, actor), random.Random(142))
        assert sf.get_player_freqdeck(world.state, opponent) == [0, 2, 0, 0, 3]
        answers.append((estimates(cp), world.state.player_state, world.state.development_listdeck))
    assert answers[0] == answers[1] == answers[2]
    assert answers[0][0][0]["at_least_one"]["KNIGHT"] == pytest.approx(14 / 25)


@pytest.mark.parametrize("bot_key", ["COACH_MODEL", "COACH_SEARCH"])
def test_precise_steal_is_bot_only(bot_key: str, monkeypatch: pytest.MonkeyPatch) -> None:
    bot_registry.register_coach_bots()
    monkeypatch.setattr(bot_registry, "model_for_game", lambda *_: (WantsOre(), False))
    game, actor = _turn([0] * 5, bot=True)
    a, b, _ = (c for c in game.state.colors if c != actor)
    state = game.state
    state.current_prompt = enums.ActionPrompt.MOVE_ROBBER
    state.is_moving_knight = True
    spots = [c for c in state.board.map.land_tiles if c != state.board.robber_coordinate]
    menu = [
        Action(actor, ActionType.MOVE_ROBBER, (spots[0], a)),
        Action(actor, ActionType.MOVE_ROBBER, (spots[1], b)),
    ]
    game.playable_actions = menu
    params = {"simulations": 2} if bot_key == "COACH_SEARCH" else {}
    player = registry.build({"key": bot_key, "params": params}, actor)
    assert player.params.know_resources
    original = game.random.getstate()
    for victim, other in [(a, b), (b, a)]:
        for c in (victim, other):
            k = sf.player_key(state, c)
            state.player_state[k + "_WOOD_IN_HAND"] = int(c != victim)
            state.player_state[k + "_ORE_IN_HAND"] = int(c == victim)
        known = _card_values(game, menu, WantsOre(), belief(game, actor))
        assert [known[action_label(m)] for m in menu] == [
            int(m.value[1] == victim) / 19 for m in menu
        ]
        public = rank_resolved(game, WantsOre(), explain=False)
        assert all(r.win_probability == pytest.approx(0.5 / 19) for r in public.ranked)
        assert player.decide(game, menu).value[1] == victim
    assert game.random.getstate() == original and not state.action_records


def test_offers_require_one_partner_with_the_complete_payment() -> None:
    g, actor = _turn([3, 0, 0, 0, 0])
    a, b, _ = (c for c in g.state.colors if c != actor)
    offer = Action(actor, ActionType.OFFER_TRADE, (1, 0, 0, 0, 0, 0, 1, 0, 0, 1))
    sf.player_freqdeck_add(g.state, a, [0, 1, 0, 0, 0])
    sf.player_freqdeck_add(g.state, b, [0, 0, 0, 0, 1])
    assert not feasible_offer(g, offer)
    sf.player_freqdeck_add(g.state, a, [0, 0, 0, 0, 1])
    assert feasible_offer(g, offer)


def test_registered_defaults_are_saved_but_old_game_specs_keep_previous_behavior(
    tmp_path: Path,
) -> None:
    app = create_local_app(database_path=tmp_path / "db.sqlite", testing=True)
    client = app.test_client()
    reply = client.post(
        "/api/games",
        json={
            "players": [
                "HUMAN",
                "COACH_MODEL",
                {"key": "COACH_SEARCH", "params": {"know_resources": False}},
                "R",
            ]
        },
    )
    uid = reply.get_json()["game_id"]
    with app.app_context():

        def current() -> dict[str, bool]:
            return {
                p.registry_key: p.params.know_resources
                for p in get_game_state(uid).state.players
                if p.registry_key.startswith("COACH")
            }

        assert current() == {"COACH_MODEL": True, "COACH_SEARCH": False}
        row = storage.db.session.get(storage.StoredGame, uid)
        old = json.loads(row.player_specs)
        for spec in old:
            spec["params"].pop("know_resources", None)
        row.player_specs = json.dumps(old)
        storage.db.session.commit()
        assert current() == {"COACH_MODEL": False, "COACH_SEARCH": False}
