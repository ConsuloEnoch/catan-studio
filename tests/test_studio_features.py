"""Tests for Catan Studio backend extensions: bots, win probabilities, timeline, branch, delete."""

from __future__ import annotations

from functools import partial
from pathlib import Path

import pytest
from catanatron.game import Game

from catan_coach.engine.web import create_local_app


@pytest.mark.engine
def test_actions_require_current_ply_and_never_auto_play_a_human(tmp_path: Path) -> None:
    app = create_local_app(database_path=tmp_path / "game.sqlite", web_root=tmp_path, testing=True)
    client = app.test_client()
    created = client.post("/api/games", json={"players": ["HUMAN", "R", "R"]}).get_json()
    url = "/api/games/" + created["game_id"]
    assert client.post(url + "/actions").status_code == 400
    saw_human = False
    for index in range(6):
        before = client.get(url + "/states/latest").get_json()
        endpoint = f"{url}/actions?state_index={index}"
        action = before["current_playable_actions"][0]
        if before["current_color"] in before["bot_colors"]:
            assert client.post(endpoint, json=action).status_code == 409
            action = None
        else:
            saw_human = True
            assert client.post(endpoint).status_code == 409
            assert client.post(endpoint, json={}).status_code == 409
        assert client.post(endpoint, json=action).status_code == 200
        assert client.post(endpoint, json=action).status_code == 409
        assert client.get(url + "/states/latest").get_json()["state_index"] == index + 1
    assert saw_human


@pytest.mark.engine
@pytest.mark.parametrize("template", ["MINI", "BASE", "TOURNAMENT"])
@pytest.mark.parametrize("count", [3, 4])
def test_map_model_compatibility_through_opening(tmp_path: Path, template: str, count: int) -> None:
    app = create_local_app(database_path=tmp_path / "game.sqlite", web_root=tmp_path, testing=True)
    client = app.test_client()
    players = ["HUMAN", "COACH_MODEL", {"key": "COACH_SEARCH", "params": {"simulations": 1}}, "F"]
    created = client.post("/api/games", json={"players": players[:count], "map_template": template})
    url = "/api/games/" + created.get_json()["game_id"]
    opening = client.get(url + "/win-probabilities").get_json()
    assert opening["fallback"] == (count == 3 or template == "MINI")
    assert opening["opening_nodes"]
    state = client.get(url + "/states/latest").get_json()
    for ply in range(count * 4 + 1):
        bot = state["current_color"] in state["bot_colors"]
        action = None if bot else state["current_playable_actions"][0]
        advanced = client.post(f"{url}/actions?state_index={ply}", json=action)
        assert advanced.status_code == 200
        state = advanced.get_json()
    assert not state["is_initial_build_phase"]
    assert client.get(url + "/analysis").status_code == 200
    assert client.get(url + "/review").get_json()["complete"]
    live = client.get(url + "/win-probabilities").get_json()
    history = client.get(url + "/timeline").get_json()
    assert history["points"][-1]["win_probs"] == pytest.approx(live["win_probabilities"])


@pytest.mark.engine
def test_coach_bots_registered_and_playable(tmp_path: Path) -> None:
    app = create_local_app(
        database_path=tmp_path / "games.sqlite",
        web_root=tmp_path,
        testing=True,
    )
    client = app.test_client()
    players = client.get("/api/players").get_json()
    keys = {entry["key"] for entry in players}
    assert "COACH_MODEL" in keys
    assert "COACH_SEARCH" in keys

    created = client.post(
        "/api/games",
        json={
            "players": [
                {"key": "HUMAN", "params": {}},
                {"key": "COACH_MODEL", "params": {}},
                {"key": "COACH_SEARCH", "params": {"simulations": 2}},
                {"key": "F", "params": {}},
            ],
            "map_template": "BASE",
            "vps_to_win": 10,
        },
    )
    assert created.status_code == 200
    game_id = created.get_json()["game_id"]

    # Step through initial placement / several turns so both coach bots execute real decisions.
    for _ in range(12):
        state = client.get(f"/api/games/{game_id}/states/latest").get_json()
        if state["winning_color"] is not None:
            break
        action = (
            state["current_playable_actions"][0]
            if state["current_color"] not in state["bot_colors"]
            else None
        )
        res = client.post(
            f"/api/games/{game_id}/actions?state_index={state['state_index']}", json=action
        )
        assert res.status_code == 200, res.get_data(as_text=True)

    detailed = client.get("/api/games?details=1").get_json()
    assert len(detailed) == 1
    assert detailed[0]["game_id"] == game_id
    assert "vps" in detailed[0]
    assert "turn_count" in detailed[0]
    assert detailed[0]["human_color"] in detailed[0]["colors"]


