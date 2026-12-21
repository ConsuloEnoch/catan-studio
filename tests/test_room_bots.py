from __future__ import annotations

import random
import threading
import time
from functools import partial
from pathlib import Path
from typing import Any

import numpy as np
import pytest
from catanatron.game import Game
from catanatron.registry import REGISTRY
from flask import Flask
from flask.testing import FlaskClient

from catan_coach.engine import rooms
from catan_coach.engine.bot_registry import CoachModelPlayer, CoachSearchPlayer
from catan_coach.engine.graph_features import graph_encoder
from catan_coach.engine.public_rooms import create_public_app
from catan_coach.engine.room_bots import BUILTINS
from catan_coach.engine.web import create_local_app
from catan_coach.models.gnn import initial_weights
from catan_coach.models.gnn_model import GnnModel

pytestmark = pytest.mark.engine
ROOT = Path(__file__).parents[1]


def _auth(data: dict[str, Any]) -> dict[str, str]:
    return {"Authorization": "Bearer " + data["token"]}


def _lobby(client: FlaskClient, **settings: object) -> tuple[str, dict[str, str]]:
    host = client.post(
        "/api/rooms", headers={"X-Room-Host": "private"}, json={"name": "host", **settings}
    ).get_json()
    return "/api/rooms/" + host["code"], _auth(host)


def _set(
    client: FlaskClient,
    path: str,
    auth: dict[str, str],
    revision: int,
    color: str,
    key: str | None,
    **params: Any,
) -> dict[str, Any]:
    spec = {"key": key, "params": params} if key else None
    response = client.post(
        path + "/bots", headers=auth, json=dict(color=color, revision=revision, spec=spec)
    )
    assert response.status_code == 200, response.text
    return dict(response.get_json())


def _ready(client: FlaskClient, path: str, headers: dict[str, str]) -> dict[str, Any]:
    deadline = time.monotonic() + 25
    while time.monotonic() < deadline:
        room = client.get(path, headers=headers).get_json()
        state = room["state"]
        assert not state.get("bot_error")
        if state["current_color"] not in state["bot_colors"] or state["winning_color"]:
            return dict(room)
        time.sleep(0.03)
    pytest.fail("AI did not hand control back to the next player")


def test_seats_reserve_release_and_follow_colors_after_restart(tmp_path: Path) -> None:
    db_path = tmp_path / "rooms.sqlite"
    app = create_local_app(database_path=db_path, testing=True)
    client = app.test_client()
    path, host = _lobby(client)
    options = client.get(path, headers=host).get_json()["bot_options"]
    single = {p["key"] for p in client.get("/api/players").get_json() if p["is_bot"]}
    assert {p["key"] for p in options["players"]} == single == set(BUILTINS)
    for revision, key in enumerate(BUILTINS, 1):
        lobby = _set(client, path, host, revision, "BLUE", key)
        assert lobby["bots"]["BLUE"]["key"] == key
    selected = _set(
        client, path, host, lobby["revision"], "BLUE", "F", value_fn="contender", epsilon=0.1
    )
    selected = _set(client, path, host, selected["revision"], "WHITE", "W")
    path2 = path + "/bots"
    blocked = client.post(
        path2,
        headers=host,
        json={"revision": selected["revision"], "color": "ORANGE", "spec": {"key": "R"}},
    )
    assert blocked.status_code == 409
    restarted = create_local_app(database_path=db_path, testing=True).test_client()
    joined = restarted.post(path + "/join", json={"name": "friend"}).get_json()
    assert joined["viewer"] == "ORANGE" and joined["bots"] == selected["bots"]
    assert not joined["bot_options"]
    assert restarted.post(path + "/join", json={"name": "third"}).status_code == 409
    edit = {"revision": joined["revision"], "color": "BLUE", "spec": None}
    assert restarted.post(path2, headers=_auth(joined), json=edit).status_code == 403
    assert restarted.post(path2, headers=host, json={**edit, "revision": 1}).status_code == 409
    assert restarted.post(path2, headers=host, json={**edit, "color": "ORANGE"}).status_code == 400
    free = _set(restarted, path, host, joined["revision"], "WHITE", None)
    assert list(free["bots"]) == ["BLUE"]
    guest = restarted.post(path + "/join", json={"name": "third"}).get_json()
    assert guest["viewer"] == "WHITE"
    started = restarted.post(
        path + "/start", headers=host, json={"revision": guest["revision"]}
    ).get_json()
    assert started["state"]["bot_colors"] == ["BLUE"] and started["bots"] == free["bots"]
    assert (
        restarted.post(
            path2, headers=host, json={**edit, "revision": started["revision"]}
        ).status_code
        == 409
    )
    with app.app_context():
        seated = rooms._load(guest["code"]).game().state.players
        blue = next(p for p in seated if p.color.value == "BLUE")
        assert REGISTRY.spec_of(blue) == free["bots"]["BLUE"]


