from __future__ import annotations

import json
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import Mock

import numpy as np
import pytest
from catanatron.game import Game
from catanatron.models.player import Color, RandomPlayer
from catanatron.serialization import state_to_json
from catanatron.state_functions import player_freqdeck_add, player_key
from flask import Flask

from catan_coach.engine import room_odds
from catan_coach.engine.public_rooms import create_public_app
from catan_coach.engine.rooms import _load
from catan_coach.engine.timeline import _view_matrix, estimate_probabilities
from catan_coach.engine.web import create_local_app

pytestmark = pytest.mark.engine
Headers = dict[str, str]


def _app(tmp_path: Path, public: bool) -> Flask:
    if public:
        return create_public_app(
            database_path=tmp_path / "rooms.sqlite",
            web_root=tmp_path,
            model_path=Path(__file__).parents[1] / "model.txt",
            local_url="http://127.0.0.1:5003",
            public_url="https://example.org",
            host_key="key",
        )
    return create_local_app(database_path=tmp_path / "rooms.sqlite", testing=True)


def _table(app: Flask, capacity: int) -> tuple[str, list[Headers]]:
    client = app.test_client()
    host = client.post(
        "/api/rooms", headers={"X-Room-Host": "key"}, json={"name": "host", "capacity": capacity}
    ).get_json()
    path = "/api/rooms/" + host["code"]
    assert not host["show_win_rates"] and not host["win_rate_version"]
    replies = [host] + [
        client.post(path + "/join", json={"name": str(i)}).get_json() for i in range(1, capacity)
    ]
    return path, [{"Authorization": "Bearer " + r["token"]} for r in replies]


@pytest.mark.parametrize(("public", "capacity"), [(True, 4), (False, 4), (False, 3)])
def test_host_controls_shared_win_rates_without_changing_game_revision(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    public: bool,
    capacity: int,
) -> None:
    app = _app(tmp_path, public)
    client = app.test_client()
    path, headers = _table(app, capacity)
    host, guest = headers[:2]
    settings = path + "/win-rates"
    view = path + "/win-probabilities?state_index=0"
    estimate = Mock(wraps=estimate_probabilities)
    monkeypatch.setattr(room_odds, "estimate_probabilities", estimate)
    payload = {"enabled": True, "version": 0}
    assert client.post(settings, json=payload).status_code == 403
    assert (
        client.post(settings, headers=guest, json={**payload, "viewer": "RED"}).status_code == 403
    )
    for invalid in [{"enabled": 1, "version": 0}, {"enabled": True, "version": False}, {}]:
        assert client.post(settings, headers=host, json=invalid).status_code == 400
    assert client.get(view, headers=host).status_code == 403
    assert client.post(settings, headers=host, json=payload).get_json() == {
        "show_win_rates": True,
        "win_rate_version": 1,
    }
    assert client.get(view, headers=guest).status_code == 409
    assert client.post(settings, headers=host, json=payload).status_code == 409
    lobby = client.get(path + "?since=" + str(capacity), headers=guest).get_json()
    assert lobby["show_win_rates"] and "state" not in lobby
    started = client.post(path + "/start", headers=host, json={"revision": capacity}).get_json()
    assert started["show_win_rates"] and started["revision"] == capacity + 1
    assert client.get(view).status_code == 403
    assert client.get(view + "1", headers=host).status_code == 409
    assert not estimate.called
    data = client.get(view, headers=host).get_json()
    assert set(data) == {"state_index", "fallback", "win_probabilities"}
    assert data["state_index"] == 0 and data["fallback"] == (capacity == 3)
    assert set(data["win_probabilities"]) == set(started["state"]["colors"])
    assert sum(data["win_probabilities"].values()) == pytest.approx(1)
    for auth in headers:
        assert client.get(view + "&as=RED", headers=auth).get_json() == data
    assert estimate.call_count == 1 and estimate.call_args.kwargs == {"viewer": None}
    assert client.get(path, headers=host).get_json()["state"] == started["state"]
    restored = _app(tmp_path, public).test_client()
    assert restored.get(path, headers=guest).get_json()["show_win_rates"]
    assert restored.get(view, headers=guest).get_json() == data
    unchanged = started["revision"]
    assert (
        client.post(settings, headers=guest, json={"version": 1, "enabled": False}).status_code
        == 403
    )
    assert (
        client.post(settings, headers=host, json={"version": 1, "enabled": False}).status_code
        == 200
    )
    assert restored.get(view, headers=guest).status_code == 403
    after = restored.get(path, headers=host).get_json()
    assert after["revision"] == unchanged and not after["show_win_rates"]
    assert after["state"] == started["state"]
    # The move displayed before the toggle is still valid afterwards.
    color = after["state"]["current_color"]
    active = headers[list(c.value for c in Color).index(color)]
    move = client.get(path, headers=active).get_json()["state"]["current_playable_actions"][0]
    next_room = client.post(
        path + "/actions", headers=active, json={"state_index": 0, "action": move}
    ).get_json()
    assert next_room["state"]["state_index"] == 1 and not next_room["show_win_rates"]
    assert (
        client.post(settings, headers=host, json={"enabled": True, "version": 2}).status_code == 200
    )
    assert client.get(view, headers=guest).status_code == 409
    assert (
        client.get(path + "/win-probabilities?state_index=1", headers=guest).get_json()[
            "state_index"
        ]
        == 1
    )


