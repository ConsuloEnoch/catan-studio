"""Procedural geography and public metadata for the nine four-seat voyages."""

from __future__ import annotations

import random
from typing import Any

Point = tuple[int, int]
SIZES = ("small", "medium", "large")
SCENES = {
    "SC_NSHO": 13,
    "SC_4ISL": 12,
    "SC_FOG": 12,
    "SC_TTD": 14,
    "SC_FTRI": 13,
    "SC_CLVI": 14,
    "SC_PIRI": 10,
    "SC_WOND": 10,
    "SC_NEW": 12,
}
BASE = ("SC_NSHO", "SC_4ISL")
OUTPOSTS = ("SC_FTRI", "SC_CLVI", "SC_PIRI")
HOME = ("SC_NSHO", "SC_TTD", "SC_WOND", *OUTPOSTS)
RESOURCES = ("wood", "clay", "wool", "grain", "ore")
DIRECTIONS = ((2, 0), (-2, 0), (1, 3), (-1, 3), (1, -3), (-1, -3))


def center(col: int, row: int) -> Point:
    return 2 * col + row % 2, 3 * row


def _patch(rng: random.Random, x: int, y: int, w: int, h: int, n: int) -> list[Point]:
    """Grow connected islands without closing the intervening channels."""
    pool = {center(i, j) for i in range(x, x + w) for j in range(y, y + h)}
    start = center(x + w // 2, y + h // 2)
    result = [start]
    pool.remove(start)
    while len(result) < n:
        weights = {
            p: sum((p[0] + dx, p[1] + dy) in result for dx, dy in DIRECTIONS) for p in sorted(pool)
        }
        point = max((v + rng.random() * 1.75, p) for p, v in weights.items() if v)[1]
        pool.remove(point)
        result.append(point)
    return sorted(result)


def geography(
    scene: str, size: str, rng: random.Random
) -> tuple[list[list[Point]], dict[str, Any]]:
    rank = SIZES.index(size)
    rules: dict[str, Any] = {}

    def chunk(x: int, y: int, w: int, h: int, n: int) -> list[Point]:
        return _patch(rng, x, y, w, h, n)

    if scene in ("SC_4ISL", "SC_NEW"):
        w = 3 + rank
        h = 2 + rank
        if scene == "SC_NEW":
            # An editable chart key controls island outlines, inlets and harbors.
            n = (5, 7, 10)[rank]
            w += 1
            h += 1
            xs = [0, w + 1]
            ys = [0, h + 1]
            groups = [chunk(x, y, w, h, n + rng.randint(0, 1)) for y in ys for x in xs]
            if rng.randrange(2):
                groups.append([center(w, h)])
                if any(
                    (center(w, h)[0] + dx, center(w, h)[1] + dy) in p
                    for p in groups[:-1]
                    for dx, dy in DIRECTIONS
                ):
                    groups.pop()
            return groups, rules
        return [chunk(x, y, w, h, (4, 6, 8)[rank]) for y in (1, h + 2) for x in (1, w + 2)], rules
    if scene == "SC_FOG":
        w, h = 3 + rank, 4 + rank
        mist = 2 + rank
        m = w + 1
        a = chunk(0, 0, w, h, (8, 11, 15)[rank])
        b = chunk(m + mist + 1, 0, w, h, (8, 11, 15)[rank])
        field = [center(x, y) for x in range(m, m + mist) for y in range(h)]
        rules["mist"] = field
        mid = chunk(m, 0, mist, h, (5, 8, 12)[rank])
        return [a, b, mid], rules
    if scene == "SC_TTD":
        width = 4 + rank
        h = 4 + int(rank == 2)
        # Continuous dry ridge splits the old ports from the fertile east.
        west = [center(x, y) for x in range(width) for y in range(h)]
        ridge = [center(width, y) for y in range(h)]
        oasis = [
            center(x, y) for x in range(width + 1, width + 2 + int(rank > 0)) for y in range(h)
        ]
        rules.update(ridge=ridge, east=oasis)
        return [
            west + ridge + oasis,
            chunk(-3, 0, 2, 2, 2 + rank),
            chunk(-3, 3, 2, 2, 2 + rank),
        ], rules
    width = 4 + rank
    height = 4 + rank
    n = (15, 19, 25)[rank]
    if scene == "SC_FTRI":
        n += rank
    if scene == "SC_WOND":
        n += 1
    home = chunk(1, 1, width, height, n)
    east = width + 2
    side = 2 + rank
    if scene == "SC_PIRI":
        return [
            home,
            chunk(-2, 0, 2, 2, side),
            chunk(east, 0, 2, 2, side),
            chunk(-2, height - 1, 2, 2, side),
            chunk(east, height - 1, 2, 2, side),
        ], rules
    if scene == "SC_WOND":
        return [home, chunk(-2, 1, 2, 3, side + 1), chunk(east, height - 2, 2, 3, side + 1)], rules
    if scene == "SC_CLVI":
        return [
            home,
            chunk(-2, 1, 2, height, 4 + rank * 2),
            chunk(east, 1, 2, height, 4 + rank * 2),
        ], rules
    if scene == "SC_FTRI":
        return [
            home,
            chunk(-2, height // 2, 2, 3, side + 1),
            chunk(east, 0, 2, 2, side),
            chunk(east, height - 1, 2, 2, side),
        ], rules
    return [
        home,
        chunk(-2, height // 2, 2, 3, side),
        chunk(east, 0, 2, 2, side),
        chunk(east, height - 1, 2, 2, side),
    ], rules


def deal(
    scene: str, groups: list[list[Point]], rules: dict[str, Any], rng: random.Random
) -> tuple[dict[Point, str], dict[Point, int]]:
    kinds: dict[Point, str] = {}
    deck = list(RESOURCES)
    rng.shuffle(deck)
    for k, spots in enumerate(groups, 1):
        order = list(spots)
        rng.shuffle(order)
        cards = (deck * ((len(order) + 4) // 5))[: len(order)]
        rng.shuffle(cards)
        if k == 1 and scene != "SC_TTD":
            cards[-1] = "desert"
        if (
            (scene == "SC_NSHO" and k > 1)
            or (scene == "SC_FOG" and k == 3)
            or (scene in ("SC_WOND", "SC_NEW") and k > 1 and k % 2 == 0)
        ):
            cards[-1] = "gold"
        if scene in ("SC_CLVI", "SC_FTRI", "SC_PIRI") and k > 1:
            cards = ["desert"] * len(order)
        kinds.update(zip(order, cards, strict=True))
        deck = deck[1:] + deck[:1]
    if scene == "SC_TTD":
        for pt in rules["ridge"]:
            kinds[pt] = "desert"
        kinds[rng.choice(rules["east"])] = "gold"
        # The starting half must supply every building material.
        pool = [p for p in groups[0] if p not in rules["east"] and p not in rules["ridge"]]
        rng.shuffle(pool)
        for p, resource in zip(pool, RESOURCES, strict=False):
            kinds[p] = resource
    values: dict[Point, int] = {}
    high: set[Point] = set()
    spots = [p for p, t in kinds.items() if t != "desert"]
    rng.shuffle(spots)
    order = [
        p
        for group in groups
        if (active := [p for p in group if kinds[p] != "desert"])
        for p in [rng.choice(active)]
    ] + spots
    for p in order:
        if len(high) >= max(4, round(len(spots) * 0.22)):
            break
        if not any((p[0] + dx, p[1] + dy) in high for dx, dy in DIRECTIONS):
            high.add(p)
    low = [2, 3, 3, 4, 4, 5, 5, 9, 9, 10, 10, 11, 11, 12] * 5
    rng.shuffle(low)
    hots = [6, 8] * 12
    for p in spots:
        values[p] = hots.pop() if p in high else low.pop()
    return kinds, values


def harbor_plan(scene: str, size: str, groups: int, rng: random.Random) -> list[int]:
    count = (7, 9, 11)[SIZES.index(size)]
    if scene in OUTPOSTS:
        return [1] * count
    if scene == "SC_FOG":
        return [1 + i % 2 for i in range(count)]
    if scene in HOME:
        return list(range(1, groups + 1)) + [1] * (count - groups)
    numbers = list(range(1, min(groups, 4) + 1))
    rng.shuffle(numbers)
    return [numbers[i % len(numbers)] for i in range(count)]
