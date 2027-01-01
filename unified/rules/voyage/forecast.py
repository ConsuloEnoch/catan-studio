"""Adapt a maritime board to the frozen four-seat model without exposing hands."""

from __future__ import annotations

import logging
import threading
from functools import lru_cache
from pathlib import Path
from typing import Any

from .board import (
    RESOURCES,
    Chart,
    Game,
    closed_ships,
    ends,
    free_site,
    lanes,
    movable,
    other,
    pips,
    points,
    sites,
)
from .engine import MAX_TURNS, STABLE

MODEL = Path(__file__).resolve().parents[1] / "model"
_LOCK = threading.RLock()


def _player(b: Chart, g: Game, i: int, own: bool) -> dict[str, int]:
    p = g["players"][i]
    prod = dict.fromkeys((*RESOURCES, "gold"), 0)
    lost = upgrade = coasts = 0
    numbers: set[int] = set()
    ports: set[str] = set(p.get("licenses", ()))
    for n, h in enumerate(g["houses"]):
        if abs(h) != i + 1:
            continue
        node = b["nodes"][n]
        if node["port"]:
            ports.add(node["port"])
        if h > 0:
            upgrade = max(upgrade, node["pips"])
        coasts += int(node["coast"])
        for t in node["tiles"]:
            tile = b["tiles"][t]
            if not tile["number"]:
                continue
            rate = pips(tile["number"]) * (1 + (h < 0))
            prod[tile["kind"]] += rate
            if t == g["robber"]:
                lost += rate
            numbers.add(tile["number"])
    ships = [e for e, value in enumerate(g["links"]) if value == -(i + 1)]
    tips = movable(b, g, i)
    frontier = lanes(b, g, i, True, ignore_pirate=True)
    usable = [e for e in frontier if g["pirate"] not in b["edges"][e]["tiles"]]
    current = set(sites(b, g, i))

    def destinations(edges: list[int]) -> set[int]:
        return {
            n for e in edges for n in ends(b["edges"][e]) if n not in current and free_site(b, g, n)
        }

    def abroad(n: int) -> bool:
        return b["nodes"][n]["island"] not in p["land"]

    linked = destinations(usable)
    new = {n for n in linked if abroad(n)}
    second = set()
    for e in usable:
        for n in ends(b["edges"][e]):
            if g["houses"][n]:
                continue
            for adjacent in b["nodes"][n]["edges"]:
                edge = b["edges"][adjacent]
                if (
                    adjacent == e
                    or not edge["sea"]
                    or g["links"][adjacent]
                    or g["pirate"] in edge["tiles"]
                ):
                    continue
                far = other(edge, n)
                if abroad(far) and far not in new and far not in current and free_site(b, g, far):
                    second.add(far)
    row = dict(
        vp=points(g, i),
        special=p["special"],
        towns=g["houses"].count(i + 1),
        cities=g["houses"].count(-(i + 1)),
        roads=g["links"].count(i + 1),
        route=len(p["trail"]),
        road_award=int(g["route"] == i),
        knights=p["knights"],
        army_award=int(g["army"] == i),
        resources=sum(p["hand"]),
        devs=sum(p["cards"]),
        lost_pips=lost,
        numbers=len(numbers),
        port_any=int("any" in ports),
        port_specific=len(ports - {"any"}),
        port_output=sum(prod[k] for k in RESOURCES if k in ports),
        upgrade_pips=upgrade,
        sites=len(current),
        site_pips=max((b["nodes"][n]["pips"] for n in current), default=0),
        road_sites=len(destinations(lanes(b, g, i, False))),
        ships=len(ships),
        closed=len(closed_ships(b, g, i)),
        movable=len(tips),
        frozen=sum(g["pirate"] in b["edges"][e]["tiles"] for e in ships),
        sea_ends=len(usable),
        blocked_ends=len(frontier) - len(usable),
        sea_sites=len(linked),
        islands=len(p["land"]),
        coasts=coasts,
        land_now=sum(abroad(n) for n in current),
        land_one=len(new),
        land_two=len(second),
        gold_pips=prod["gold"],
        move_ready=sum(e not in g["built"] for e in tips)
        if g["phase"] == "main" and g["active"] == i and not g["moved"]
        else 0,
    )
    row.update({f"pips_{k}": prod[k] for k in RESOURCES})
    if own:
        row.update({f"hand_{k}": v for k, v in zip(RESOURCES, p["hand"], strict=True)})
        row.update(
            dict(
                zip(
                    ("dev_knight", "dev_roads", "dev_plenty", "dev_monopoly", "dev_vp"),
                    p["cards"],
                    strict=True,
                )
            )
        )
    return row


def observation(b: Chart, g: Game, viewer: int | None = None) -> dict[str, Any] | None:
    from .quests import visible

    b = visible(b, g)
    if len(g["players"]) != 4 or g["phase"] not in STABLE or not 1 <= g["turn"] <= MAX_TURNS:
        return None
    return dict(
        scenario=g["scene"],
        target=g["target"],
        turn=g["turn"],
        phase=0 if g["phase"] == "roll" else (2 if g["steps"] else 1),
        actor=g["active"],
        deck=len(g["deck"]),
        seats=[_player(b, g, i, i == viewer) for i in range(4)],
    )


@lru_cache(maxsize=1)
def estimator() -> Any:
    try:
        from sea_odds.model import SeaOdds

        return SeaOdds(MODEL)
    except (OSError, ValueError, ImportError, KeyError, RuntimeError):
        logging.exception("Maritime probability model unavailable")
        return None


def odds(b: Chart, g: Game, viewer: int | None = None) -> list[float] | None:
    if g["winner"] is not None:
        return [float(i == g["winner"]) for i in range(len(g["players"]))]
    # Never feed a fictitious fourth player into a calibrated four-seat model.
    # Three seats use the same public VP-share fallback as classic tables.
    if len(g["players"]) == 3:
        if g["phase"] not in STABLE or not g["turn"]:
            return None
        scores = [points(g, j) for j in range(3)]
        total = sum(scores)
        return [n / total for n in scores] if total else [1 / 3] * 3
    if g.get("version", 1) >= 2 and g["phase"] in STABLE and 1 <= g["turn"] <= MAX_TURNS:
        from .voyage_model import current_model

        try:
            with _LOCK:
                current = current_model()
                if current is not None and current.supports(g):
                    return current.estimate(b, g, viewer)
        except Exception:
            logging.exception("Voyage model unavailable")
    if g["scene"] not in ("SC_NSHO", "SC_4ISL") or g.get("size", "medium") != "medium":
        return None
    snapshot = observation(b, g, viewer)
    if snapshot is None:
        return None
    try:
        with _LOCK:
            model = estimator()
            return model.predict(snapshot, viewer=viewer) if model else None
    except Exception:
        logging.exception("Skipped incompatible maritime observation")
        return None