def test_switch_wakes_other_seats_and_does_not_rewind_a_bot_commit(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    app = _app(tmp_path, False)
    client = app.test_client()
    path, headers = _table(app, 3)
    host, guest = headers[:2]
    client.post(path + "/start", headers=host, json={"revision": 3})
    updates = app.extensions["room_updates"]
    waiting = threading.Event()
    original = updates.wait

    def wait(observed: int) -> bool:
        waiting.set()
        return bool(original(observed))

    monkeypatch.setattr(updates, "wait", wait)
    with app.app_context():
        pending = _load(path.split("/")[-1])
        game = pending.game()
    with ThreadPoolExecutor(max_workers=1) as pool:
        poll = pool.submit(
            app.test_client().get,
            path + "?since=4",
            headers={**guest, "X-Room-Display": "0", "Prefer": "wait=4"},
        )
        assert waiting.wait(2)
        client.post(path + "/win-rates", headers=host, json={"enabled": True, "version": 0})
        synced = poll.result(timeout=2).get_json()
        assert synced["revision"] == 4 and synced["show_win_rates"] and "state" not in synced
    with app.app_context():
        game.execute(game.playable_actions[0])
        pending.save(game, worker=True)
    latest = client.get(path, headers=guest).get_json()
    assert latest["show_win_rates"] and latest["win_rate_version"] == 1 and latest["revision"] == 5


def test_public_view_ignores_private_resources_development_cards_and_bank() -> None:
    game = Game([RandomPlayer(c) for c in Color], seed=8)
    matrices = []
    for first, card in [(0, "VICTORY_POINT"), (4, "KNIGHT")]:
        copy = game.copy()
        state = copy.state
        color = state.current_color()
        hand = [0] * 5
        hand[first] = 4
        state.resource_freqdeck[first] -= 4
        player_freqdeck_add(state, color, hand)
        state.development_listdeck.remove(card)
        key = player_key(state, color)
        state.player_state[f"{key}_{card}_IN_HAND"] = 1
        state.player_state[f"{key}_ACTUAL_VICTORY_POINTS"] += int(card == "VICTORY_POINT")
        before = json.dumps(state_to_json(copy))
        matrices.append(_view_matrix(copy, None))
        assert json.dumps(state_to_json(copy)) == before
    np.testing.assert_array_equal(matrices[0], matrices[1])
