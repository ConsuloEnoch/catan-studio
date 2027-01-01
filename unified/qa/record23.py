"""Record live gameplay with deliberately seeded hands on a private local profile."""

import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root / "qa"))
from art23 import QA, make_tables
from art_release23 import server
from seed22 import Studio, seed
from voyage.board import ends
from voyage.bots import choose
from voyage.engine import fresh, legal


def prepare(b, g, play):
    mist = [t for t in b["tiles"] if t["kind"] == "fog"]

    def proximity(n):
        p = b["nodes"][n]
        return min(3 * (t["x"] - p["x"]) ** 2 + (t["y"] - p["y"]) ** 2 for t in mist)

    def closeness(e):
        return sum(proximity(n) for n in ends(b["edges"][e]))

    while g["phase"] in ("open_town", "open_link"):
        i = g["actor"]
        m = legal(b, g, i)
        if "town" in m:
            coast = [n for n in m["town"] if b["nodes"][n]["coast"]]
            a = {
                "kind": "town",
                "at": min(coast, key=lambda n: (proximity(n), -b["nodes"][n]["pips"])),
            }
        elif "ship" in m:
            a = {"kind": "ship", "at": min(m["ship"], key=closeness)}
        else:
            a = choose(b, g, i)
        play(i, a)
    for p in g["players"]:
        p["hand"] = [2, 0, 2, 0, 0]
    g["bank"] = [19 - sum(p["hand"][k] for p in g["players"]) for k in range(5)]
    for _ in range(40):
        i = g["actor"]
        if g["phase"] == "main":
            candidates = []
            for edge in legal(b, g, i).get("ship", []):
                tiles = {
                    t
                    for n in ends(b["edges"][edge])
                    for t in b["nodes"][n]["tiles"]
                    if str(t) in g["hidden"]
                }
                if tiles:
                    candidates.append((len(tiles), edge))
            if candidates:
                return max(candidates)[1]
        play(i, choose(b, g, i))
    raise ValueError("No fog target")


def fog(t):
    board, game = fresh("SC_FOG", 3, seed=67, size="medium")
    code, host = t.create(
        dict(name="清江", mode="friends", capacity=3, scene="SC_FOG", size="medium", show=True)
    )
    keys = [host, t.join(code, "山岚"), t.join(code, "暮帆")]
    room = t.store.read(code)
    t._start(room, board=board, game=game)
    edge = prepare(board, game, lambda i, a: t._play(room, i, a))
    return dict(
        route="/sea/room/" + code,
        seatKey="sea1:seat:" + code,
        token=keys[game["actor"]],
        edge=edge,
        sea=True,
    )


with tempfile.TemporaryDirectory(dir=QA) as path:
    saves = Path(path) / "saves"
    fixtures = Path(path) / "record.json"
    make_tables(saves, fixtures)
    scenes = json.loads(fixtures.read_bytes())
    for entry in scenes.values():
        entry.update(seatKey=entry["storage"], sea=True, quiet=True)
    studio = Studio(saves, root, 0)
    try:
        scenes["move"] = seed(studio, True)
        scenes["reveal"] = fog(studio.sea.extensions["tables"])
    finally:
        studio.shutdown()
    fixtures.write_text(json.dumps(scenes), encoding="utf-8")
    exe = root / (
        "build/candidate/CatanStudio.exe"
        if "--candidate" in sys.argv
        else "release/CatanStudio.exe"
    )
    with server(exe, "2.3.0", path) as host:
        subprocess.run(
            ["node", "qa/clip23.cjs", str(host.port), "demo23"],
            cwd=root,
            timeout=300,
            check=True,
            env={**os.environ, "ART_FIXTURES": str(fixtures)},
        )
