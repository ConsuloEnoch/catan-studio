"""Build the sea charts on a shared integer vertex lattice.

Points are (x * sqrt(3)/2, y/2), with a tile radius of one. This avoids
round-off at shared vertices and makes the same graph useful on a phone.
"""

from __future__ import annotations

import random
from collections import Counter, defaultdict
from typing import Any

from .atlas import BASE, HOME, OUTPOSTS, SIZES, deal, geography, harbor_plan
from .atlas import RESOURCES as RESOURCES
from .atlas import SCENES as SCENES

Chart = dict[str, Any]
Game = dict[str, Any]
Point = tuple[int, int]
Edge = tuple[int, int]
CORNERS = ((0, -2), (1, -1), (1, 1), (0, 2), (-1, 1), (-1, -1))
NEIGHBORS = ((2, 0), (-2, 0), (1, 3), (-1, 3), (1, -3), (-1, -3))


def center(col: int, row: int) -> Point:
    return 2 * col + row % 2, 3 * row


def layout(scene: str) -> list[list[Point]]:
    """Cape Bay has a broad home island and three smaller destinations."""
    if scene == "SC_NSHO":
        rows = [
            [
                (col, row)
                for row, start, stop in [(1, 3, 6), (2, 3, 7), (3, 2, 7), (4, 3, 7), (5, 3, 6)]
                for col in range(start, stop)
            ],
            [(0, 2), (0, 3), (0, 4)],
            [(8, 1), (8, 2), (9, 2)],
            [(8, 4), (9, 4), (8, 5)],
        ]
    elif scene == "SC_4ISL":
        rows = [
            [(1, 1), (2, 1), (3, 1), (1, 2), (2, 2), (3, 2)],
            [(6, 1), (7, 1), (6, 2), (7, 2), (8, 2), (7, 0)],
            [(1, 4), (2, 4), (3, 4), (1, 5), (2, 5), (1, 6)],
            [(6, 4), (7, 4), (8, 4), (6, 5), (7, 5)],
        ]
    else:
        raise ValueError("unknown chart")
    return [[center(*p) for p in row] for row in rows]


def _numbers(rng: random.Random, spots: list[Point], group: dict[Point, int]) -> dict[Point, int]:
    # Avoid neighboring 6s and 8s. Every starting island should have at
    # least one strong number. Keep the two extra spots in each cycle fair.
    pool = [
        2,
        3,
        3,
        4,
        4,
        5,
        5,
        6,
        6,
        8,
        8,
        9,
        9,
        10,
        10,
        11,
        11,
        12,
        3,
        4,
        5,
        6,
        8,
        9,
        10,
        11,
        5,
        9,
        4,
    ]
    values = pool[: len(spots)]
    for _ in range(2000):
        rng.shuffle(values)
        result = dict(zip(spots, values, strict=True))
        hot = {p for p, n in result.items() if n in (6, 8)}
        if any((x + dx, y + dy) in hot for x, y in hot for dx, dy in NEIGHBORS):
            continue
        if len(spots) < 25 and len({group[p] for p in hot}) < 4:
            continue
        if len(spots) >= 25 and any(
            not any(v in (5, 6, 8, 9) for p, v in result.items() if group[p] == a)
            for a in range(2, 5)
        ):
            continue
        return result
    raise ValueError("number placement failed")


def _terrain(scene: str, groups: list[list[Point]], rng: random.Random) -> dict[Point, str]:
    result: dict[Point, str] = {}
    if scene == "SC_NSHO":
        home = ["wood"] * 4 + ["clay"] * 3 + ["wool"] * 4 + ["grain"] * 4 + ["ore"] * 3 + ["desert"]
        rng.shuffle(home)
        result.update(zip(groups[0], home, strict=True))
        extra = [*RESOURCES, "wood", "wool", "gold", "gold"]
        while True:
            rng.shuffle(extra)
            if all(len(set(extra[i : i + 3])) == 3 for i in (0, 3, 6)):
                break
        result.update(zip(groups[1] + groups[2] + groups[3], extra, strict=True))
    else:
        for i, spots in enumerate(groups):
            types = list(RESOURCES)
            if len(spots) > 5:
                types.append(("wool", "wood", "desert")[i])
            rng.shuffle(types)
            result.update(zip(spots, types, strict=True))
    return result


