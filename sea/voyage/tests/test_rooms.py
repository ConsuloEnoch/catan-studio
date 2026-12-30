"""Authenticated multi-client flows on the real room server."""

from __future__ import annotations

import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest
from flask import Flask

from voyage.bots import choose, next_bot
from voyage.rooms import Tables
from voyage.store import Problem
from voyage.web import create_app


def enter(app: Flask, scene: str = "SC_NSHO", number: int = 4) -> tuple[str, list[dict[str, str]]]:
    client = app.test_client()
    first = client.post(
        "/api/rooms", json={"name": "房主", "scene": scene, "show": True}
    ).get_json()
    path = "/api/rooms/" + first["code"]
    tokens = [first["token"]]
    for i in range(1, number):
        joined = client.post(path + "/join", json={"name": "水手" + str(i)})
        assert joined.status_code == 200, joined.get_json()
        tokens.append(joined.get_json()["token"])
    headers = [{"Authorization": "Bearer " + t} for t in tokens]
    return path, headers


def test_access_revision_seat_and_restart(tmp_path: Path) -> None:
    db = tmp_path / "a.sqlite"
    app = create_app(db, automatic=False)
    path, h = enter(app, number=2)
    c = app.test_client()
    assert c.get(path).status_code == 403
    assert (
        c.post(
            path + "/command", headers=h[1], json={"command": "start", "revision": 1}
        ).status_code
        == 403
    )
    assert (
        c.post(
            path + "/command", headers=h[0], json={"command": "start", "revision": 0}
        ).status_code
        == 409
    )
    started = c.post(
        path + "/command", headers=h[0], json={"command": "start", "revision": 1}
    ).get_json()
    assert [s["kind"] for s in started["seats"]] == ["human", "human", "bot", "bot"]
    assert c.post(path + "/join", json={"name": "水手3"}).status_code == 422
    for auth in h:
        obj = c.get(path, headers=auth).get_json()
        assert all(key not in json.dumps(obj) for key in ("secret", "credential", "token", "uid"))
        for i, p in enumerate(obj["state"]["players"]):
            assert ("hand" in p) == (i == obj["me"])
            assert ("cards" in p) == (i == obj["me"])
            assert ("actual" in p) == (i == obj["me"])
        assert obj["state"]["legal"] or obj["state"]["actor"] != obj["me"]
    c.post(path + "/chat", headers=h[0], json={"text": "出发吧"})
    assert c.get(path, headers=h[1]).get_json()["chat"][0]["text"] == "出发吧"
    assert c.get(path + "?since=2", headers=h[1]).get_json()["unchanged"]
    second = create_app(db, automatic=False)
    again = second.test_client().get(path, headers=h[1]).get_json()
    assert again["board"] == started["board"]
    assert not again["chat"]
    actor = started["state"]["actor"]
    invalid = c.post(
        path + "/command",
        headers=h[1 if actor == 0 else 0],
        json={"command": "act", "revision": 2, "action": {"kind": "town", "at": 0}},
    )
    assert invalid.status_code == 422


def test_race_does_not_overwrite(tmp_path: Path) -> None:
    app = create_app(tmp_path / "race.sqlite", automatic=False)
    path, h = enter(app)
    c = app.test_client()
    state = c.post(
        path + "/command", headers=h[0], json={"command": "start", "revision": 3}
    ).get_json()
    seat = state["state"]["actor"]
    options = c.get(path, headers=h[seat]).get_json()["state"]["legal"]["town"]

    def play(n: int) -> int:
        with app.test_client() as w:
            return w.post(
                path + "/command",
                headers=h[seat],
                json={"command": "act", "revision": 4, "action": {"kind": "town", "at": n}},
            ).status_code

    with ThreadPoolExecutor(max_workers=2) as pool:
        assert sorted(pool.map(play, options[:2])) == [200, 409]
    assert c.get(path, headers=h[0]).get_json()["state"]["seq"] == 1


