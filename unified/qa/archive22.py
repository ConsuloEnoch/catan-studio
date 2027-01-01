"""Disposable 3P integration tests for hidden hands, deadlines and persistence."""

from __future__ import annotations

import io
import sys
import tempfile
from pathlib import Path
from unittest.mock import patch

base = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(base / "build/app"), str(base / "qa")]
from seed22 import seed
from voyage.bots import choose, next_bot
from voyage.engine import legal
from voyage.rooms import Tables

from host.main import Studio


def check_trade_and_discard(service: Tables):
    code, auth = service.create(dict(name="山", mode="friends", capacity=3, think_seconds=60))
    tokens = [auth, service.join(code, "海"), service.join(code, "风")]
    r = service.store.read(code)
    service._start(r)
    b = service.store.chart(r["match"])
    g = r["game"]
    while g["phase"] != "main":
        i = g["actor"]
        service._play(r, i, choose(b, g, i))
    actor = g["actor"]
    for p in g["players"]:
        p["hand"] = [2] * 5
    g["bank"] = [13] * 5
    terms = dict(kind="offer", give=[1, 0, 0, 0, 0], take=[0, 1, 0, 0, 0])
    service._play(r, actor, terms)
    players = [(actor + 1) % 3, (actor + 2) % 3]
    limit = r["deadline"]
    service._play(r, players[0], {"kind": "accept"})
    assert r["deadline"] == limit
    with patch("host.thinking.now", return_value=limit + 1):
        service.expire(r)
        assert g["trade"]["replies"][players[1]] == -1
        assert g["trade"]["replies"][players[0]] == 1
        assert g["phase"] == "trade" and r["deadline"] > limit
    with patch("host.thinking.now", return_value=r["deadline"] + 1):
        service.expire(r)
        assert g["last"]["kind"] == "cancel" and g["phase"] == "main"
    # A concurrent accept/reject window expires only once, even as multiple
    # inactive seats are handled. The proposer still has their entire hand.
    service._play(r, actor, terms)
    with patch("host.thinking.now", return_value=r["deadline"] + 1):
        service.expire(r)
    assert (
        g["phase"] == "main" and not g["trade"] and all(p["hand"] == [2] * 5 for p in g["players"])
    )
    g.update(phase="discard", due=[5, 5, 5], after="raid")
    for _ in range(3):
        with patch("host.thinking.now", return_value=r["deadline"] + 1):
            service.expire(r)
        for i in range(3):
            view = service.snapshot(r, i)["state"]
            assert all(("cards" in p) == (j == i) for j, p in enumerate(view["players"]))
            assert view["own"] is None or i == g["last"]["seat"]
    assert all(sum(p["hand"]) == 5 for p in g["players"]) and g["phase"] == "raid"
    with patch("host.thinking.now", return_value=r["deadline"] + 1):
        service.expire(r)
    assert g["last"]["kind"] in ("pirate", "robber") and g["phase"] == "main"
    g.update(phase="gold", actor=actor, due=[1, 1, 1], after="main")
    for _ in range(3):
        with patch("host.thinking.now", return_value=r["deadline"] + 1):
            service.expire(r)
    assert g["phase"] == "main" and not any(g["due"])
    # Toggle the active seat's auto mode and reclaim. Non-actors cannot extend the clock.
    r["seats"][actor]["auto"] = True
    service._clock(r, keep=True)
    assert not r["deadline"]
    r["seats"][actor]["auto"] = False
    service._clock(r, keep=True)
    service.store.save(r)
    assert r["deadline"] > 0 and legal(b, g, actor)
    reboot = Tables(service.store.path, automatic=False)
    try:
        for key in tokens:
            again, j = reboot.enter(code, key)
            assert again["deadline"] == r["deadline"] and j == tokens.index(key)
    finally:
        reboot.shutdown()
    print(
        "PASS 3P simultaneous expiry, cancellation, forced discards, raid, gold, privacy and restart"
    )


