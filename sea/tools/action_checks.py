"""Drive isolated public API test cases from Chrome. No test routes in the game."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import threading
from pathlib import Path
from typing import Any

from waitress import create_server

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from voyage.board import lanes, moves, sites  # noqa:E402
from voyage.bots import choose  # noqa:E402
from voyage.engine import fresh, legal, reduce_action  # noqa:E402
from voyage.forecast import odds  # noqa:E402
from voyage.rooms import Tables  # noqa:E402
from voyage.web import create_app  # noqa:E402


def sample(key: str, svc: Tables) -> dict[str, Any]:
    code, host = svc.create({"name": "澄海", "mode": "friends", "scene": "SC_4ISL", "show": True})
    tokens = [host] + [svc.join(code, s) for s in ("东风", "白昼", "砂砾")]
    r = svc.store.read(code)
    b, g = fresh("SC_4ISL", seed=9294)
    while g["turn"] == 0:
        i = g["actor"]
        a = legal(b, g, i)
        if "town" in a:
            n = max(
                (n for n in a["town"] if b["nodes"][n]["coast"]),
                key=lambda n: b["nodes"][n]["pips"],
            )
            action = {"kind": "town", "at": n}
        else:
            action = {"kind": "ship", "at": a["ship"][0]} if "ship" in a else choose(b, g, i)
        reduce_action(b, g, i, action)
    g.update(active=0, actor=0, phase="main", rolled=True, dice=[3, 5], last=None, seq=0)
    for i, p in enumerate(g["players"]):
        p.update(
            hand=[6, 4, 3, 4, 4] if i == 0 else [2, 1, 2, 1, 1],
            cards=[1, 1, 1, 1, 0] if i == 0 else [0] * 5,
        )
    for k in range(4):
        g["deck"].remove(k)
    g["bank"] = [19 - sum(p["hand"][j] for p in g["players"]) for j in range(5)]
    if key == "gold":
        g.update(phase=key, due=[2, 0, 0, 0], after="main")
    if key == "discard":
        g.update(phase=key, due=[10, 0, 0, 0], after="raid")
    if key == "raid":
        g.update(phase="raid", after="main")
    if key == "move":
        assert moves(b, g, 0)
    if key == "ship":
        assert lanes(b, g, 0, True)
    if key == "town":
        for _ in range(4):
            if sites(b, g, 0):
                break
            seg = next(e for e in lanes(b, g, 0, False))
            g["links"][seg] = 1
    if key == "roll":
        g.update(phase=key, rolled=False, dice=None)
    svc._start(r, board=b, game=g)
    assert odds(b, g) or g["phase"] not in ("main", "roll")
    return dict(code=code, tokens=tokens)


SCENARIO_ACTIONS = {
    "arm": "SC_PIRI",
    "attack": "SC_PIRI",
    "license": "SC_FTRI",
    "deliver": "SC_FTRI",
    "weave": "SC_CLVI",
    "cloth": "SC_CLVI",
    "commission": "SC_WOND",
    "construct": "SC_WOND",
    "explore": "SC_FOG",
    "oasis": "SC_TTD",
}


def special(key: str, svc: Tables) -> dict[str, Any]:
    scene = SCENARIO_ACTIONS[key]
    code, host = svc.create(dict(name="澄海", mode="friends", scene=scene, size="large", show=True))
    tokens = [host] + [svc.join(code, s) for s in ("东风", "白昼", "砂砾")]
    r = svc.store.read(code)
    b, g = fresh(scene, seed=785214, size="large")
    while not g["turn"]:
        i = g["actor"]
        reduce_action(b, g, i, choose(b, g, i))
    g.update(active=0, actor=0, phase="main", rolled=True, dice=[1, 5], last=None, seq=0, turn=88)
    for p in g["players"]:
        p["hand"] = [3, 3, 3, 3, 3]
    g["bank"] = [7] * 5
    p = g["players"][0]
    extra: dict[str, Any] = {}
    if key == "attack":
        p["arms"] = 1
    if key in ("license", "deliver"):
        gift = next(v for v in g["quest"]["gifts"] if v["kind"] == "port")
        gift["owner"] = 0
        p.update(permits=1, contacts=1)
    if key in ("cloth", "weave"):
        g["quest"]["villages"][0]["partners"] = [0]
        p.update(contacts=1, cloth=2)
        if key == "cloth":
            g.update(phase="raid", after="main")
            g["players"][1]["cloth"] = 3
            t = next(t for t, c in enumerate(b["tiles"]) if c["kind"] == "sea" and t != g["pirate"])
            g["links"][b["tiles"][t]["edges"][0]] = -2
            extra.update(tile=t)
    if key in ("commission", "construct"):
        g["houses"][g["houses"].index(1)] = -1
        if key == "construct":
            g["quest"]["claims"][1] = 0
            p.update(project=1, stage=3)
    if key == "explore":
        edge_id = next(
            e
            for e, lane in enumerate(b["edges"])
            if lane["sea"]
            and g["pirate"] not in lane["tiles"]
            and any(b["tiles"][t]["kind"] == "fog" for t in lane["tiles"])
        )
        edge = b["edges"][edge_id]
        # Give the test seat an existing segment next to unexplored water.
        start = next(
            e for e in b["nodes"][edge["a"]]["edges"] if e != edge_id and b["edges"][e]["sea"]
        )
        g["links"][start] = -1
        extra.update(edge=edge_id)
        assert edge_id in legal(b, g, 0)["ship"]
    if key == "oasis":
        site = next(n for n, node in enumerate(b["nodes"]) if node.get("oasis"))
        g["links"][b["nodes"][site]["edges"][0]] = 1
        extra.update(node=site)
        assert site in legal(b, g, 0)["town"]
    if key not in ("cloth", "explore", "oasis"):
        assert key in legal(b, g, 0)
    svc._start(r, board=b, game=g)
    return dict(code=code, tokens=tokens, **extra)


def main() -> None:
    with tempfile.TemporaryDirectory() as home:
        app = create_app(Path(home) / "cases.db", automatic=False)
        svc = app.extensions["tables"]
        data = {
            name: sample(name, svc)
            for name in (
                "ship",
                "road",
                "move",
                "town",
                "city",
                "buy",
                "knight",
                "plenty",
                "monopoly",
                "paths",
                "bank",
                "offer",
                "discard",
                "gold",
                "raid",
                "roll",
            )
        }
        data.update({name: special(name, svc) for name in SCENARIO_ACTIONS})
        server = create_server(app, host="127.0.0.1", port=0, threads=8)
        thread = threading.Thread(target=server.run, daemon=True)
        thread.start()
        try:
            subprocess.run(
                ["node", str(ROOT / "tools" / "voyage_actions.cjs")],
                input=json.dumps(data).encode("ascii"),
                check=True,
                env={**os.environ, "SEA_PORT": str(server.effective_port)},
                timeout=200,
            )
        finally:
            server.close()
            thread.join(timeout=2)
            svc.shutdown()


if __name__ == "__main__":
    main()