def test_rejects_untrusted_configs_and_unsupported_models(tmp_path: Path) -> None:
    client = create_local_app(database_path=tmp_path / "rooms.sqlite", testing=True).test_client()
    path, host = _lobby(client, capacity=3)
    for spec in [
        {"key": "HUMAN"},
        {"key": "H"},
        {"key": "R:other"},
        "F",
        {"key": "F", "params": {"epsilon": 4}},
        {"key": "AB", "params": {"depth": -1}},
        {"key": "F", "params": {"value_fn": "unknown"}},
        {"key": "COACH_MODEL", "params": {"gnn": True}},
        {"key": "COACH_SEARCH", "params": {"simulations": True}},
        {"key": "COACH_SEARCH", "params": {"simulations": 129}},
        {"key": "COACH_SEARCH", "params": {"know_resources": "false"}},
        {"key": "G", "params": {"num_playouts": 0}},
        {"key": "M", "params": {"num_simulations": 0}},
        {"key": "COACH_SEARCH", "params": {"path": "model.txt"}},
    ]:
        res = client.post(
            path + "/bots", headers=host, json={"revision": 1, "color": "BLUE", "spec": spec}
        )
        assert res.status_code == 400, spec
    gnn = {"revision": 1, "color": "BLUE", "spec": {"key": "COACH_SEARCH", "params": {"gnn": True}}}
    assert (
        client.post(path + "/bots", headers=host, json=gnn).get_json()["error"] == "gnn_unavailable"
    )
    assert client.get(path, headers=host).get_json()["revision"] == 1
    assert not _set(client, path, host, 1, "ORANGE", "COACH_MODEL")["bot_options"]["trained"]


@pytest.mark.parametrize("public", [False, True])
def test_model_bots_select_different_policies_and_resume(
    public: bool, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    layout = graph_encoder().layout
    policy = tmp_path / "gnn.npz"
    GnnModel(
        layout,
        initial_weights(layout, 1),
        np.zeros(layout.global_dim, np.float32),
        np.ones(layout.global_dim, np.float32),
        graph=True,
    ).save(policy)

    def boot() -> Flask:
        if public:
            return create_public_app(
                database_path=tmp_path / "games.sqlite",
                model_path=ROOT / "model.txt",
                policy_path=policy,
                web_root=tmp_path,
                public_url="https://example.org",
                local_url="http://127.0.0.1:5003",
                host_key="private",
            )
        return create_local_app(
            database_path=tmp_path / "games.sqlite",
            model_path=ROOT / "model.txt",
            policy_path=policy,
            testing=True,
        )

    app = boot()
    client = app.test_client()
    seed = next(i for i in range(100) if random.Random(i).sample(range(4), 4)[:2] == [2, 3])
    monkeypatch.setattr(rooms, "Game", partial(Game, seed=seed))
    path, host = _lobby(client)
    friend = _auth(client.post(path + "/join", json={"name": "guest"}).get_json())
    _set(client, path, host, 2, "ORANGE", "COACH_MODEL", know_resources=False)
    lineup = _set(
        client, path, host, 3, "WHITE", "COACH_SEARCH", simulations=2, gnn=True, explore=True
    )
    assert lineup["bot_options"]["gnn_available"]
    seen: list[tuple[str, bool, int, bool, Path]] = []

    def observe(player: Any, game: Game, actions: list[Any]) -> Any:
        seen.append(
            (
                player.color.value,
                player.params.know_resources,
                getattr(player.params, "simulations", 0),
                getattr(player, "_studio_policy", None) is not None,
                player._model_path,
            )
        )
        return actions[0]

    monkeypatch.setattr(CoachModelPlayer, "decide", observe)
    monkeypatch.setattr(CoachSearchPlayer, "decide", observe)
    # Simulate closing the process while the first bot is due.
    monkeypatch.setattr(app.extensions["room_workers"], "start", lambda *args: None)
    start = client.post(path + "/start", headers=host, json={"revision": 4}).get_json()
    assert start["state"]["current_color"] == "ORANGE"
    assert not start["state"]["current_playable_actions"]
    # The original policy must still come from the pinned archive.
    policy.write_bytes(b"changed after start")
    restarted = boot().test_client()
    resumed = restarted.get(path + "?since=" + str(start["revision"]), headers=friend).get_json()
    assert resumed["bots"] == lineup["bots"] and resumed["state"]["current_color"] == "ORANGE"
    latest = _ready(restarted, path, friend)
    assert latest["bots"] == lineup["bots"] and latest["state"]["state_index"] == 4
    assert [item[:4] for item in seen] == [("ORANGE", False, 0, False)] * 2 + [
        ("WHITE", True, 2, True)
    ] * 2
    assert len({s[4] for s in seen}) == 1 and seen[0][4].parent.parent == tmp_path / "versions"
    assert "token" not in latest and "digest" not in str(latest)


def test_slow_bot_is_single_flight_and_retryable(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    app = create_local_app(database_path=tmp_path / "games.sqlite", testing=True)
    client = app.test_client()
    path, host = _lobby(client)
    guest = _auth(client.post(path + "/join", json={"name": "guest"}).get_json())
    _set(client, path, host, 2, "WHITE", "COACH_SEARCH", simulations=1)
    monkeypatch.setattr(rooms, "Game", partial(Game, seed=0))
    entered, release = threading.Event(), threading.Event()
    calls = 0

    def decide(self: Any, game: Game, actions: list[Any]) -> Any:
        nonlocal calls
        calls += 1
        if calls == 1:
            entered.set()
            release.wait(5)
            raise RuntimeError("temporary bot error")
        return actions[0]

    monkeypatch.setattr(CoachSearchPlayer, "decide", decide)
    client.post(path + "/start", headers=host, json={"revision": 3})
    try:
        assert entered.wait(3)
        for _ in range(4):
            assert client.get(path, headers=guest).get_json()["state"]["state_index"] == 0
        assert calls == 1
    finally:
        release.set()
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        result = client.get(path, headers=host).get_json()
        if result["state"].get("bot_error"):
            break
        time.sleep(0.03)
    assert result["state"]["bot_error"] == "bot_failed"
    payload = dict(revision=result["revision"])
    assert client.post(path + "/bots/retry", headers=guest, json=payload).status_code == 403
    assert client.post(path + "/bots/retry", headers=host, json=payload).status_code == 200
    assert _ready(client, path, guest)["state"]["state_index"] >= 2
    assert calls == 3