def bank_atomic(studio):
    for sea in (False, True):
        f = seed(studio, sea)
        server = (studio.sea if sea else studio.classic).test_client()
        base_url = f["url"].removeprefix("/sea")
        h = {"Authorization": "Bearer " + f["token"]}
        before = server.get(base_url, headers=h).get_json()
        state = before["state"]
        if sea:
            endpoint = "/command"
            order = {
                "command": "act",
                "revision": before["revision"],
                "action": {"kind": "bank", "give": [4, 0, 0, 0, 0], "take": [0, 9, 0, 0, 0]},
            }
        else:
            endpoint = "/actions"
            one = next(a for a in state["current_playable_actions"] if a[1] == "MARITIME_TRADE")
            fake = [one[0], "END_TURN", None]
            order = {"state_index": state["state_index"], "action": {"bank_trades": [one, fake]}}
        bad = server.post(base_url + endpoint, headers=h, json=order)
        assert bad.status_code in (400, 422)
        after = server.get(base_url, headers=h).get_json()
        assert before["revision"] == after["revision"]
        assert state == after["state"]
        guest = {"Authorization": "Bearer " + f["keys"][(f["index"] + 1) % 3]}
        hidden = server.get(base_url, headers=guest).get_json()["state"]
        if sea:
            assert "hand" not in hidden["players"][f["index"]]
        else:
            assert (
                not hidden["current_playable_actions"]
                and not hidden["resource_freqdeck"]
                and "exchange" not in hidden
            )
    print("PASS invalid multigroup exchange rejected with no partial commit, no hand leakage")


def roundtrip(temp: Path):
    old = temp / "old.sqlite3"
    t = Tables(old, automatic=False)
    try:
        code, key = t.create(
            dict(
                name="领航者",
                mode="solo",
                scene="SC_PIRI",
                capacity=3,
                bots=["sailor", "captain"],
                show=True,
                think_seconds=90,
            )
        )
        r, _ = t.enter(code, key)
        match = r["match"]
        b = t.store.chart(match)
        g = r["game"]
        while g["winner"] is None:
            assert g["seq"] < 3500
            i = next_bot(g, [True] * 3)
            t._play(r, i, choose(b, g, i))
        assert not r.get("deadline")
        data = t.replay(r, 0, match, None)
        assert len(data["seats"]) == 3 and len(data["timeline"]) == 1 + g["seq"]
        assert not t.replay(r, 0, match, 5)["state"]["legal"]
        branch, token = t.fork(r, 0, match, 5)
        copy, _ = t.enter(branch, token)
        assert len(copy["game"]["private"]) == len(copy["seats"]) == 3
        assert copy["think_seconds"] == 90 and copy["game"]["seq"] == 0
        assert copy["game"]["houses"] == t.replay(r, 0, match, 5)["state"]["houses"]
        t.change(r, 0, dict(command="rematch", revision=r["rev"]))
        t.change(r, 0, dict(command="start", revision=r["rev"]))
        assert len(r["game"]["players"]) == len(r["game"]["quest"]["forts"]) == 3
        assert t.replay(r, 0, match, None)["timeline"] == data["timeline"]
    finally:
        t.shutdown()
    s = Studio(temp / "new", base, 0)
    try:
        s.sea.extensions["tables"].automatic = False
        stage = s.library.stage(io.BytesIO(old.read_bytes()))
        assert len(stage["entries"]) == 2
        added = s.library.commit(stage["id"], [x["key"] for x in stage["entries"]])
        assert len(added) == 2
        tables = s.sea.extensions["tables"]
        row, _ = tables.enter(code, key)
        assert len(row["seats"]) == 3
        assert len(tables.replay(row, 0, match, None)["seats"]) == 3
        assert tables.store.read(branch)["game"]["private"] == [None, None, None]
        for row in s.library.list_games():
            assert "3 人桌" in row["detail"]
        print(
            "PASS completed 3P fortress, solo fork, rematch and archive import",
            len(data["timeline"]),
            "frames",
        )
        bank_atomic(s)
        check_trade_and_discard(tables)
    finally:
        s.shutdown()


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(dir=base / "build/qa") as temp:
        roundtrip(Path(temp))