@pytest.mark.parametrize("scene", ["SC_NSHO", "SC_4ISL"])
def test_four_clients_through_replay_and_rematch(tmp_path: Path, scene: str) -> None:
    db = tmp_path / "match.sqlite"
    app = create_app(db, automatic=False)
    c = app.test_client()
    path, h = enter(app, scene)
    doc = c.post(
        path + "/command", headers=h[0], json={"command": "start", "revision": 3}
    ).get_json()
    match = doc["match"]
    selected = None
    for step in range(1800):
        if step == 37:
            app = create_app(db, automatic=False)
            c = app.test_client()
        tables: Tables = app.extensions["tables"]
        room = tables.store.read(doc["code"])
        game = room["game"]
        if game["winner"] is not None:
            break
        seat = next_bot(game, [True] * 4)
        assert seat is not None
        board = tables.store.chart(match)
        action = choose(board, game, seat)
        response = c.post(
            path + "/command?known=" + match,
            headers=h[seat],
            json={"command": "act", "revision": doc["revision"], "action": action},
        )
        assert response.status_code == 200, (action, response.get_json())
        doc = response.get_json()
        if doc["state"]["odds"] is not None and game["turn"] > 5 and selected is None:
            selected = doc["state"]["seq"], doc["state"]["odds"]
            assert sum(selected[1]) == pytest.approx(1)
            for auth in h:
                state = c.get(path, headers=auth).get_json()["state"]
                assert state["odds"] == selected[1]
    assert doc["state"]["winner"] is not None and selected
    replay = path + "/matches/" + match
    for i, auth in enumerate(h):
        review = c.get(replay, headers=auth).get_json()
        assert review["me"] == i and review["timeline"][-1]["odds"][doc["state"]["winner"]] == 1
        step = c.get(replay + "?seq=" + str(selected[0]), headers=auth).get_json()
        assert step["state"]["legal"] == {}
        assert step["state"]["odds"] == selected[1]
        assert all(("hand" in p) == (i == j) for j, p in enumerate(step["state"]["players"]))
        assert "private" not in json.dumps(review)
    assert c.post(replay + "/fork", headers=h[0], json={"seq": 4}).status_code == 422
    lobby = c.post(
        path + "/command", headers=h[0], json={"command": "rematch", "revision": doc["revision"]}
    ).get_json()
    assert lobby["state"] is None and lobby["history"][0]["match"] == match
    left = c.post(
        path + "/command", headers=h[1], json={"command": "leave", "revision": lobby["revision"]}
    )
    assert left.get_json()["left"]
    new = c.post(path + "/join", json={"name": "新玩家"}).get_json()
    assert c.get(replay, headers={"Authorization": "Bearer " + new["token"]}).status_code == 404


def test_public_restrictions(tmp_path: Path) -> None:
    app = create_app(
        tmp_path / "r.sqlite",
        network="public",
        public_url="https://game.example",
        owner_key="private",
        automatic=False,
    )
    c = app.test_client()
    assert not c.get("/api/info").get_json()["can_create"]
    assert c.post("/api/rooms", json={"name": "访客"}).status_code == 403
    owner = {"X-Table-Owner": "private"}
    assert (
        c.post(
            "/api/rooms", headers={**owner, "Origin": "https://bad.example"}, json={"name": "a"}
        ).status_code
        == 403
    )
    host = c.post(
        "/api/rooms", headers={**owner, "Origin": "https://game.example"}, json={"name": "房主"}
    )
    assert host.status_code == 200
    url = "/api/rooms/" + host.get_json()["code"]
    assert (
        c.post(
            url + "/join", headers={"Origin": "https://game.example"}, json={"name": "好友"}
        ).status_code
        == 200
    )
    for p in ("/model/sea.txt", "/api/games", "/saves/remote.sqlite3", "/assets/../engine.py"):
        assert c.get(p).status_code == 404
    assert "private" not in json.dumps(host.get_json())


def test_cover_then_reclaim(tmp_path: Path) -> None:
    app = create_app(tmp_path / "rejoin.db", automatic=False)
    path, h = enter(app, number=2)
    client = app.test_client()
    s = client.post(
        path + "/command", headers=h[0], json={"command": "start", "revision": 1}
    ).get_json()
    cover = {"command": "cover", "revision": 2, "seat": 1}
    assert client.post(path + "/command", headers=h[0], json=cover).status_code == 422
    tables = app.extensions["tables"]
    room = tables.store.read(s["code"])
    tables.presence[(s["code"], room["seats"][1]["uid"])] = 0
    off = client.post(path + "/command", headers=h[0], json=cover).get_json()
    assert off["seats"][1]["auto"]
    on = client.post(
        path + "/command", headers=h[1], json={"command": "auto", "enabled": False, "revision": 3}
    )
    assert not on.get_json()["seats"][1]["auto"]
    with pytest.raises(Problem):
        tables.enter(s["code"], "bad")
