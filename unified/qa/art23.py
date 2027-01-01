"""Populate an isolated maritime QA profile with ordinary legal moves."""

from __future__ import annotations

import json
import sys
from pathlib import Path

BASE = Path(__file__).resolve().parents[1]
QA = BASE / "build/qa"
sys.path.insert(0, str(BASE / "build/app"))
from voyage.bots import choose
from voyage.engine import SCENES, fresh, legal
from voyage.rooms import Tables


def make_tables(directory: Path, index: Path = QA / "art-rooms.json"):
    if not all(p.resolve().is_relative_to(QA.resolve()) for p in (directory, index)):
        raise ValueError("Use an isolated QA profile")
    service = Tables(directory / "voyage/voyage.sqlite3", automatic=False)
    data = {}
    try:
        for chart, scene in enumerate(SCENES):
            count = 4 if scene not in ("SC_TTD", "SC_WOND") else 3
            seed = 71 + chart * 22
            size = "medium"
            b, g = fresh(scene, count, seed=seed, size=size)
            code, host = service.create(
                dict(
                    name="清江",
                    mode="friends",
                    capacity=count,
                    scene=scene,
                    size=size,
                    show=True,
                    chart_key=g.get("chart_key"),
                )
            )
            keys = [host, *[service.join(code, n) for n in ["山岚", "暮帆", "白露"][: count - 1]]]
            room = service.store.read(code)
            service._start(room, board=b, game=g)
            while not g["turn"] or g["phase"] != "main":
                i = g["actor"]
                menu = legal(b, g, i)
                move = choose(b, g, i)
                if g["phase"] == "open_town" and -(i + 1) not in g["links"]:
                    coast = [n for n in menu["town"] if b["nodes"][n]["coast"]]
                    if coast:
                        move = dict(kind="town", at=max(coast, key=lambda n: b["nodes"][n]["pips"]))
                if g["phase"] == "open_link" and -(i + 1) not in g["links"] and "ship" in menu:
                    move = dict(kind="ship", at=menu["ship"][0])
                service._play(room, i, move)
                assert g["seq"] < 50
            data[scene] = dict(
                route="/sea/room/" + code,
                storage="sea1:seat:" + code,
                code=code,
                token=keys[g["actor"]],
                count=count,
                seq=g["seq"],
                ports=len(b["ports"]),
                ships=sum(link < 0 for link in g["links"]),
                tags=g["quest"].get("total"),
            )
            print(scene, count, "seats", data[scene]["ships"], "ships, turn", g["turn"], flush=True)
        index.write_text(json.dumps(data), encoding="utf-8")
    finally:
        service.shutdown()


if __name__ == "__main__":
    make_tables(QA / "artplay23")