def chart(scene: str, seed: int, size: str = "medium") -> Chart:
    if scene not in SCENES or size not in SIZES:
        raise ValueError("unknown scene or size")
    rng = random.Random(seed)
    original = scene in BASE and size == "medium"
    rules: dict[str, Any]
    if original:
        groups, rules = layout(scene), {}
    else:
        groups, rules = geography(scene, size, rng)
    islands = {p: k for k, row in enumerate(groups, 1) for p in row}
    if original:
        types = _terrain(scene, groups, rng)
        numbers = _numbers(rng, [p for p, t in types.items() if t != "desert"], islands)
    else:
        types, numbers = deal(scene, groups, rules, rng)
    points = set(islands)
    for x, y in islands:
        points.update((x + dx, y + dy) for dx, dy in NEIGHBORS)
    points.update(rules.get("mist", []))
    # All seeds for this size expose the same complete outline of the fog
    # belt. The count of surrounding sea hexes must not reveal its land.
    for x, y in rules.get("mist", []):
        points.update((x + dx, y + dy) for dx, dy in NEIGHBORS)
    # Keep the navigable channel continuous between coasts.
    for y in sorted({p[1] for p in points}):
        xs = [x for x, yy in points if yy == y]
        points.update((x, y) for x in range(min(xs), max(xs) + 1, 2))
    tiles: list[dict[str, Any]] = []
    nodes: list[dict[str, Any]] = []
    edges: list[dict[str, Any]] = []
    by_node: dict[Point, int] = {}
    by_edge: dict[Edge, int] = {}
    for idx, (x, y) in enumerate(sorted(points, key=lambda p: (p[1], p[0]))):
        point = (x, y)
        group = islands.get(point, 0)
        ids: list[int] = []
        links: list[int] = []
        for dx, dy in CORNERS:
            key = x + dx, y + dy
            if key not in by_node:
                by_node[key] = len(nodes)
                nodes.append(dict(x=key[0], y=key[1], tiles=[], edges=[], island=0, port=None))
            node = by_node[key]
            ids.append(node)
            item = nodes[node]
            item["tiles"].append(idx)
            if group:
                if item["island"] not in (0, group):
                    raise ValueError("overlapping coast")
                item["island"] = group
        for i, n in enumerate(ids):
            pair = min(n, ids[i - 1]), max(n, ids[i - 1])
            if pair not in by_edge:
                by_edge[pair] = len(edges)
                edges.append(dict(a=pair[0], b=pair[1], tiles=[], land=False, sea=False))
                for v in pair:
                    nodes[v]["edges"].append(by_edge[pair])
            e = by_edge[pair]
            edges[e]["tiles"].append(idx)
            edges[e]["land" if group else "sea"] = True
            links.append(e)
        tiles.append(
            dict(
                x=x,
                y=y,
                kind=types.get(point, "sea"),
                number=numbers.get(point, 0),
                island=group,
                nodes=ids,
                edges=links,
            )
        )
        if point in rules.get("east", ()):
            tiles[-1]["oasis"] = True
            for v in ids:
                nodes[v]["oasis"] = True
        if point in rules.get("ridge", ()):
            tiles[-1]["ridge"] = True
            for v in ids:
                nodes[v]["ridge"] = True
        if point in rules.get("mist", ()):
            tiles[-1]["fog"] = True
        if scene in OUTPOSTS and group > 1:
            tiles[-1]["neutral"] = True
    for edge in edges:
        # An outer boundary without land isn't a playable shipping lane.
        if len(edge["tiles"]) == 1:
            edge["sea"] = False
    candidates = [i for i, e in enumerate(edges) if e["sea"] and e["land"]]
    harbor_types = (
        [*RESOURCES, "any", "any", "any", "any"]
        if original
        else [*RESOURCES] + ["any"] * (2 + SIZES.index(size) * 2)
    )
    rng.shuffle(harbor_types)
    wants = (
        harbor_plan(scene, size, len(groups), rng)
        if not original
        else (
            [1, 2, 3, 4, 1, 1, 1, 1, 1]
            if scene == "SC_NSHO"
            else [1, 2, 3, 4, 1, 2, 3, 4, rng.randrange(1, 5)]
        )
    )
    ports: list[dict[str, Any]] = []
    for _ in range(100):
        ports = []
        used: set[int] = set()
        docks: set[int] = set()
        for group, kind in zip(wants, harbor_types, strict=True):
            options = []
            for e in candidates:
                a, b = ends(edges[e])
                if a in used or b in used or nodes[a]["island"] != group:
                    continue
                sea = next(t for t in edges[e]["tiles"] if tiles[t]["island"] == 0)
                if tiles[sea].get("fog"):
                    continue
                if sea in docks:
                    continue
                # Favor a stretch of coastline separated from other harbors.
                score = min(
                    (
                        (nodes[x]["x"] - nodes[y]["x"]) ** 2 * 3
                        + (nodes[x]["y"] - nodes[y]["y"]) ** 2
                        for x in (a, b)
                        for y in used
                    ),
                    default=1,
                )
                options.append((score * rng.uniform(0.7, 1.3), e, sea))
            if not options:
                break
            _, e, sea = max(options)
            used.update(ends(edges[e]))
            docks.add(sea)
            ports.append(dict(edge=e, kind=kind, tile=sea))
        if len(ports) == len(wants):
            break
    if len(ports) != len(wants):
        raise ValueError("harbor placement failed")
    for harbor in ports:
        for v in ends(edges[harbor["edge"]]):
            nodes[v]["port"] = harbor["kind"]
    for ni in nodes:
        ni["coast"] = bool(ni["island"] and any(not tiles[t]["island"] for t in ni["tiles"]))
        ni["pips"] = sum(pips(tiles[t]["number"]) for t in ni["tiles"])
        if scene in OUTPOSTS and ni["island"] > 1:
            ni["neutral"] = True
    return dict(scene=scene, size=size, tiles=tiles, nodes=nodes, edges=edges, ports=ports)


