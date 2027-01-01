"""Exercise merged sources in the staged, offline Windows runtime."""

from __future__ import annotations

import sys
import tempfile
from pathlib import Path
from unittest.mock import patch

BASE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BASE / "build/app"))

from voyage.atlas import SIZES
from voyage.board import SCENES
from voyage.bots import choose, next_bot
from voyage.engine import fresh, reduce_action
from voyage.forecast import odds
from voyage.quests import textiles, winner

from host.main import Studio


def run_maps(count=3):
    steps = 0
    for j, scene in enumerate(sorted(SCENES)):
        for k, size in enumerate(SIZES):
            b, g = fresh(scene, count, seed=100 + j * 10 + k, size=size)
            assert len(g["setup"]) == count * 2
            if scene == "SC_PIRI":
                assert len(g["quest"]["forts"]) == count
            while g["winner"] is None and g["seq"] < 3500:
                i = next_bot(g, [True] * count)
                assert i is not None and 0 <= i < count
                action = choose(b, g, i, ("sailor", "captain", "cadet")[i % 3])
                reduce_action(b, g, i, action)
                if g["turn"] == 1 and g["phase"] == "roll" and not g["setup"]:
                    # A second settlement on gold adds a mandatory choice.
                    assert g["seq"] >= count * 4
                    values = odds(b, g)
                    assert len(values) == count and abs(sum(values) - 1) < 1e-6
                    if count == 3:
                        assert values == [1 / 3] * 3
                if g["trade"]:
                    assert len(g["trade"]["replies"]) == count
                assert len(g["private"]) == count and len(g["due"]) == count
                steps += 1
            assert g["winner"] is not None, (scene, size)
            assert sum(odds(b, g)) == 1
            print(scene, size, count, "seats", g["seq"], "moves", flush=True)
    print(len(SCENES) * len(SIZES), "completed games,", steps, "moves", flush=True)


def check_cloth():
    _, g = fresh("SC_CLVI", 3, seed=34)
    g.update(active=2, turn=23)
    villages = g["quest"]["villages"]
    for v in villages:
        v["left"] = 0
    villages[0].update(left=2, partners=[0, 1, 2])
    event = {}
    textiles(g, villages[0]["number"], event)
    assert event["cloth"] == [1, 0, 1] and winner(g) == 2


def http(client, path, body=None, token="", expected=200):
    send = client.get if body is None else client.post
    headers = {"Authorization": "Bearer " + token} if token else {}
    response = send(path, json=body, headers=headers)
    assert response.status_code == expected, (path, response.status_code, response.data[:300])
    return response.get_json()


def timers(data):
    studio = Studio(data, BASE, 0)
    try:
        c = studio.classic.test_client()
        v = studio.sea.test_client()
        for bad in (True, -1, "30", 2, 900):
            http(c, "/api/rooms", dict(name="P", think_seconds=bad), expected=400)
            http(v, "/api/rooms", dict(name="P", think_seconds=bad), expected=422)
        for bad in (None, 3.0, True, 2, 5):
            http(v, "/api/rooms", dict(name="P", capacity=bad), expected=422)
        for client in (c, v):
            sea = client is v
            room = http(client, "/api/rooms", dict(name="A", capacity=3, think_seconds=30))
            key = "/api/rooms/" + room["code"]
            token = room["token"]
            two = http(client, key + "/join", dict(name="B"))
            if sea:
                http(
                    client,
                    key + "/command",
                    dict(command="bot", seat=3, revision=two["revision"]),
                    token,
                    422,
                )
            three = http(client, key + "/join", dict(name="C"))
            http(client, key + "/join", dict(name="D"), expected=422 if sea else 409)
            r = http(
                client,
                key + ("/command" if sea else "/start"),
                dict(command="start", revision=three["revision"]),
                token,
            )
            assert r["capacity"] == 3

            def clock(row, sea=sea):
                return row["clock"] if sea else row["state"]["clock"]

            def index(row, sea=sea):
                return row["state"]["seq" if sea else "state_index"]

            assert index(r) == 0 and clock(r)["until"] > 0
            http(client, key + "/chat", {"text": "测试换行\n草稿"}, two["token"])
            assert clock(http(client, key, token=token))["until"] == clock(r)["until"]
            for _ in range(17):
                before = index(r)
                with patch("host.thinking.now", return_value=clock(r)["until"] + 1):
                    r = http(client, key + "?since=" + str(r["revision"]), token=token)
                    assert index(r) > before and clock(r)["timed_out"]
                    assert index(http(client, key, token=two["token"])) == index(r)
            print("PASS", "voyage" if sea else "classic", "3 seats, live expiration, private views")
        new = http(c, "/api/games", dict(players=["HUMAN", "F", "F"], think_seconds=30))
        url = "/api/games/" + new["game_id"]
        state = http(c, url + "/states/latest")
        for _ in range(22):
            n = state["state_index"]
            path = url + "/actions?state_index=" + str(n)
            if state["current_color"] in state["bot_colors"]:
                response = c.post(path)
                assert response.status_code == 200, response.data[:200]
                state = response.get_json()
            else:
                assert state["clock"]["until"]
                http(c, path, {"timeout": True}, expected=409)
                with patch("host.thinking.now", return_value=state["clock"]["until"] + 1):
                    state = http(c, path, {"timeout": True})
                assert state["clock"]["timed_out"]
            assert state["state_index"] > n
        assert http(c, url + "/states/2")["state_index"] == 2
        print("PASS classic solo decisions, bot transitions and replay")
    finally:
        studio.shutdown()


if __name__ == "__main__":
    if "--maps" in sys.argv:
        run_maps(4 if "--four" in sys.argv else 3)
    else:
        check_cloth()
        with tempfile.TemporaryDirectory(dir=BASE / "build") as folder:
            timers(Path(folder))
