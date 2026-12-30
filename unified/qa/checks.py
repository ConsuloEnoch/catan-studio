"""Black-box tests for the single-file browser service against temporary fixtures."""

from __future__ import annotations

import hashlib
import shutil
import socket
import sqlite3
import sys
import time
from pathlib import Path
from urllib.parse import urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent))
from api import Agent, access


def bearer(key):
    return {"Authorization": "Bearer " + key}


def local_tests(a, folder, pristine):
    maps = a.get("/sea/api/info")
    assert len(maps["scenes"]) == 9 and len(maps["forecasts"]) == 27 and maps["network"] == "local"
    assert a.get("/api/coach")["version"] != "fallback"
    assert b"/studio/ui.js" in a.get("/") and b"/sea/assets/app.js" in a.get("/sea/")
    assert a.get("/api/rooms/info")["shared"] is False
    a.post("/studio/list", {}, expect=403)
    a.post("/studio/import", {}, expect=403)
    a.post("/studio/preview", b"unreadable", headers=a.header, expect=422)
    classic = folder / "games.sqlite"
    voyage = folder / "voyage.sqlite3"
    before = [hashlib.sha256(f.read_bytes()).digest() for f in (classic, voyage)]
    if pristine:
        assert not a.control("list")["entries"]
        broken = folder / "partial.sqlite"
        shutil.copyfile(classic, broken)
        with sqlite3.connect(broken) as src:
            src.execute(
                'DELETE FROM game_actions WHERE uuid=(SELECT uuid FROM games ORDER BY rowid LIMIT 1) AND "index"=1'
            )
        plan = a.inspect(broken)
        a.control(
            "import", dict(id=plan["id"], selected=[x["key"] for x in plan["entries"]]), expect=422
        )
        assert not a.control("list")["entries"]
        a.control("discard", dict(id=plan["id"]))
        for f in (classic, voyage):
            plan = a.inspect(f)
            a.control("discard", dict(id=plan["id"]))
            assert len(a.load(f)) == 4
    for f in (classic, voyage):
        assert not a.load(f)
    assert before == [hashlib.sha256(f.read_bytes()).digest() for f in (classic, voyage)]
    games = a.get("/api/games?details=1")
    assert len(games) >= 3 and all(g["version_available"] for g in games)
    for old in games:
        path = "/api/games/" + old["game_id"]
        g = a.get(path + "/states/latest")
        assert g["version_available"]
        n = g["state_index"]
        h = a.get(path + "/states/2")
        assert h["state_index"] == 2
        v = a.get(path + "/win-probabilities")
        assert v["fallback"] == (len(old["players"]) == 3)
        if g["winning_color"] is not None:
            continue
        automatic = g["current_color"] in g["bot_colors"]
        step = a.post(
            path + "/actions?state_index=" + str(n),
            b"" if automatic else g["current_playable_actions"][0],
        )
        assert step["state_index"] == n + 1
    items = a.control("list")["entries"]
    chosen = next(row for row in items if row["type"] == "sea" and "雾海寻踪" in row["title"])
    rid = chosen["id"]
    t = a.control("return", dict(type="sea", code=rid))
    assert (
        a.control("return", dict(type="sea", code=rid, existing=t["token"]))["token"] == t["token"]
    )
    end = a.get("/sea/api/rooms/" + rid, headers=bearer(t["token"]))
    assert end["size"] == "large" and end["state"]["seq"] > 44
    assert "hidden" not in str(end)
    for scene in maps["scenes"]:
        for rank, size in enumerate(maps["sizes"]):
            b = a.get("/sea/api/charts/" + scene + "?size=" + size)
            assert b["size"] == size and len(b["ports"]) == 7 + rank * 2
    print(
        "PASS legacy records, atomic import, skipped duplicates, calibrated classic views, archive access, 27 charts",
        flush=True,
    )


def lan_tests(a):
    ip = None
    for attempt in range(3):
        try:
            cfg = a.control("share", dict(mode="lan"))
            base = urlsplit(cfg["urls"][0])
            ip = base.hostname
            guestport = base.port
            assert a.get("/api/rooms/info")["share_port"] == guestport

            def guest(path, data=None, ip=ip, guestport=guestport, **kw):
                return access(path, data, host=ip, port=guestport, **kw)

            assert guest("/studio/state")["host"] is False
            assert guest("/sea/api/info")["can_create"] is False
            assert guest("/api/rooms/info")["local"] is False
            guest("/api/games", expect=403)
            guest("/studio/import", b"", expect=403)
            guest("/api/rooms", {"name": "test"}, expect=403)
            first = a.post("/api/rooms", dict(name="Captain", capacity=4, vps=3))
            url = "/api/rooms/" + first["code"]
            second = guest(url + "/join", dict(name="Guest"))
            players = {"RED": bearer(first["token"]), "BLUE": bearer(second["token"])}
            host = a.post(url + "/start", dict(revision=second["revision"]), headers=players["RED"])
            assert len(host["bots"]) == 2 and "ORANGE" in host["bots"]
            for _ in range(180):
                game = host["state"]
                turn = game["current_color"]
                if game["winning_color"]:
                    break
                if turn not in players:
                    time.sleep(0.08)
                    host = a.get(url, headers=players["RED"])
                    continue
                active = (a.get if turn == "RED" else guest)(url, headers=players[turn])["state"]
                action = active["current_playable_actions"][0]
                payload = dict(state_index=active["state_index"], action=action)
                if turn == "RED":
                    a.post(url + "/actions", payload, headers=players[turn])
                else:
                    guest(url + "/actions", payload, headers=players[turn])
                host = a.get(url, headers=players["RED"])
            assert host["state"]["winning_color"], "three-point test did not finish"
            assert (
                guest(url, headers=players["BLUE"])["state"]["winning_color"]
                == host["state"]["winning_color"]
            )
            fresh = a.control("invite", dict(type="classic", code=first["code"], seat="BLUE"))
            token = urlsplit(fresh["links"][0]).fragment
            returned = guest("/studio/redeem", dict(ticket=token))
            assert returned["name"] == "Guest"
            guest("/studio/redeem", dict(ticket=token), expect=422)
            guest(url, headers=players["BLUE"], expect=403)
            assert guest(url, headers=bearer(returned["token"]))["viewer"] == "BLUE"
            print(
                "PASS LAN round",
                attempt + 1,
                "completed",
                host["state"]["state_index"],
                "steps, private seat exchange",
                flush=True,
            )
        finally:
            closed = a.control("share", dict(mode="local"))
            assert not closed["urls"]
        with socket.socket() as probe:
            probe.settimeout(0.7)
            assert probe.connect_ex((ip, guestport)) != 0
    print("PASS three separate LAN cycles closed cleanly", flush=True)


if __name__ == "__main__":
    a = Agent(int(sys.argv[1]))
    if "lan" not in sys.argv:
        local_tests(a, Path(__file__).resolve().parents[1] / "build/qa/legacy", "clean" in sys.argv)
    else:
        lan_tests(a)