def pips(number: int) -> int:
    return 6 - abs(number - 7) if number else 0


def ends(edge: dict[str, Any]) -> Edge:
    return edge["a"], edge["b"]


def other(edge: dict[str, Any], n: int) -> int:
    return int(edge["a"] + edge["b"] - n)


def free_site(b: Chart, g: Game, n: int) -> bool:
    info = b["nodes"][n]
    return bool(
        info["island"]
        and not info.get("neutral")
        and not g["houses"][n]
        and not any(g["houses"][other(b["edges"][e], n)] for e in info["edges"])
    )


def sites(b: Chart, g: Game, i: int, *, opening: bool = False) -> list[int]:
    if not opening:
        adjacent = {
            v for e, k in enumerate(g["links"]) if abs(k) == i + 1 for v in ends(b["edges"][e])
        }
        return [n for n in sorted(adjacent) if free_site(b, g, n)]
    return [
        n
        for n, node in enumerate(b["nodes"])
        if free_site(b, g, n)
        and (
            (
                (b["scene"] not in HOME or node["island"] == 1)
                and (b["scene"] != "SC_TTD" or (not node.get("oasis") and not node.get("ridge")))
                and (b["scene"] != "SC_FOG" or node["island"] <= 2)
                and (
                    b["scene"] != "SC_PIRI"
                    or g["players"][i]["land"]
                    or (
                        node["coast"]
                        and any(
                            b["edges"][k]["sea"] and g["pirate"] not in b["edges"][k]["tiles"]
                            for k in node["edges"]
                        )
                    )
                )
            )
            if opening
            else any(abs(g["links"][e]) == i + 1 for e in node["edges"])
        )
    ]


def lanes(
    b: Chart,
    g: Game,
    i: int,
    ship: bool,
    *,
    start: int | None = None,
    removing: int | None = None,
    ignore_pirate: bool = False,
) -> list[int]:
    """Positive pieces are roads, negative ones ships. Join kinds only at home."""
    kind = "sea" if ship else "land"
    piece = -(i + 1) if ship else i + 1
    if start is not None:
        frontier = [start]
    else:
        frontier = [n for n, h in enumerate(g["houses"]) if abs(h) == i + 1]
        frontier.extend(
            n
            for k, v in enumerate(g["links"])
            if v == piece and k != removing
            for n in ends(b["edges"][k])
            if not g["houses"][n]
        )
    options = []
    for e in sorted({k for v in frontier for k in b["nodes"][v]["edges"]}):
        edge = b["edges"][e]
        if g["links"][e] or not edge[kind]:
            continue
        if ship and not ignore_pirate and g["pirate"] in edge["tiles"]:
            continue
        options.append(e)
    return options


