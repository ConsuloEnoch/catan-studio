"""V2 end-to-end tests use isolated models, databases and report workers."""

from __future__ import annotations

import shutil
import threading
import time
from functools import partial
from pathlib import Path
from typing import Any

import numpy as np
import pytest
from flask import Flask
from flask.testing import FlaskClient

from catan_coach.domain.search import Budget, progressive_search
from catan_coach.engine import review_jobs
from catan_coach.engine.graph_features import graph_encoder
from catan_coach.engine.web import create_local_app
from catan_coach.models.gnn import initial_weights
from catan_coach.models.gnn_model import GnnModel

pytestmark = pytest.mark.engine
Game = pytest.importorskip("catanatron").Game


def _graph(root: Path, seed: int) -> None:
    layout = graph_encoder().layout
    GnnModel(
        layout,
        initial_weights(layout, seed),
        np.zeros(layout.global_dim, np.float32),
        np.ones(layout.global_dim, np.float32),
        graph=True,
    ).save(root / "policy.npz")


def _app(root: Path, create: bool = True) -> Flask:
    if create:
        for name in ("model.txt", "model.calibration.json"):
            shutil.copyfile(Path(__file__).parents[1] / name, root / name)
        _graph(root, 3)
    return create_local_app(
        database_path=root / "games.sqlite",
        web_root=root,
        model_path=root / "model.txt",
        testing=True,
    )


def _new(client: FlaskClient) -> str:
    response = client.post(
        "/api/games",
        json={
            "players": [
                "HUMAN",
                {"key": "COACH_SEARCH", "params": {"gnn": True, "simulations": 2}},
                "F",
                "R",
            ]
        },
    )
    assert response.status_code == 200, response.text
    return "/api/games/" + str(response.get_json()["game_id"])


def _advance(client: FlaskClient, url: str, steps: int) -> dict[str, Any]:
    state = client.get(url + "/states/latest").get_json()
    for _ in range(steps):
        bot = state["current_color"] in state["bot_colors"]
        post = client.post(
            url + f"/actions?state_index={state['state_index']}",
            json=None if bot else state["current_playable_actions"][0],
        )
        assert post.status_code == 200, post.text
        state = post.get_json()
    return dict(state)


def _finished(client: FlaskClient, url: str, job: str) -> dict[str, Any]:
    end = time.monotonic() + 45
    while time.monotonic() < end:
        row = client.get(url + "/reviews/" + job).get_json()
        if row["status"] != "running":
            assert row["complete"], row
            return dict(row)
        time.sleep(0.04)
    pytest.fail("deep report did not complete")


