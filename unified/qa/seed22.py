"""Seed private, disposable *test* positions for exercising midgame controls.

The only permitted destination is the QA profile below build/qa. Never runs in
the application. All test credentials stay in the excluded build folder.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

BASE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BASE / "build/app"))
from catan_coach.engine.rooms import _load
from voyage.bots import choose
from voyage.engine import fresh, legal
from voyage.rooms import COLORS

from host.main import Studio

QA = BASE / "build/qa"
NAMES = ["清江", "山岚", "暮帆"]


def seed(studio, sea, seconds=0):
    c = (studio.sea if sea else studio.classic).test_client()
    first = c.post(
        "/api/rooms",
        json=dict(name=NAMES[0], capacity=3, scene="SC_4ISL", think_seconds=seconds, show=True),
    ).get_json()
    code = first["code"]
    url = "/api/rooms/" + code
    tokens = [first["token"]]
    for name in NAMES[1:]:
        v = c.post(url + "/join", json={"name": name}).get_json()
        tokens.append(v["token"])
    if sea:
        service = studio.sea.extensions["tables"]
        r = service.store.read(code)
        b, g = fresh("SC_4ISL", 3, seed=61, size="medium")
        service._start(r, board=b, game=g)
        while not g["turn"]:
            i = g["actor"]
            a = choose(b, g, i)
            if g["phase"] == "open_link" and legal(b, g, i).get("ship"):
                a = dict(kind="ship", at=legal(b, g, i)["ship"][0])
            service._play(r, i, a)
        i = g["actor"]
        while g["phase"] != "main":
            j = g["actor"]
            service._play(r, j, choose(b, g, j))
        for j, p in enumerate(g["players"]):
            p["hand"] = [10, 5, 5, 5, 8] if j == i else [2, 2, 2, 2, 2]
            if j == i:
                p["cards"] = [1, 1, 1, 1, 0]
                for k in range(4):
                    g["deck"].remove(k)
        g["bank"] = [19 - sum(p["hand"][k] for p in g["players"]) for k in range(5)]
        # Keep frame and room in sync with the next legal move.
        service._play(r, i, {"kind": "city", "at": legal(b, g, i)["city"][0]})
        assert legal(b, g, i)["knight"] and legal(b, g, i)["bank"]
    else:
        result = c.post(
            url + "/start",
            headers={"Authorization": "Bearer " + tokens[0]},
            json={"revision": v["revision"]},
        )
        assert result.status_code == 200
        with studio.classic.app_context():
            table = _load(code)
            game = table.game()
            while game.state.is_initial_build_phase:
                game.execute(game.playable_actions[0])
            s = game.state
            i = COLORS.index(s.current_color().value)
            for j, color in enumerate(s.colors):
                key = "P" + str(j) + "_"
                active = color == s.current_color()
                if active:
                    s.player_state[key + "HAS_ROLLED"] = True
                    for dev in ("KNIGHT", "MONOPOLY", "ROAD_BUILDING", "YEAR_OF_PLENTY"):
                        s.player_state[key + dev + "_IN_HAND"] = 1
                        s.player_state[key + dev + "_OWNED_AT_START"] = True
                        s.development_listdeck.remove(dev)
                for n, res in enumerate(["WOOD", "BRICK", "SHEEP", "WHEAT", "ORE"]):
                    field = key + res + "_IN_HAND"
                    val = [10, 5, 5, 5, 8][n] if active else 2
                    s.resource_freqdeck[n] += s.player_state[field] - val
                    s.player_state[field] = val
            table.save(game)
    return dict(
        sea=sea,
        url=("/sea" if sea else "") + url,
        keys=tokens,
        index=i,
        token=tokens[i],
        seatKey=("sea1:seat:" if sea else "catan-studio.seat.") + code,
        route=("/sea/room/" if sea else "/rooms/") + code,
    )


def make(data: Path):
    assert data.resolve().is_relative_to((BASE / "build").resolve())
    studio = Studio(data, BASE, 0)
    try:
        rows = {
            name: seed(studio, sea, seconds)
            for name, sea, seconds in [
                ("sea", True, 0),
                ("classic", False, 0),
                ("pirate", True, 0),
                ("chat", True, 0),
                ("chatClassic", False, 0),
                ("timedSea", True, 120),
                ("timedClassic", False, 120),
                ("reduced", True, 0),
                ("vessels", True, 0),
                ("rules", True, 0),
                ("classicRules", False, 0),
            ]
        }
        for move in ("paths", "monopoly", "plenty"):
            for sea in (True, False):
                rows[("sea-" if sea else "classic-") + move] = seed(studio, sea)
        (QA / "ui-fixtures.json").write_text(json.dumps(rows), encoding="utf-8")
        print("Seeded", len(rows), "three-seat rooms in the isolated QA profile")
    finally:
        studio.shutdown()


if __name__ == "__main__":
    make(QA / "sandbox22")