def closed_ships(b: Chart, g: Game, i: int) -> set[int]:
    """Union of simple shipping paths connecting different own buildings."""
    closed: set[int] = set()
    endpoints = {v["n"] for v in g.get("quest", {}).get("villages", []) if i in v["partners"]}

    def visit(n: int, origin: int, visited: set[int], path: set[int]) -> None:
        if n != origin and (abs(g["houses"][n]) == i + 1 or n in endpoints):
            closed.update(path)
            return
        for e in b["nodes"][n]["edges"]:
            if g["links"][e] != -(i + 1):
                continue
            end = other(b["edges"][e], n)
            if end not in visited:
                visit(end, origin, visited | {end}, path | {e})

    for n, h in enumerate(g["houses"]):
        if abs(h) == i + 1:
            visit(n, n, {n}, set())
    return closed


def movable(b: Chart, g: Game, i: int) -> list[int]:
    fixed = closed_ships(b, g, i)
    return [
        e
        for e, link in enumerate(g["links"])
        if link == -(i + 1)
        and e not in fixed
        and g["pirate"] not in b["edges"][e]["tiles"]
        and any(
            abs(g["houses"][n]) != i + 1
            and not any(k != e and g["links"][k] == link for k in b["nodes"][n]["edges"])
            for n in ends(b["edges"][e])
        )
    ]


def moves(b: Chart, g: Game, i: int) -> dict[int, list[int]]:
    if g["moved"] or g["active"] != i or g["phase"] != "main":
        return {}
    return {
        e: options
        for e in movable(b, g, i)
        if e not in g["built"] and (options := lanes(b, g, i, True, removing=e))
    }


def longest(b: Chart, g: Game, i: int) -> list[int]:
    """Studio's edge-simple trail, split by transport at unbuilt junctions."""
    graph: dict[int, list[tuple[int, int]]] = defaultdict(list)
    for e, v in enumerate(g["links"]):
        if abs(v) == i + 1:
            a, bn = ends(b["edges"][e])
            graph[a].append((e, bn))
            graph[bn].append((e, a))
    best: list[int] = []
    path: list[int] = []

    def visit(n: int, mask: int, mode: int) -> None:
        nonlocal best
        if len(path) > len(best):
            best = path.copy()
        owner = abs(g["houses"][n])
        if path and owner not in (0, i + 1):
            return
        for e, w in graph[n]:
            if mask & (1 << e):
                continue
            piece = g["links"][e]
            if not owner and mode and mode != piece:
                continue
            path.append(e)
            visit(w, mask | (1 << e), piece)
            path.pop()

    for n in graph:
        visit(n, 0, 0)
    return best


def title(values: list[int], prior: int | None, min_value: int) -> int | None:
    high = max(values)
    if high < min_value:
        return None
    if prior is not None and values[prior] == high:
        return prior
    return values.index(high) if values.count(high) == 1 else None


def recalc(b: Chart, g: Game) -> None:
    for i, player in enumerate(g["players"]):
        player["trail"] = longest(b, g, i)
    g["route"] = title([len(p["trail"]) for p in g["players"]], g["route"], 5)
    g["army"] = title([p["knights"] for p in g["players"]], g["army"], 3)
    if g["scene"] in ("SC_CLVI", "SC_PIRI"):
        g["route"] = None
    if g["scene"] == "SC_PIRI":
        g["army"] = None


def points(g: Game, i: int, *, private: bool = False) -> int:
    houses: Counter[int] = Counter(g["houses"])
    return int(
        houses[i + 1]
        + 2 * houses[-(i + 1)]
        + g["players"][i]["special"]
        + g["players"][i].get("bonus", 0)
        + g["players"][i].get("cloth", 0) // 2
        + 2 * (g["route"] == i)
        + 2 * (g["army"] == i)
        + (g["players"][i]["cards"][4] if private else 0)
    )


def rates(b: Chart, g: Game, i: int) -> list[int]:
    ports = {b["nodes"][n]["port"] for n, h in enumerate(g["houses"]) if abs(h) == i + 1}
    ports.update(g["players"][i].get("licenses", []))
    return [2 if k in ports else 3 if "any" in ports else 4 for k in RESOURCES]
