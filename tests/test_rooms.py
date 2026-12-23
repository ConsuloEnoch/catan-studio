from __future__ import annotations

import gzip
import json
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from functools import partial
from pathlib import Path
from typing import Any
from unittest.mock import Mock

import pytest
from catanatron.game import Game
from catanatron.models.enums import ActionPrompt
from catanatron.state_functions import player_freqdeck_add, player_key
from flask import Flask

from catan_coach.engine import web
from catan_coach.engine.public_rooms import create_public_app, public_origin
from catan_coach.engine.rooms import _load
from catan_coach.engine.web import create_local_app

pytestmark = pytest.mark.engine


@pytest.fixture
def app(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Flask:
    monkeypatch.setattr("catan_coach.engine.rooms.Game", partial(Game, seed=8))
    return create_local_app(database_path=tmp_path / "games.sqlite", testing=True)


def auth(reply: dict[str, Any]) -> dict[str, str]:
    return {"Authorization": f"Bearer {reply['token']}"}


def table(app: Flask, players: int = 3, capacity: int = 3) -> tuple[str, dict[str, dict[str, str]]]:
    host = (
        app.test_client()
        .post("/api/rooms", json={"name": "一号", "capacity": capacity, "vps": 3})
        .get_json()
    )
    path = "/api/rooms/" + host["code"]
    seats = {"RED": auth(host)}
    for i in range(1, players):
        reply = app.test_client().post(path + "/join", json={"name": f"Player {i}"}).get_json()
        seats[reply["viewer"]] = auth(reply)
    return path, seats


def test_lan_can_only_reach_room_apis(app: Flask) -> None:
    client = app.test_client()
    client.environ_base["REMOTE_ADDR"] = "192.168.0.5"
    assert client.get("/").location == "/rooms"
    assert client.get("/api/rooms/info").get_json()["local"] is False
    assert client.post("/api/rooms", json={"name": "Lan"}).status_code == 200
    for path in ("/api/games", "/api/coach", "/api/games/abc/analysis", "/api/stress-test"):
        assert client.get(path, headers={"X-Forwarded-For": "127.0.0.1"}).status_code == 403
    assert client.post("/api/games", json={}).status_code == 403
    assert client.delete("/api/games/abc").status_code == 403
    assert (
        app.test_client().get("/api/games", headers={"Origin": "http://outside"}).status_code == 403
    )


def test_network_launcher_advertises_only_shareable_addresses(
    app: Flask, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(web, "_build_browser_assets", lambda: None)
    monkeypatch.setattr(web, "create_local_app", lambda **kwargs: app)
    monkeypatch.setattr(
        "catan_coach.engine.rooms.socket.getaddrinfo",
        lambda *args: [
            (None, None, None, None, (ip, 0))
            for ip in ["127.0.0.1", "169.254.1.1", "192.168.5.10", "100.70.8.9"]
        ],
    )
    timer, run = Mock(), Mock()
    monkeypatch.setattr("catan_coach.engine.web.threading.Timer", timer)
    monkeypatch.setattr(app, "run", run)
    web.run_local_server(host="0.0.0.0", port=5123)
    run.assert_called_once_with(host="0.0.0.0", port=5123, debug=False, use_reloader=False)
    assert timer.call_args.kwargs["args"] == ("http://127.0.0.1:5123/rooms",)
    client = app.test_client()
    info = client.get("/api/rooms/info").get_json()
    assert info == {"local": True, "shared": True, "addresses": ["192.168.5.10", "100.70.8.9"]}
    client.environ_base["REMOTE_ADDR"] = "192.168.5.12"
    assert client.get("/api/rooms/info").get_json()["addresses"] == []


def test_lobby_ownership_departure_and_start(app: Flask) -> None:
    client = app.test_client()
    for body in ({"name": " "}, {"name": "x", "capacity": 2}, {"name": "x", "vps": True}):
        assert client.post("/api/rooms", json=body).status_code == 400
    path, seats = table(app, 1)
    host = seats["RED"]
    assert client.get(path).status_code == 403
    assert client.post(path + "/start", headers=host, json={"revision": 1}).status_code == 409
    assert client.post(path + "/join", json={"name": " 一号 "}).status_code == 409
    guest = auth(client.post(path + "/join", json={"name": "B"}).get_json())
    assert client.post(path + "/start", headers=guest, json={"revision": 2}).status_code == 403
    assert client.post(path + "/start", headers=host, json={"revision": 1}).status_code == 409
    assert (
        client.post(
            path + "/leave", headers=guest, json={"revision": 2, "color": "RED"}
        ).status_code
        == 403
    )
    lobby = client.get(path, headers=host).get_json()
    assert lobby["players"] == {"RED": "一号", "BLUE": "B"}
    assert "token" not in lobby and "digest" not in str(lobby)
    assert (
        client.post(
            path + "/leave", headers=host, json={"revision": 2, "color": "BLUE"}
        ).status_code
        == 200
    )
    assert client.get(path, headers=guest).status_code == 403
    new_guest = auth(client.post(path + "/join", json={"name": "B"}).get_json())
    assert client.get(path, headers=guest).status_code == 403
    assert client.post(path + "/leave", headers=new_guest, json={"revision": 4}).status_code == 200
    assert client.post(path + "/leave", headers=host, json={"revision": 5}).status_code == 200
    assert client.get(path, headers=host).status_code == 404


def test_only_one_client_can_claim_last_seat(app: Flask) -> None:
    path, seats = table(app, 2)

    def join(name: str) -> int:
        return app.test_client().post(path + "/join", json={"name": name}).status_code

    with ThreadPoolExecutor(max_workers=2) as pool:
        assert sorted(pool.map(join, ["A", "B"])) == [200, 409]
    assert len(app.test_client().get(path, headers=seats["RED"]).get_json()["players"]) == 3


def test_private_views_conflicts_and_restart(app: Flask, tmp_path: Path) -> None:
    path, seats = table(app, 4, 4)
    client = app.test_client()
    room = client.post(path + "/start", headers=seats["RED"], json={"revision": 4}).get_json()
    assert client.post(path + "/join", json={"name": "extra"}).status_code == 409
    assert (
        client.post(path + "/leave", headers=seats["BLUE"], json={"revision": 5}).status_code == 409
    )
    assert client.get("/api/games").get_json() == []
    state = room["state"]
    assert client.get(f"/api/games/{state['game']['id']}/states/latest").status_code == 404
    active = state["current_color"]
    other = next(c for c in seats if c != active)
    for color, headers in seats.items():
        view = client.get(path + "?as=" + active, headers=headers).get_json()["state"]
        assert view["viewer_color"] == color
        assert "seed" not in view["game"] and "random_state" not in view
        assert list(view["development_listdeck"]) == ["UNKNOWN"]
        assert bool(view["current_playable_actions"]) == (color == active)
        for index, seat in enumerate(view["colors"]):
            for key in ("WOOD_IN_HAND", "KNIGHT_IN_HAND", "ACTUAL_VICTORY_POINTS"):
                assert (f"P{index}_{key}" in view["player_state"]) == (seat == color)
    heartbeat = client.get(path + "?since=5", headers=seats[other]).get_json()
    assert "state" not in heartbeat and set(heartbeat["online"]) == set(seats)
    state = client.get(path, headers=seats[active]).get_json()["state"]
    payload = {"state_index": 0, "action": state["current_playable_actions"][0]}
    endpoint = path + "/actions"
    assert client.post(endpoint, headers=seats[other], json=payload).status_code == 403
    assert client.post(endpoint, headers=seats[active], json={"state_index": 0}).status_code == 409
    illegal = {"state_index": 0, "action": [active, "ROLL", None]}
    assert client.post(endpoint, headers=seats[active], json=illegal).status_code == 400

    def advance() -> int:
        return app.test_client().post(endpoint, headers=seats[active], json=payload).status_code

    with ThreadPoolExecutor(max_workers=2) as pool:
        first, second = pool.submit(advance), pool.submit(advance)
        assert sorted([first.result(), second.result()]) == [200, 409]
    assert client.post(endpoint, headers=seats[active], json=payload).status_code == 409
    restarted = create_local_app(database_path=tmp_path / "games.sqlite", testing=True)
    latest = restarted.test_client().get(path + "?since=5", headers=seats[other]).get_json()
    assert latest["viewer"] == other and latest["state"]["state_index"] == 1
    assert latest["state"]["action_records"][0][0] == payload["action"]


def test_two_humans_and_bots_play_to_completion(app: Flask) -> None:
    path, seats = table(app, 2, 4)
    client = app.test_client()
    room = client.post(path + "/start", headers=seats["RED"], json={"revision": 2}).get_json()
    assert len(room["state"]["bot_colors"]) == 2
    checked_frames = False
    for _ in range(400):
        state = room["state"]
        if room["frames"] and not checked_frames:
            for viewer, credentials in seats.items():
                response = client.get(path, headers=credentials).get_json()
                frames = response["frames"]
                assert frames[-1]["state_index"] == state["state_index"] - 1
                for frame in frames:
                    assert frame["current_color"] in state["bot_colors"]
                    assert "action_records" not in frame and "current_playable_actions" not in frame
                    assert frame["player_state"].keys() == response["state"]["player_state"].keys()
                    for i, color in enumerate(state["colors"]):
                        assert (f"P{i}_WOOD_IN_HAND" in frame["player_state"]) == (color == viewer)
                        assert (f"P{i}_ACTUAL_VICTORY_POINTS" in frame["player_state"]) == (
                            color == viewer
                        )
            checked_frames = True
        if state["winning_color"]:
            break
        headers = seats[state["current_color"]]
        view = client.get(path, headers=headers).get_json()["state"]
        actions = view["current_playable_actions"]
        action = next(
            (a for a in actions if a[1] in ("BUILD_CITY", "BUILD_SETTLEMENT")), actions[0]
        )
        response = client.post(
            path + "/actions",
            headers=headers,
            json={"state_index": view["state_index"], "action": action},
        )
        assert response.status_code == 200, response.text
        room = response.get_json()
        assert [f["state_index"] for f in room["frames"]] == list(
            range(view["state_index"] + 1, room["state"]["state_index"])
        )
    assert checked_frames
    assert state["winning_color"]
    for headers in seats.values():
        final = client.get(path, headers=headers).get_json()["state"]
        assert final["winning_color"] == state["winning_color"]
        assert final["final_scores"][state["winning_color"]] >= 3
        assert not final["current_playable_actions"]
        assert (
            client.post(
                path + "/actions",
                headers=headers,
                json={"state_index": final["state_index"], "action": action},
            ).status_code
            == 409
        )


def test_private_draw_and_out_of_turn_discards(app: Flask, monkeypatch: pytest.MonkeyPatch) -> None:
    path, seats = table(app)
    client = app.test_client()
    with app.app_context():
        room = _load(path.split("/")[-1])
        game = room.game()
        state = game.state
        actor, discarder, _ = state.colors
        state.is_initial_build_phase = False
        state.current_prompt = ActionPrompt.PLAY_TURN
        state.player_state[f"{player_key(state, actor)}_HAS_ROLLED"] = True
        player_freqdeck_add(state, actor, [0, 0, 1, 1, 1])
        player_freqdeck_add(state, discarder, [8, 0, 0, 0, 0])
        room.save(game)

    def play(who: str, index: int, kind: str, value: str | None = None) -> dict[str, Any]:
        response = client.post(
            path + "/actions",
            headers=seats[who],
            json={"state_index": index, "action": [who, kind, value]},
        )
        assert response.status_code == 200
        return dict(response.get_json()["state"])

    bought = play(actor.value, 0, "BUY_DEVELOPMENT_CARD")
    assert bought["action_records"][0][1]
    assert "final_scores" not in bought
    hidden = client.get(path, headers=seats[discarder.value]).get_json()["state"]
    assert hidden["action_records"][0] == [[actor.value, "BUY_DEVELOPMENT_CARD", None], None]
    # Put the roller back before their roll and force a seven. The player with eight
    # cards must now act despite not being the owner of this turn.
    with app.app_context():
        room = _load(path.split("/")[-1])
        game = room.game()
        game.state.player_state[f"{player_key(game.state, actor)}_HAS_ROLLED"] = False
        room.save(game)
    monkeypatch.setattr("catanatron.apply_action.roll_dice", lambda rng: (3, 4))
    rolled = play(actor.value, 1, "ROLL")
    assert rolled["current_color"] == discarder.value
    assert rolled["current_playable_actions"] == []
    for index in range(2, 6):
        mine = play(discarder.value, index, "DISCARD_RESOURCE", "WOOD")
        assert mine["action_records"][-1][0][2] == "WOOD"
        observed = client.get(path, headers=seats[actor.value]).get_json()["state"]
        assert observed["action_records"][-1] == [[discarder.value, "DISCARD_RESOURCE", None], None]
        assert not observed["resource_freqdeck"]
    assert observed["current_color"] == actor.value
    assert observed["current_prompt"] == "MOVE_ROBBER"
    assert observed["current_playable_actions"]


def test_reactions_are_transient_authenticated_and_do_not_advance_play(
    app: Flask, monkeypatch: pytest.MonkeyPatch
) -> None:
    path, seats = table(app)
    other, other_seats = table(app)
    client = app.test_client()
    endpoint = path + "/reactions"
    assert client.post(endpoint, headers=seats["BLUE"], json={"kind": "nice"}).status_code == 409
    started = client.post(path + "/start", headers=seats["RED"], json={"revision": 3}).get_json()
    payload = {"kind": "WOOD", "color": "ORANGE"}
    assert client.post(endpoint, json=payload).status_code == 403
    assert client.post(endpoint, headers=other_seats["BLUE"], json=payload).status_code == 403
    invalid_values: tuple[object, ...] = ("unknown", [], 42, None)
    for invalid in invalid_values:
        assert (
            client.post(endpoint, headers=seats["BLUE"], json={"kind": invalid}).status_code == 400
        )
    updates = app.extensions["room_updates"]
    waiting = threading.Event()
    original = updates.wait

    def wait(observed: int) -> bool:
        waiting.set()
        return bool(original(observed))

    monkeypatch.setattr(updates, "wait", wait)
    with ThreadPoolExecutor(max_workers=1) as pool:
        request = pool.submit(
            app.test_client().get,
            path + "?since=4",
            headers={**seats["RED"], "Prefer": "wait=4", "X-Room-Reactions": "none"},
        )
        assert waiting.wait(2)
        sent = client.post(endpoint, headers=seats["BLUE"], json=payload).get_json()
        heartbeat = request.result(timeout=2).get_json()
    assert "state" not in heartbeat and heartbeat["revision"] == 4
    (reaction,) = heartbeat["reactions"]
    assert (
        reaction["id"] == sent["id"] and reaction["color"] == "BLUE" and reaction["kind"] == "WOOD"
    )
    assert 0 < reaction["ms"] <= 4500
    assert client.post(endpoint, headers=seats["BLUE"], json=payload).status_code == 429
    assert not client.get(other, headers=other_seats["BLUE"]).get_json()["reactions"]
    # Arrived in the gap between polls; no need to wait another four seconds.
    between = client.get(
        path + "?since=4",
        headers={**seats["ORANGE"], "Prefer": "wait=4", "X-Room-Reactions": "none"},
    ).get_json()
    assert not between["waited"] and between["reactions"][0]["id"] == sent["id"]
    assert client.get(path, headers=seats["RED"]).get_json()["state"] == started["state"]
    key = (path.split("/")[-1], "BLUE")
    when, identifier, kind = updates.reactions[key]
    updates.reactions[key] = (when - 6, identifier, kind)
    assert not client.get(path, headers=seats["RED"]).get_json()["reactions"]


def test_chat_is_room_only_follows_lobby_to_game_and_preserves_author(app: Flask) -> None:
    path, seats = table(app)
    other, elsewhere = table(app)
    client = app.test_client()
    url = path + "/chat"
    text = "来换木材吗?\n🧑‍🌾 <b>1:1</b>"
    for invalid in (None, 0, "   ", "a" * 241, "x\u0000y", "\u202eevil"):
        assert client.post(url, headers=seats["BLUE"], json={"text": invalid}).status_code == 400
    assert client.post(url, json={"text": text}).status_code == 403
    assert client.post(url, headers=elsewhere["BLUE"], json={"text": text}).status_code == 403
    line = client.post(
        url,
        headers=seats["BLUE"],
        json={"text": "  " + text + "  ", "color": "RED", "name": "一号"},
    ).get_json()
    assert line == {"id": line["id"], "color": "BLUE", "name": "Player 1", "text": text}
    read = {**seats["RED"], "X-Room-Chat": "0"}
    assert client.get(path, headers=read).get_json()["chat"] == [line]
    assert (
        client.get(other, headers={**elsewhere["RED"], "X-Room-Chat": "0"}).get_json()["chat"] == []
    )
    assert client.get(path, headers={**elsewhere["RED"], "X-Room-Chat": "0"}).status_code == 403
    start = client.post(path + "/start", headers=seats["RED"], json={"revision": 3}).get_json()
    assert start["revision"] == 4
    response = client.get(path + "?since=4", headers={**read, "Prefer": "wait=4"}).get_json()
    assert response["chat"] == [line] and "state" not in response and not response["waited"]
    second = client.post(url, headers=seats["ORANGE"], json={"text": "好"}).get_json()
    assert second["id"] > line["id"]
    fresh = client.get(path, headers={**read, "X-Room-Chat": str(line["id"])}).get_json()
    assert fresh["chat"] == [second]
    assert fresh["state"] == start["state"] and fresh["revision"] == start["revision"]
    assert (
        client.get(path, headers={**read, "X-Room-Chat": str(second["id"])}).get_json()["chat"]
        == []
    )
    with app.app_context():
        assert "Player 1" not in (_load(path.split("/")[-1]).document or "")


def test_chat_wakes_waiters_and_limits_bursts_per_sender(
    app: Flask, monkeypatch: pytest.MonkeyPatch
) -> None:
    path, seats = table(app)
    client = app.test_client()
    updates = app.extensions["room_updates"]
    waiting = threading.Event()
    original = updates.wait

    def wait(observed: int) -> bool:
        waiting.set()
        return bool(original(observed))

    monkeypatch.setattr(updates, "wait", wait)
    monkeypatch.setattr("catan_coach.engine.rooms.time.time", lambda: 1000.0)
    with ThreadPoolExecutor(max_workers=1) as pool:
        poll = pool.submit(
            app.test_client().get,
            path + "?since=3",
            headers={**seats["RED"], "X-Room-Chat": "0", "Prefer": "wait=4"},
        )
        assert waiting.wait(2)
        message = client.post(
            path + "/chat", headers=seats["BLUE"], json={"text": "先聊聊"}
        ).get_json()
        result = poll.result(timeout=2).get_json()
    assert result["chat"] == [message] and result["revision"] == 3
    for i in range(4):
        assert (
            client.post(path + "/chat", headers=seats["BLUE"], json={"text": str(i)}).status_code
            == 200
        )
    assert client.post(path + "/chat", headers=seats["BLUE"], json={"text": "6"}).status_code == 429
    assert client.post(path + "/chat", headers=seats["RED"], json={"text": "ok"}).status_code == 200
    lines = client.get(path, headers={**seats["RED"], "X-Room-Chat": "0"}).get_json()["chat"]
    assert len({m["id"] for m in lines}) == 6
    assert (
        client.post(path + "/leave", headers=seats["RED"], json={"revision": 3}).status_code == 200
    )
    assert not updates.chat_since(path.split("/")[-1], 0)


def test_long_poll_wakes_for_join_and_does_not_hold_database(
    app: Flask, monkeypatch: pytest.MonkeyPatch
) -> None:
    path, seats = table(app, 1)
    updates = app.extensions["room_updates"]
    waiting = threading.Event()
    original = updates.wait

    def wait(observed: int) -> bool:
        waiting.set()
        return bool(original(observed))

    monkeypatch.setattr(updates, "wait", wait)
    with ThreadPoolExecutor(max_workers=1) as pool:
        request = pool.submit(
            app.test_client().get, path + "?since=1", headers={**seats["RED"], "Prefer": "wait=4"}
        )
        assert waiting.wait(2)
        assert app.test_client().post(path + "/join", json={"name": "guest"}).status_code == 200
        result = request.result(timeout=2).get_json()
    assert result["revision"] == 2 and result["players"]["BLUE"] == "guest"
    client = app.test_client()
    view = client.post(
        path + "/start", json={"revision": 2}, headers={**seats["RED"], "Accept-Encoding": "gzip"}
    )
    assert view.headers["Content-Encoding"] == "gzip"
    assert view.cache_control.no_store
    state = json.loads(gzip.decompress(view.data))["state"]
    assert "board" not in state and "map" not in state
    assert state["edges"] and state["nodes"] and state["tiles"]


@pytest.mark.parametrize("capacity", [3, 4])
def test_room_review_is_terminal_shared_cached_and_has_no_advice(
    app: Flask, capacity: int, tmp_path: Path
) -> None:
    path, seats = table(app, 2, capacity)
    client = app.test_client()
    endpoint = path + "/review"
    assert client.post(endpoint).status_code == 403
    assert client.post(endpoint, headers=seats["BLUE"]).status_code == 409
    client.post(path + "/start", headers=seats["RED"], json={"revision": 2})
    assert client.post(endpoint, headers=seats["RED"]).status_code == 409
    switch = path + "/win-rates"
    assert (
        client.post(switch, headers=seats["RED"], json={"enabled": True, "version": 0}).status_code
        == 200
    )
    odds = path + "/win-probabilities"
    start_state = client.get(path, headers=seats["BLUE"]).get_json()["state"]
    ply = start_state["state_index"]
    live = client.get(f"{odds}?state_index={ply}", headers=seats["BLUE"]).get_json()
    with app.app_context():
        room = _load(path.split("/")[-1])
        game = room.game()
        while game.winning_color() is None and len(game.state.action_records) < 800:
            game.play_tick()
        assert game.winning_color() is not None
        room.save(game)
        end = len(game.state.action_records)
    assert client.get(f"{odds}?state_index={end}", headers=seats["BLUE"]).status_code == 409
    assert (
        client.post(switch, headers=seats["RED"], json={"enabled": False, "version": 1}).status_code
        == 409
    )
    assert client.post(endpoint, headers={"Authorization": "Bearer invalid"}).status_code == 403
    start = time.monotonic()
    while True:
        report = client.post(endpoint, headers=seats["BLUE"]).get_json()
        assert "error" not in report
        if report["complete"]:
            break
        assert time.monotonic() - start < 45
        time.sleep(0.05)
    timeline = report["timeline"]
    assert timeline["points"][ply]["win_probs"] == pytest.approx(live["win_probabilities"])
    assert timeline["human_color"] is None
    assert timeline["fallback"] == (capacity == 3)
    head = client.get(path, headers=seats["RED"]).get_json()["state"]
    assert report["through_index"] == head["state_index"]
    frames = report["frames"]
    assert len(frames) == len(timeline["points"]) == head["state_index"] + 1
    assert all(stats == [0, 0, 0] for stats in frames[0]["seats"].values())
    assert frames[-1]["robber"] == head["robber_coordinate"]
    assert {seat: s[0] for seat, s in frames[-1]["seats"].items()} == head["final_scores"]
    assert sum(timeline["dice_histogram"].values()) == sum(
        r[0][1] == "ROLL" for r in head["action_records"]
    )
    assert timeline["points"][-1]["win_probs"][head["winning_color"]] == 1
    for point in timeline["points"]:
        assert sum(point["win_probs"].values()) == pytest.approx(1.0)
        assert "played" not in point and "detail" not in point
    assert set(report["harvest"]) == set(head["colors"])
    assert report["decisions"]
    for row in report["decisions"]:
        assert set(row) == {"ply", "seat", "loss", "grade"}
        assert head["action_records"][row["ply"] - 1][0][0] == row["seat"]
    assert client.post(endpoint, headers=seats["RED"]).get_json() == report
    partial_report = client.post(endpoint + "?progress=1", headers=seats["RED"]).get_json()
    assert partial_report["complete"] and "timeline" not in partial_report
    assert client.get(path, headers=seats["RED"]).get_json()["state"] == head
    restarted = create_local_app(database_path=tmp_path / "games.sqlite", testing=True)
    assert restarted.test_client().post(endpoint, headers=seats["BLUE"]).get_json() == report


def test_public_server_only_exposes_room_routes_and_separates_host_key(tmp_path: Path) -> None:
    assets = tmp_path / "dist"
    assets.mkdir()
    (assets / "index.html").write_text("room lobby")
    site = "https://play.example.org"
    app = create_public_app(
        database_path=tmp_path / "public" / "rooms.sqlite",
        web_root=assets,
        model_path=tmp_path / "model.txt",
        public_url=site + "/",
        local_url="http://127.0.0.1:5003",
        host_key="private-host",
    )
    client = app.test_client()
    guest = {"Origin": site, "Host": "127.0.0.1:5003", "X-Forwarded-For": "127.0.0.1"}
    assert client.get("/rooms", headers=guest).text == "room lobby"
    for route in [
        "/api/games",
        "/api/coach",
        "/api/games/123/analysis",
        "/api/players",
        "/api/stress-test",
    ]:
        assert client.get(route, headers=guest).status_code == 404
    info = client.get("/api/rooms/info", headers=guest).get_json()
    assert info == {"local": False, "shared": True, "addresses": [], "public_url": site}
    assert client.post("/api/rooms", headers=guest, json={"name": "guest"}).status_code == 403
    host = client.post(
        "/api/rooms",
        headers={"X-Room-Host": "private-host", "Origin": "http://127.0.0.1:5003"},
        json={"name": "owner"},
    ).get_json()
    path = "/api/rooms/" + host["code"]
    assert (
        client.post(
            path + "/join",
            headers={"Origin": "https://outside.example.org"},
            json={"name": "wrong"},
        ).status_code
        == 403
    )
    joined = client.post(path + "/join", headers=guest, json={"name": "guest"}).get_json()
    assert joined["viewer"] == "BLUE" and "private-host" not in str(joined)
    assert client.get(path, headers=guest).status_code == 403
    assert client.get(path, headers={**auth(joined), **guest}).get_json()["viewer"] == "BLUE"
    for bad in (
        "http://example.org",
        "https://u:p@example.org",
        "https://a.test/other",
        "https://a.test?token=x",
    ):
        with pytest.raises(RuntimeError):
            public_origin(bad)
