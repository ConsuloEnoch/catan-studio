"""Scenario mechanics, shared by human turns, bots, saved frames and replay."""

from __future__ import annotations

import math
import random
from typing import Any

from .atlas import SIZES
from .board import RESOURCES, Chart, Game, ends, pips, points

PROJECTS = (
    ("潮声灯塔", "拥有两处海岸建筑", [2, 0, 1, 0, 1]),
    ("山间水渠", "建成一座城市", [0, 2, 0, 1, 1]),
    ("跨海长桥", "商路长度达到 5", [2, 1, 0, 1, 0]),
    ("群星学宫", "拥有两座岛的建筑", [0, 0, 1, 2, 1]),
    ("远洋船坞", "拥有三艘船", [1, 1, 2, 0, 0]),
)
ARM_COST = [0, 0, 1, 0, 1]
DELIVERY_COST = [1, 0, 1, 1, 0]
LOOM_COST = [0, 0, 1, 1, 0]
SPECIAL_ACTIONS = ("license", "arm", "attack", "commission", "construct", "deliver", "weave")
FINAL_ROUND = 120


def final_standings(g: Game) -> int:
    """Bound a fully blocked table, after every seat has had equal turns."""

    def rank(i: int) -> tuple[int, int, int, int]:
        p = g["players"][i]
        mission = 0
        if g["scene"] == "SC_WOND":
            mission = p["stage"]
        elif g["scene"] == "SC_PIRI":
            mission = -p["fort"]
        return (
            mission,
            points(g, i, private=True),
            p.get("cloth", 0),
            -((i - g["first"]) % len(g["players"])),
        )

    return max(range(len(g["players"])), key=rank)


def _fog_update(b: Chart) -> None:
    for n in b["nodes"]:
        touched = [b["tiles"][j] for j in n["tiles"]]
        n["island"] = max(cell["island"] for cell in touched)
        n["pips"] = sum(pips(cell["number"]) for cell in touched)
        n["coast"] = bool(n["island"] and any(t["kind"] == "sea" for t in touched))
    for e in b["edges"]:
        adjacent = [b["tiles"][t] for t in e["tiles"]]
        e["land"] = any(tile["island"] for tile in adjacent)
        e["sea"] = len(adjacent) > 1 and any(tile["kind"] == "sea" for tile in adjacent)


def seal(b: Chart) -> dict[str, Any]:
    """Leave all hidden terrain in the server game, never in the shared chart."""
    hidden = {}
    for j, t in enumerate(b["tiles"]):
        if t.get("fog"):
            hidden[str(j)] = [t["kind"], t["number"], t["island"]]
            t.update(kind="fog", number=0, island=0)
    if hidden:
        _fog_update(b)
    return hidden


def visible(b: Chart, g: Game) -> Chart:
    opened = g.get("quest", {}).get("revealed", {})
    if not opened or b.get("_visible") == len(opened):
        return b
    # Stored boards are immutable. Different frames in a replay can have a
    # different topology, independent from the current head.
    view = {
        **b,
        "_visible": len(opened),
        "tiles": [dict(t) for t in b["tiles"]],
        "nodes": [dict(n) for n in b["nodes"]],
        "edges": [dict(e) for e in b["edges"]],
    }
    for idx, (kind, number, island) in opened.items():
        view["tiles"][int(idx)].update(kind=kind, number=number, island=island)
    _fog_update(view)
    return view


def _post_nodes(b: Chart, amount: int, rng: random.Random) -> list[int]:
    home = [n for n in b["nodes"] if n["island"] == 1]
    x = sum(n["x"] for n in home) / len(home)
    y = sum(n["y"] for n in home) / len(home)
    islands = sorted({n["island"] for n in b["nodes"] if n.get("neutral")})
    result: list[int] = []
    for j in range(amount):
        group = islands[j % len(islands)]
        candidates = []
        for k, n in enumerate(b["nodes"]):
            if n["island"] != group or not n["coast"] or k in result:
                continue
            distance = min(
                (
                    (n["x"] - b["nodes"][a]["x"]) ** 2 * 3 + (n["y"] - b["nodes"][a]["y"]) ** 2
                    for a in result
                    if b["nodes"][a]["island"] == group
                ),
                default=36,
            )
            if not any(not b["edges"][e]["land"] and b["edges"][e]["sea"] for e in n["edges"]):
                continue
            candidates.append(
                (
                    min(distance, 36) * 1.8
                    - math.hypot((x - n["x"]) * 1.73, y - n["y"])
                    + rng.random(),
                    k,
                )
            )
        if not candidates:
            raise ValueError("no available landing")
        result.append(max(candidates)[1])
    return result


