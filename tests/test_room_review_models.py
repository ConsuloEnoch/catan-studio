"""Host-selected search must evaluate the played move without publishing advice."""

from __future__ import annotations

import threading
import time
from collections.abc import Iterator
from functools import partial
from pathlib import Path
from typing import Any

import numpy as np
import pytest
from catanatron.game import Game
from flask import Flask
from flask.testing import FlaskClient

from catan_coach.domain.search import Line, Snapshot
from catan_coach.engine import review_jobs, rooms
from catan_coach.engine.graph_features import graph_encoder
from catan_coach.engine.position import action_label
from catan_coach.engine.public_rooms import create_public_app
from catan_coach.engine.search import refine_position
from catan_coach.engine.trades import listed_actions
from catan_coach.engine.web import create_local_app
from catan_coach.models.gnn import initial_weights
from catan_coach.models.gnn_model import GnnModel

pytestmark = pytest.mark.engine
ROOT = Path(__file__).parents[1]
Headers = dict[str, str]


def _boot(root: Path, public: bool = False) -> Flask:
    if public:
        return create_public_app(
            database_path=root / "test.sqlite",
            web_root=root,
            model_path=ROOT / "model.txt",
            policy_path=root / "policy.npz",
            local_url="http://127.0.0.1:5003",
            public_url="https://cards.example.org",
            host_key="test",
        )
    return create_local_app(
        database_path=root / "test.sqlite",
        model_path=ROOT / "model.txt",
        policy_path=root / "policy.npz",
        testing=True,
    )


def _graph(root: Path) -> None:
    layout = graph_encoder().layout
    GnnModel(
        layout,
        initial_weights(layout, 13),
        np.zeros(layout.global_dim, np.float32),
        np.ones(layout.global_dim, np.float32),
        graph=True,
    ).save(root / "policy.npz")


def _finished(app: Flask, capacity: int = 4, vps: int = 10) -> tuple[str, Headers, Headers]:
    client = app.test_client()
    owner = client.post(
        "/api/rooms",
        headers={"X-Room-Host": "test"},
        json=dict(name="A", capacity=capacity, vps=vps),
    ).get_json()
    host = {"Authorization": "Bearer " + owner["token"]}
    path = "/api/rooms/" + owner["code"]
    joined = client.post(path + "/join", json={"name": "B"}).get_json()
    guest = {"Authorization": "Bearer " + joined["token"]}
    assert (
        client.post(path + "/review/select", headers=host, json={"strategy": "gnn"}).status_code
        == 409
    )
    client.post(path + "/start", headers=host, json={"revision": 2})
    assert (
        client.post(path + "/review/select", headers=host, json={"strategy": "search"}).status_code
        == 409
    )
    with app.app_context():
        room = rooms._load(owner["code"])
        game = room.game()
        for _ in range(1200):
            if game.winning_color() is not None:
                break
            game.play_tick()
        assert game.winning_color()
        room.save(game)
    return path + "/review", host, guest


def _wait(client: FlaskClient, url: str, headers: Headers) -> dict[str, Any]:
    deadline = time.monotonic() + 40
    while time.monotonic() < deadline:
        data = client.post(url, headers=headers).get_json()
        assert "error" not in data, data.get("error")
        if data["complete"]:
            return dict(data)
        time.sleep(0.03)
    pytest.fail("background review did not complete")


def _snapshots(game: Game, **kwargs: Any) -> Iterator[Snapshot]:
    loss = 0.13 if kwargs["policy"] is not None else 0.03
    lines = tuple(Line(action_label(a), 0.4, loss, 1) for a in listed_actions(game))
    yield Snapshot(
        "search",
        game.state.current_color().value,
        lines,
        kwargs["budget"].simulations,
        1,
        0.0,
        1.0,
        0.0,
    )