@pytest.mark.engine
def test_win_probabilities_normalized_and_include_opening_nodes(tmp_path: Path) -> None:
    app = create_local_app(
        database_path=tmp_path / "games.sqlite",
        web_root=tmp_path,
        testing=True,
    )
    client = app.test_client()
    game_id = client.post(
        "/api/games",
        json={
            "players": ["HUMAN", "F", "W", "R"],
            "map_template": "BASE",
        },
    ).get_json()["game_id"]

    res = client.get(f"/api/games/{game_id}/win-probabilities")
    assert res.status_code == 200
    payload = res.get_json()
    probs = list(payload["win_probabilities"].values())
    assert len(probs) == 4
    assert all(0.0 <= p <= 1.0 for p in probs)
    assert sum(probs) == pytest.approx(1.0, abs=1e-6)
    assert payload["fallback"] is False
    assert payload["is_opening_settlement"] is True
    assert len(payload["opening_nodes"]) > 0
    first_node = payload["opening_nodes"][0]
    assert first_node["rank"] == 1
    assert {"node_id", "action", "win_probability", "loss", "pips", "resources", "port"} <= (
        first_node.keys()
    )


@pytest.mark.engine
def test_three_player_game_falls_back_gracefully_with_4p_model(tmp_path: Path) -> None:
    app = create_local_app(
        database_path=tmp_path / "games.sqlite",
        web_root=tmp_path,
        testing=True,
    )
    client = app.test_client()
    game_id = client.post(
        "/api/games",
        json={"players": ["HUMAN", "COACH_MODEL", "R"]},
    ).get_json()["game_id"]

    res = client.get(f"/api/games/{game_id}/win-probabilities")
    assert res.status_code == 200
    payload = res.get_json()
    assert payload["fallback"] is True
    assert "4 players" in payload["notice"]
    assert sum(payload["win_probabilities"].values()) == pytest.approx(1.0, abs=1e-6)


@pytest.mark.engine
def test_timeline_luck_breakdown_branch_and_delete(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("catanatron.web.api.Game", partial(Game, seed=9))
    app = create_local_app(
        database_path=tmp_path / "games.sqlite",
        web_root=tmp_path,
        testing=True,
    )
    client = app.test_client()
    game_id = client.post(
        "/api/games",
        json={"players": ["HUMAN", "R", "R", "R"], "map_template": "TOURNAMENT", "vps_to_win": 3},
    ).get_json()["game_id"]

    for _ in range(120):
        state = client.get(f"/api/games/{game_id}/states/latest").get_json()
        if state["winning_color"] is not None:
            break
        action = (
            state["current_playable_actions"][0]
            if state["current_color"] not in state["bot_colors"]
            else None
        )
        client.post(f"/api/games/{game_id}/actions?state_index={state['state_index']}", json=action)

    head = client.get(f"/api/games/{game_id}/states/latest").get_json()["state_index"]
    timeline_res = client.get(f"/api/games/{game_id}/timeline")
    assert timeline_res.status_code == 200
    timeline = timeline_res.get_json()
    assert len(timeline["points"]) == head + 1
    assert sum(timeline["dice_histogram"].values()) == sum(
        1 for point in timeline["points"] if point["action_type"] == "ROLL"
    )
    for point in timeline["points"]:
        assert sum(point["win_probs"].values()) == pytest.approx(1.0, abs=1e-6)
        if point["action_type"] == "ROLL":
            assert sum(point["luck_delta"].values()) == pytest.approx(0.0, abs=1e-6)

    # Cached read stays consistent.
    timeline_cached = client.get(f"/api/games/{game_id}/timeline").get_json()
    assert timeline_cached["points"] == timeline["points"]

    # Cache file exists.
    assert (tmp_path / "timelines" / f"{game_id}.json").is_file()

    # Branch at mid-game ply.
    fork_index = min(6, head)
    branch_res = client.post(
        f"/api/games/{game_id}/branch",
        json={"state_index": fork_index},
    )
    assert branch_res.status_code == 200
    branch_id = branch_res.get_json()["game_id"]
    assert branch_id != game_id
    original_at_fork = client.get(f"/api/games/{game_id}/states/{fork_index}").get_json()
    branched_latest = client.get(f"/api/games/{branch_id}/states/latest").get_json()
    assert branched_latest["state_index"] == fork_index
    assert branched_latest["current_color"] == original_at_fork["current_color"]
    assert branched_latest["action_records"] == original_at_fork["action_records"]
    fork = f"/api/games/{branch_id}"
    choice = None
    if branched_latest["current_color"] not in branched_latest["bot_colors"]:
        choice = branched_latest["current_playable_actions"][0]
    assert client.post(f"{fork}/actions?state_index={fork_index}", json=choice).status_code == 200
    for ply in range(fork_index + 2):
        assert client.get(f"{fork}/states/{ply}").get_json()["game"]["id"] == branch_id
    child_id = client.post(f"{fork}/branch", json={"state_index": 2}).get_json()["game_id"]
    assert client.get(f"/api/games/{child_id}/states/0").get_json()["game"]["id"] == child_id

    # Delete removes DB rows and cache files cleanly.
    del_res = client.delete(f"/api/games/{game_id}")
    assert del_res.status_code == 200
    assert not (tmp_path / "timelines" / f"{game_id}.json").is_file()
    assert client.get(f"/api/games/{game_id}/states/latest").status_code == 404
    # Branched game remains intact.
    assert client.get(f"/api/games/{branch_id}/states/latest").status_code == 200