def test_coach_independent_switch_and_bot_privacy(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("catanatron.web.api.Game", partial(Game, seed=2))
    app = _app(tmp_path)
    client = app.test_client()
    url = _new(client)
    assert client.get("/api/coach").get_json()["gnn_available"]
    assert sum(client.get("/api/games?details=1").get_json()[0]["gnn_seats"]) == 1
    _advance(client, url, 1)

    def search(strategy: str) -> dict[str, Any]:
        response = client.post(url + "/search", json={"strategy": strategy, "mode": "immediate"})
        assert response.status_code == 200
        return dict(response.get_json())

    before = search("stable")
    graph = search("gnn")
    assert graph["strategy"] == "gnn"
    assert before["lines"] == graph["lines"] == search("stable")["lines"]
    state = _advance(client, url, 15)
    for _ in range(12):
        if state["current_color"] in state["bot_colors"]:
            assert not state["current_playable_actions"]
            assert client.get(url + "/analysis").get_json()["actions"] == []
            assert (
                client.get(url + f"/states/{state['state_index']}/analysis").get_json()["lines"]
                == []
            )
            assert search("stable")["private_turn"]
            return
        state = _advance(client, url, 1)
    pytest.fail("no bot turn")


def test_resume_versioning_and_archive(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("catanatron.web.api.Game", partial(Game, seed=2))
    app = _app(tmp_path)
    client = app.test_client()
    url = _new(client)
    state = _advance(client, url, 16)
    version = state["version"]
    stable = client.get(url + "/review").get_json()
    assert stable["complete"]
    original = review_jobs._decision
    started = threading.Event()

    def block(*args: Any, **kwargs: Any) -> Any:
        if args[2]["decisions"]:
            started.set()
            args[4].wait(timeout=10)
        return original(*args, **kwargs)

    monkeypatch.setattr(review_jobs, "_decision", block)

    def start() -> str:
        response = client.post(url + "/reviews/deep", json={})
        assert response.status_code == 200, response.text
        return str(response.get_json()["report_id"])

    job = start()
    assert started.wait(20)
    assert start() == job
    app.extensions["deep_reviews"].close()
    monkeypatch.setattr(review_jobs, "_decision", original)
    _graph(tmp_path, 4)
    app = _app(tmp_path, False)
    client = app.test_client()
    index = client.get(url + "/reviews").get_json()
    assert index["version"] != version == index["bound_version"]
    assert index["reports"][0]["status"] == "paused"
    assert index["reports"][0]["decision_count"] == 1
    assert client.post(url + f"/reviews/{job}/resume", json={}).status_code == 200
    older = _finished(client, url, job)
    assert older["decision_count"] == len(stable["decisions"]) == 2
    assert older["version"] == version
    assert client.get(url + "/review").get_json() == stable
    new = start()
    assert new != job
    latest = _finished(client, url, new)
    assert latest["version"] == index["version"]
    assert start() == new
    assert client.get(url + "/reviews/" + job).get_json() == older
    assert len(client.get(url + "/reviews").get_json()["reports"]) == 2
    # Original bundle is unavailable. A new stable fork remains playable.
    (tmp_path / "versions" / version / "model.calibration.json").rename(tmp_path / "detached.json")
    assert not client.get(url + "/states/latest").get_json()["version_available"]
    assert client.get(url + "/review").get_json()["decisions"] == stable["decisions"]
    assert client.get(url + "/reviews/" + job).get_json()["decisions"] == older["decisions"]
    assert client.get(url + "/reviews/" + "0" * 64).status_code == 404
    branch = client.post(url + "/branch", json={"state_index": 1, "stable": True}).get_json()
    other = "/api/games/" + branch["game_id"]
    assert client.get(other + "/states/latest").get_json()["version"] == index["version"]
    assert client.get(other + "/reviews").get_json()["reports"] == []
    assert client.get(other + "/reviews/" + job).status_code == 404
    assert client.delete(url).status_code == 200
    assert client.get(url + "/reviews/" + job).status_code == 404
    assert client.get(other + "/states/latest").status_code == 200


def test_missing_graph_does_not_break_stable(tmp_path: Path) -> None:
    app = _app(tmp_path)
    (tmp_path / "policy.npz").write_bytes(b"not a trained policy")
    client = app.test_client()
    assert not client.get("/api/coach").get_json()["gnn_available"]
    response = client.post(
        "/api/games",
        json={"players": ["HUMAN", "R", "R", {"key": "COACH_SEARCH", "params": {"gnn": True}}]},
    )
    assert response.status_code == 409
    url = (
        "/api/games/"
        + client.post("/api/games", json={"players": ["HUMAN", "R", "R", "R"]}).get_json()[
            "game_id"
        ]
    )
    assert client.get(url + "/analysis").status_code == 200
    assert client.post(url + "/reviews/deep", json={}).status_code == 409
    assert (
        client.post(url + "/search", json={"strategy": "unknown", "mode": "immediate"}).status_code
        == 400
    )


def test_policy_separate_from_estimate() -> None:
    import random

    def initial(priorities: dict[str, float]) -> Any:
        return next(
            progressive_search(
                None,  # type: ignore[arg-type]
                root_seat="red",
                prior=[("one", 0.4), ("two", 0.1)],
                priorities=priorities,
                budget=Budget("immediate"),
                clock=lambda: 0.0,
                rng=random.Random(42),
                stop=lambda: False,
            )
        )

    a = initial({"one": 0.1, "two": 0.9})
    assert a == initial({"one": 1.0, "two": 0.0})
    assert a.lines[0].win_probability == 0.4
    with pytest.raises(ValueError):
        initial({"one": 0.1, "bad": 0.9})