@pytest.mark.parametrize("public", [True, False])
def test_host_switches_real_search_protocol_and_guests_follow(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, public: bool
) -> None:
    _graph(tmp_path)
    monkeypatch.setattr(rooms, "Game", partial(Game, seed=56))
    app = _boot(tmp_path, public)
    client = app.test_client()
    url, host, guest = _finished(app)
    select = url + "/select"
    assert client.post(select, json={"strategy": "search"}).status_code == 403
    assert client.post(select, json={"strategy": "gnn"}, headers=guest).status_code == 403
    assert client.post(url + "?retry=1", headers=guest).status_code == 403
    for body in (
        {},
        {"strategy": "other"},
        {"strategy": "gnn", "policy": "elsewhere"},
        {"strategy": "search", "simulations": False},
        {"strategy": "search", "simulations": 129},
        {"strategy": "search", "simulations": 0},
        {"strategy": "immediate", "simulations": 1},
    ):
        assert client.post(select, headers=host, json=body).status_code == 400
    assert client.post(select, headers=host, json={"report_id": "0" * 64}).status_code == 404
    calls: list[tuple[bool, int]] = []

    def observe(game: Game, model: Any, **kwargs: Any) -> Iterator[Snapshot]:
        assert kwargs["budget"].mode == "simulations"
        assert kwargs["max_depth"] == 16 and kwargs["policy_width"] == 4
        args = (kwargs["policy"] is not None, kwargs["budget"].simulations)
        first = args not in calls
        calls.append(args)
        if first:
            yield from refine_position(game, model, **kwargs)
        else:
            yield from _snapshots(game, **kwargs)

    monkeypatch.setattr(review_jobs, "refine_position", observe)
    selected = client.post(select, headers=host, json={"strategy": "gnn"}).get_json()
    assert selected["options"]["gnn"] and selected["simulations"] == 24
    graph = _wait(client, url, guest)
    assert set(calls) == {(True, 24)}
    assert {d["seat"] for d in graph["decisions"]} == {"RED", "BLUE", "WHITE", "ORANGE"}
    assert all(set(d) == {"seat", "loss", "grade", "ply"} for d in graph["decisions"])
    assert all(d["grade"] == "blunder" for d in graph["decisions"][1:])
    assert not any("played" in p or "detail" in p for p in graph["timeline"]["points"])
    watch = url + "?watch=1&progress=1&known=" + graph["report_id"]
    assert client.post(watch, headers=guest).get_json() == {"unchanged": True}
    change = client.post(
        select, headers=host, json={"strategy": "search", "simulations": 3}
    ).get_json()
    assert change["report_id"] != graph["report_id"]
    assert client.post(watch, headers=guest).get_json()["timeline"] == graph["timeline"]
    regular = _wait(client, url, guest)
    assert regular["strategy"] == "search" and (False, 3) in calls
    assert all(d["grade"] == "mistake" for d in regular["decisions"][1:])
    assert regular["frames"] == graph["frames"] and regular["harvest"] == graph["harvest"]
    if not public:
        client.post(select, headers=host, json={"strategy": "immediate"})
        fast = _wait(client, url, guest)
        assert [d["ply"] for d in fast["decisions"]] == [d["ply"] for d in graph["decisions"]]
        assert fast["timeline"] == graph["timeline"]
    runs = len(calls)
    again = client.post(select, headers=host, json={"report_id": graph["report_id"]}).get_json()
    assert again["complete"] and again["decisions"] == graph["decisions"]
    assert len(calls) == runs
    assert (
        client.post(select, headers=guest, json={"report_id": regular["report_id"]}).status_code
        == 403
    )
    assert client.post(url, headers=guest).get_json()["report_id"] == graph["report_id"]
    app.extensions["room_reviews"].close()


def test_restart_resumes_only_unfinished_plies_with_pinned_model(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _graph(tmp_path)
    monkeypatch.setattr(rooms, "Game", partial(Game, seed=56))
    app = _boot(tmp_path)
    url, host, guest = _finished(app)
    blocked = threading.Event()
    visited: list[int] = []

    def slow(game: Game, model: Any, **kwargs: Any) -> Iterator[Snapshot]:
        visited.append(len(game.state.action_records))
        if len(visited) == 2:
            blocked.set()
            while not kwargs["stop"]():
                time.sleep(0.005)
            return
        yield from _snapshots(game, **kwargs)

    monkeypatch.setattr(review_jobs, "refine_position", slow)
    first = (
        app.test_client()
        .post(url + "/select", json={"strategy": "gnn", "simulations": 5}, headers=host)
        .get_json()
    )
    assert blocked.wait(25)
    app.extensions["room_reviews"].close()
    (tmp_path / "policy.npz").write_bytes(b"replacement")
    resumed = _boot(tmp_path)
    client = resumed.test_client()
    paused = client.post(url, headers=guest).get_json()
    assert paused["status"] == "paused" and len(paused["decisions"]) == 1
    assert paused["report_id"] == first["report_id"] and not paused["options"]["gnn"]
    assert client.post(url + "/select", headers=host, json={"strategy": "gnn"}).status_code == 409
    assert (
        client.post(
            url + "/select", headers=host, json={"report_id": first["report_id"]}
        ).status_code
        == 200
    )
    final = _wait(client, url, guest)
    assert visited[1] == visited[2] and visited.count(visited[0]) == 1
    assert len(final["decisions"]) == len(set(visited))
    assert final["version"] == first["version"]
    resumed.extensions["room_reviews"].close()


def test_three_seats_reject_deep_modes_but_keep_immediate_report(tmp_path: Path) -> None:
    app = _boot(tmp_path)
    url, host, guest = _finished(app, 3, 3)
    for mode in ("search", "gnn"):
        assert (
            app.test_client()
            .post(url + "/select", headers=host, json={"strategy": mode})
            .status_code
            == 409
        )
    report = _wait(app.test_client(), url, guest)
    assert report["strategy"] == "immediate" and report["fallback"]
    assert not report["options"]["search"] and not report["options"]["gnn"]
    app.extensions["room_reviews"].close()