def setup(b: Chart, g: Game, rng: random.Random) -> None:
    q = g["quest"] = {}
    rank = SIZES.index(b["size"])
    scene = g["scene"]
    if scene == "SC_FOG":
        g["hidden"] = seal(b)
        q.update(revealed={}, total=len(g["hidden"]))
    if scene == "SC_FTRI":
        amount = 6 + 3 * rank
        gifts = ["seal", "card", "port"] * (amount // 3)
        rng.shuffle(gifts)
        q["gifts"] = [
            dict(n=n, kind=k, owner=None)
            for n, k in zip(_post_nodes(b, amount, rng), gifts, strict=True)
        ]
    if scene == "SC_CLVI":
        count = 6 + rank * 2
        tokens = [5, 8, 9, 4, 6, 10, 3, 11, 5, 9][:count]
        rng.shuffle(tokens)
        q["villages"] = [
            dict(n=n, number=d, left=4 + rank, partners=[])
            for n, d in zip(_post_nodes(b, count, rng), tokens, strict=True)
        ]
    if scene == "SC_PIRI":
        posts = _post_nodes(b, len(g["players"]), rng)
        rng.shuffle(posts)
        q.update(forts=posts, attacked=False)
        # Patrol the coastal waters of the home island. No hidden dice.
        ring = [
            j
            for j, tile in enumerate(b["tiles"])
            if tile["kind"] == "sea" and any(b["nodes"][n]["island"] == 1 for n in tile["nodes"])
        ]
        x = sum(b["tiles"][t]["x"] for t in ring) / len(ring)
        y = sum(b["tiles"][t]["y"] for t in ring) / len(ring)
        ring.sort(key=lambda j: math.atan2(b["tiles"][j]["y"] - y, b["tiles"][j]["x"] - x))
        q["track"] = ring
        g["pirate"] = ring[0]
        g["robber"] = -1
    if scene == "SC_WOND":
        q.update(claims=[None] * len(PROJECTS), built=False)


def can_claim(b: Chart, g: Game, i: int) -> list[bool]:
    own = i + 1
    return [
        sum(1 for n, h in enumerate(g["houses"]) if abs(h) == own and b["nodes"][n]["coast"]) >= 2,
        -own in g["houses"],
        len(g["players"][i]["trail"]) >= 5,
        len(g["players"][i]["land"]) >= 2,
        g["links"].count(-own) >= 3,
    ]


def near_fort(b: Chart, g: Game, i: int) -> bool:
    fort = g["quest"]["forts"][i]
    island = b["nodes"][fort]["island"]
    return any(
        piece == -(i + 1) and any(b["nodes"][n]["island"] == island for n in ends(b["edges"][e]))
        for e, piece in enumerate(g["links"])
    )


def main_actions(b: Chart, g: Game, i: int, menu: dict) -> None:
    p = g["players"][i]
    s = g["scene"]

    def afford(cost: list[int]) -> bool:
        return all(a >= v for a, v in zip(p["hand"], cost, strict=True))

    if s == "SC_FTRI":
        if p["permits"]:
            menu["license"] = [
                j for j, k in enumerate((*RESOURCES, "any")) if k not in p["licenses"]
            ]
        if p["contacts"] and not g["quest"].get("sent") and afford(DELIVERY_COST):
            menu["deliver"] = True
    elif s == "SC_CLVI" and not g["quest"].get("sent") and afford(LOOM_COST):
        choices = [
            k for k, v in enumerate(g["quest"]["villages"]) if i in v["partners"] and v["left"]
        ]
        if choices:
            menu["weave"] = choices
    elif s == "SC_PIRI":
        if g["links"].count(-i - 1) > p["arms"] and afford(ARM_COST):
            menu["arm"] = True
        if p["fort"] and p["arms"] and not g["quest"]["attacked"]:
            menu["attack"] = min(6, 2 + p["arms"] + 2 * near_fort(b, g, i))
    elif s == "SC_WOND":
        if p["project"] is None:
            choices = [
                k
                for k, yes in enumerate(can_claim(b, g, i))
                if yes and g["quest"]["claims"][k] is None
            ]
            if choices:
                menu["commission"] = choices
        elif not g["quest"]["built"] and afford(PROJECTS[p["project"]][2]):
            menu["construct"] = True


def specialist(
    g: Game, i: int, kind: str, at: Any, entry: dict, menu: dict, rng: random.Random
) -> None:
    from .engine import RuleError, transfer

    p = g["players"][i]
    q = g["quest"]
    if kind == "deliver":
        transfer(p["hand"], g["bank"], DELIVERY_COST)
        q["sent"] = True
        p["bonus"] += 1
        p["deliveries"] += 1
    elif kind == "weave":
        if type(at) is not int or at not in menu[kind]:
            raise RuleError("请选择已连通且还有布匹的村庄")
        transfer(p["hand"], g["bank"], LOOM_COST)
        q["sent"] = True
        q["villages"][at]["left"] -= 1
        p["cloth"] += 1
        entry["at"] = at
    elif kind in ("commission", "license"):
        if type(at) is not int or at not in menu[kind]:
            raise RuleError("当前选项不可用")
        entry["at"] = at
        if kind == "license":
            p["licenses"].append((*RESOURCES, "any")[at])
            p["permits"] -= 1
        else:
            p["project"] = at
            q["claims"][at] = i
    elif kind == "construct":
        transfer(p["hand"], g["bank"], PROJECTS[p["project"]][2])
        p["stage"] += 1
        q["built"] = True
        entry.update(at=p["project"], stage=p["stage"])
    elif kind == "arm":
        transfer(p["hand"], g["bank"], ARM_COST)
        p["arms"] += 1
    elif kind == "attack":
        power = menu["attack"]
        die = rng.randint(1, 6)
        q["attacked"] = True
        if die <= power:
            p["fort"] -= 1
            if p["fort"] == 0:
                p["bonus"] += 2
        else:
            _return_card(g, i, rng)
        entry.update(power=power, die=die, hit=die <= power, remaining=p["fort"])


def _return_card(g: Game, i: int, rng: random.Random) -> None:
    hand = g["players"][i]["hand"]
    if sum(hand):
        k = rng.choice([k for k, v in enumerate(hand) for _ in range(v)])
        hand[k] -= 1
        g["bank"][k] += 1
        g["private"][i] = {"lost": k}


def patrol(b: Chart, g: Game, entry: dict, rng: random.Random) -> None:
    lane = g["quest"]["track"]
    steps = min(g["dice"])
    g["pirate"] = lane[(lane.index(g["pirate"]) + steps) % len(lane)]
    tile = b["tiles"][g["pirate"]]
    affected = {abs(g["houses"][n]) - 1 for n in tile["nodes"] if g["houses"][n]}
    affected.update(-g["links"][e] - 1 for e in tile["edges"] if g["links"][e] < 0)
    reports = []
    for j in sorted(affected):
        p = g["players"][j]
        if p["arms"] < steps and sum(p["hand"]):
            _return_card(g, j, rng)
            reports.append([j, -1])
        elif p["arms"] > steps and g["bank"][0] > 0:
            p["hand"][0] += 1
            g["bank"][0] -= 1
            reports.append([j, 1])
    entry["patrol"] = dict(at=g["pirate"], strength=steps, results=reports)


def touched(b: Chart, g: Game, i: int, edge: int, entry: dict) -> None:
    """Reward previously unreached mission targets, including a moved ship."""
    q = g.get("quest", {})
    if not q or not g["turn"]:
        return
    ns = ends(b["edges"][edge])
    p = g["players"][i]
    if g["scene"] == "SC_FOG":
        for t in sorted({t for n in ns for t in b["nodes"][n]["tiles"]}):
            hidden = g["hidden"].pop(str(t), None)
            if not hidden:
                continue
            q["revealed"][str(t)] = hidden
            p["explored"] += 1
            if p["explored"] % 3 == 0:
                p["bonus"] += 1
            kind = hidden[0]
            reward = None
            if kind in RESOURCES or kind == "gold":
                k = RESOURCES.index(kind) if kind in RESOURCES else 4
                if g["bank"][k] > 0:
                    reward = k
                    g["bank"][k] -= 1
                    p["hand"][k] += 1
            entry.setdefault("explored", []).append([t, kind, reward])
    if g["links"][edge] >= 0:
        return
    for gift in q.get("gifts", []):
        if gift["n"] not in ns or gift["owner"] is not None:
            continue
        gift["owner"] = i
        p["contacts"] += 1
        kind = gift["kind"]
        if kind == "card" and g["deck"]:
            card = g["deck"].pop()
            p["cards"][card] += 1
            p["new"][card] += 1
            g["private"][i] = {"draw": card}
        elif kind == "port":
            p["permits"] += 1
        else:
            p["bonus"] += 1
            kind = "seal"
        entry.setdefault("gifts", []).append(kind)
    for v in q.get("villages", []):
        if v["n"] not in ns or i in v["partners"]:
            continue
        v["partners"].append(i)
        p["contacts"] += 1
        if v["left"]:
            v["left"] -= 1
            p["cloth"] += 1
            entry["cloth_link"] = True


def textiles(g: Game, roll: int, entry: dict) -> None:
    count = len(g["players"])
    awards = [0] * count
    for v in g["quest"]["villages"]:
        if v["number"] != roll or not v["left"]:
            continue
        for i in sorted(v["partners"], key=lambda j: (j - g["active"]) % count):
            if not v["left"]:
                break
            g["players"][i]["cloth"] += 1
            v["left"] -= 1
            awards[i] += 1
    if any(awards):
        entry["cloth"] = awards


def _cloth_exhausted(g: Game) -> bool:
    villages = g["quest"]["villages"]
    return sum(v["left"] == 0 for v in villages) * 2 > len(villages)


def winner(g: Game) -> int | None:
    if not g["turn"]:
        return None
    i = int(g["active"])
    current = g["players"][i]
    reached = points(g, i, private=True) >= g["target"]
    if g["scene"] == "SC_CLVI" and _cloth_exhausted(g):
        return max(
            range(len(g["players"])),
            key=lambda j: (
                points(g, j, private=True),
                g["players"][j]["cloth"],
                -((j - i) % len(g["players"])),
            ),
        )
    if g["scene"] == "SC_PIRI" and current["fort"] > 0:
        return None
    if g["scene"] == "SC_WOND":
        if current["stage"] >= 4:
            return i
        if current["stage"] <= max(p["stage"] for j, p in enumerate(g["players"]) if j != i):
            return None
    return i if reached else None


def priority(b: Chart, g: Game, i: int, n: int) -> float:
    """Public incentives for the route policy; no use of unrevealed hex contents."""
    scene = g["scene"]
    node = b["nodes"][n]
    p = g["players"][i]
    q = g.get("quest", {})
    if scene == "SC_FOG":
        return 15 * sum(b["tiles"][t]["kind"] == "fog" for t in node["tiles"])
    if scene == "SC_TTD" and not p.get("oasis"):
        return 22 if node.get("oasis") else 6 if node.get("ridge") else 0
    if scene == "SC_FTRI":
        return 38 if any(v["n"] == n and v["owner"] is None for v in q["gifts"]) else 0
    if scene == "SC_CLVI":
        return (
            42
            if any(v["n"] == n and v["left"] and i not in v["partners"] for v in q["villages"])
            else 0
        )
    if scene == "SC_PIRI" and p["fort"] and node["island"] == b["nodes"][q["forts"][i]]["island"]:
        return 8 if near_fort(b, g, i) else 27
    return 0


def bot_action(b: Chart, g: Game, i: int, a: dict) -> dict | None:
    p = g["players"][i]
    if "deliver" in a and ("town" not in a or points(g, i, private=True) + 1 >= g["target"]):
        return {"kind": "deliver"}
    if "weave" in a and "town" not in a:
        return dict(
            kind="weave", at=min(a["weave"], key=lambda k: g["quest"]["villages"][k]["left"])
        )
    if "license" in a:
        choices = a["license"]
        return dict(
            kind="license", at=5 if 5 in choices else max(choices, key=lambda k: p["hand"][k])
        )
    if "commission" in a:

        def worth(j: int) -> int:
            return sum(min(n, h) for n, h in zip(PROJECTS[j][2], p["hand"], strict=True))

        return dict(kind="commission", at=max(a["commission"], key=worth))
    if "construct" in a:
        return {"kind": "construct"}
    if p.get("fort", 0) and "arm" in a and p["arms"] < 3:
        return {"kind": "arm"}
    if "attack" in a:
        return {"kind": "attack"}
    if "arm" in a and p["arms"] < 2:
        return {"kind": "arm"}
    return None
