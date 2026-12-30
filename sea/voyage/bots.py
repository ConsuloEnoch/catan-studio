"""Seat policies and optional private turn hints, never used to validate a move."""

from __future__ import annotations

import random
from collections import deque
from copy import deepcopy
from typing import Any

from . import quests
from .atlas import OUTPOSTS
from .board import RESOURCES, Chart, Game, ends, free_site, other, points, sites
from .engine import COSTS, covers, legal, reduce_action

Action = dict[str, Any]
LEVELS = ("cadet", "sailor", "captain")


def _site(b: Chart, g: Game, i: int, n: int, first: bool = False) -> float:
    node = b["nodes"][n]
    owned = {
        b["tiles"][t]["kind"]
        for k, h in enumerate(g["houses"])
        if abs(h) == i + 1
        for t in b["nodes"][k]["tiles"]
    }
    kinds = {b["tiles"][t]["kind"] for t in node["tiles"]} - {"desert", "sea", "fog"}
    coast = 2.0 if node["coast"] and first and g["scene"] == "SC_NSHO" else 0.5
    if first and node["coast"] and g["scene"] in (*OUTPOSTS, "SC_FOG", "SC_WOND"):
        coast += 5 if not g["players"][i]["land"] else 2
    bonus = 0 if first or node["island"] in g["players"][i]["land"] else 21
    return float(
        node["pips"]
        + len(kinds - owned) * 1.8
        + bonus
        + (0 if first else quests.priority(b, g, i, n))
        + coast
        + 2 * bool(node["port"])
        + 3 * ("gold" in kinds)
    )


def _link(b: Chart, g: Game, i: int, e: int, ship: bool, here: set[int]) -> float:
    """Look two links past each frontier for genuinely reachable building sites."""
    p = g["players"][i]
    score = 0.0
    kind = "sea" if ship else "land"
    todo = [(n, 0) for n in ends(b["edges"][e])]
    visited = set()
    while todo:
        n, d = todo.pop(0)
        if n in visited or g["houses"][n]:
            continue
        visited.add(n)
        node = b["nodes"][n]
        if g["scene"] not in ("SC_NSHO", "SC_4ISL", "SC_NEW"):
            score = max(score, quests.priority(b, g, i, n) * (1, 0.75, 0.5)[d])
        if n not in here and free_site(b, g, n):
            bonus = 0 if node["island"] in p["land"] else 17
            score = max(
                score,
                float(node["pips"] + bonus + 5 + 1.5 * bool(node["port"])) * (1, 0.64, 0.37)[d],
            )
        if d >= 2:
            continue
        for k in node["edges"]:
            edge = b["edges"][k]
            if k == e or not edge[kind] or g["links"][k] or (ship and g["pirate"] in edge["tiles"]):
                continue
            todo.append((other(edge, n), d + 1))
    longest = set(p["trail"])
    if any(k in longest for n in ends(b["edges"][e]) for k in b["nodes"][n]["edges"]):
        score += 2
    return score + (0.9 if ship else 0.0)


def _goals(b: Chart, g: Game, i: int) -> list[str]:
    own = g["houses"].count(i + 1)
    # At the village limit a city releases a piece. When the development
    # deck is empty, preserve the grain and ore even between exchanges.
    if own == 5 and not g["deck"] and g["houses"].count(-(i + 1)) < 4:
        return ["city"]
    goals = []
    if own < 5 and sites(b, g, i):
        goals.append("town")
    if own and g["houses"].count(-(i + 1)) < 4:
        goals.append("city")
    if g["deck"]:
        goals.append("buy")
    if any(abs(h) == i + 1 and b["nodes"][n]["coast"] for n, h in enumerate(g["houses"])):
        goals.append("ship")
    goals.append("road")
    return goals


def _gap(hand: list[int], cost: list[int]) -> int:
    return sum(max(c - h, 0) for h, c in zip(hand, cost, strict=True))


def _hand_value(hand: list[int], goals: list[str]) -> float:
    return (
        max(
            4 * (1 - _gap(hand, COSTS[k]) / sum(COSTS[k]))
            + 2 / (1 + j)
            + 2 * covers(hand, COSTS[k])
            for j, k in enumerate(goals)
        )
        + sum(hand) * 0.22
    )


def _pick(b: Chart, g: Game, i: int, count: int, discard: bool) -> list[int]:
    hand = list(g["players"][i]["hand"])
    chosen = [0] * 5
    goals = _goals(b, g, i)
    for _ in range(count):
        options = []
        for r in range(5):
            if (discard and not hand[r]) or (not discard and chosen[r] >= g["bank"][r]):
                continue
            change = -1 if discard else 1
            hand[r] += change
            value = _hand_value(hand, goals) - 0.12 * sum(q * q for q in hand)
            hand[r] -= change
            options.append((value, r))
        r = max(options)[1]
        chosen[r] += 1
        hand[r] += -1 if discard else 1
    return chosen


def _trade(b: Chart, g: Game, i: int, rng: random.Random) -> Action:
    d = g["trade"]
    hand = g["players"][i]["hand"]
    if i == g["active"]:
        accepted = [j for j, answer in enumerate(d["replies"]) if answer == 1]
        return (
            dict(kind="confirm", target=min(accepted, key=lambda k: points(g, k)))
            if accepted
            else dict(kind="cancel")
        )
    if covers(hand, d["take"]):
        after = [n + d["give"][j] - d["take"][j] for j, n in enumerate(hand)]
        goals = _goals(b, g, i)
        if _hand_value(after, goals) + rng.uniform(-0.25, 0.25) > _hand_value(hand, goals):
            return {"kind": "accept"}
    return {"kind": "decline"}


def _swap(b: Chart, g: Game, i: int, a: Action, rng: random.Random) -> Action | None:
    hand = g["players"][i]["hand"]
    for goal in _goals(b, g, i):
        cost = COSTS[goal]
        gap = _gap(hand, cost)
        stalled = goal == "city" and g["houses"].count(i + 1) == 5
        if gap == 0 or (gap != 1 and not stalled):
            continue
        deficits = [j for j in range(5) if hand[j] < cost[j]]
        want = max(deficits, key=lambda j: (g["bank"][j] > 0, cost[j] - hand[j]))
        surplus = [hand[j] - cost[j] for j in range(5)]
        ask = [int(j == want) for j in range(5)]
        if "bank" in a and g["bank"][want]:
            choices = [j for j, r in enumerate(a["bank"]) if surplus[j] >= r]
            if choices:
                source = min(choices, key=lambda k: (a["bank"][k], -surplus[k]))
                return dict(
                    kind="bank",
                    give=[n if k == source else 0 for k, n in enumerate(a["bank"])],
                    take=ask,
                )
        if (
            "offer" in a
            and not g["offer_count"]
            and (gap == 1 or not g["deck"])
            and max(surplus) >= 2
            and goal in ("town", "city")
            and rng.random() < 0.48
        ):
            give = surplus.index(max(surplus))
            return dict(kind="offer", give=[int(j == give) for j in range(5)], take=ask)
    return None


def _raid(b: Chart, g: Game, i: int, a: Action, rng: random.Random) -> Action:
    options = []
    for k in ("robber", "pirate"):
        for t, victims in a.get(k, []):
            cell = b["tiles"][t]
            if k == "pirate":
                near = [-g["links"][e] - 1 for e in cell["edges"] if g["links"][e] < 0]
            else:
                near = [abs(g["houses"][n]) - 1 for n in cell["nodes"] if g["houses"][n]]
            score = float(sum(-18 if j == i else points(g, j) + 1 for j in near))
            if k == "robber" and any(
                abs(g["houses"][n]) == i + 1 for n in b["tiles"][g["robber"]]["nodes"]
            ):
                score += 11
            score += 4 * bool(victims) + rng.random() * 3
            target = max(victims, key=lambda j: points(g, j), default=None)
            take = bool(k == "pirate" and target is not None and g["players"][target].get("cloth"))
            options.append((score + 4 * take, dict(kind=k, at=t, target=target, cloth=take)))
    return max(options, key=lambda item: item[0])[1]


def _village_route(b: Chart, g: Game, i: int, a: Action) -> Action | None:
    """Recover a route to live stock when the short-horizon policy stalls.

    Work back from every unserved village across empty, unblocked sea edges.
    Only redeploy an existing ship if it is a removable end and its new edge
    actually shortens the trip. The server's legal menu remains authoritative.
    """
    if not (a.get("ship") or a.get("move")):
        return None
    goals = [v["n"] for v in g["quest"]["villages"] if v["left"] and i not in v["partners"]]
    dist = dict.fromkeys(goals, 0)
    queue = deque(goals)
    while queue:
        n = queue.popleft()
        if g["houses"][n]:
            continue
        for k in b["nodes"][n]["edges"]:
            edge = b["edges"][k]
            if g["links"][k] or not edge["sea"] or g["pirate"] in edge["tiles"]:
                continue
            m = other(edge, n)
            if m not in dist:
                dist[m] = dist[n] + 1
                queue.append(m)

    def steps(e: int) -> int:
        return min(dist.get(n, 1000) for n in ends(b["edges"][e]))

    choices = [(steps(e), 1, e, -1) for e in a.get("ship", ())]
    for key, targets in a.get("move", {}).items():
        source = int(key)
        old = steps(source)
        choices.extend((steps(e), 0, e, source) for e in targets if steps(e) < old)
    if not choices:
        return None
    depth, build, edge_no, origin = min(choices)
    if depth >= 1000:
        return None
    if build:
        return dict(kind="ship", at=edge_no)
    return {"kind": "move", "from": origin, "at": edge_no}


def _choices(
    b: Chart, g: Game, i: int, a: Action, rng: random.Random, level: str
) -> list[tuple[float, Action]]:
    here = set(sites(b, g, i))
    result = []
    opening = g["phase"].startswith("open")
    noise = 8 if level == "cadet" else 1.4
    for kind in ("town", "city", "road", "ship"):
        for spot in a.get(kind, []):
            if kind == "town":
                value = 34 + _site(b, g, i, spot, opening)
            elif kind == "city":
                value = 33 + b["nodes"][spot]["pips"]
            else:
                value = _link(b, g, i, spot, kind == "ship", here)
            if not opening or value > 0:
                result.append((float(value + rng.random() * noise), dict(kind=kind, at=spot)))
    if "move" in a:
        cache = {}
        for key, targets in a["move"].items():
            source = int(key)
            if any(n in here for n in ends(b["edges"][source])):
                continue
            for dest in targets:
                if dest not in cache:
                    cache[dest] = _link(b, g, i, dest, True, here)
                value = cache[dest]
                if value > 7:
                    result.append(
                        (value + 1 + rng.random(), dict(kind="move", at=dest, **{"from": source}))
                    )
    if "buy" in a:
        result.append((14 + rng.random() * noise, {"kind": "buy"}))
    return sorted(result, key=lambda item: item[0], reverse=True)


def _captain(b: Chart, g: Game, i: int, options: list[tuple[float, Action]]) -> Action:
    """Let the maritime forecaster break ties among constructive moves.

    Never inspect the next die roll, hidden cards, or the next development
    card. Random actions stay with the heuristic and are never peeked at.
    """
    from .forecast import odds

    # Revealing a fogged tile or a gift must not peek at its contents.
    if g["scene"] in ("SC_FOG", "SC_FTRI") and any(
        m["kind"] in ("ship", "road", "move") for _, m in options[:5]
    ):
        return options[0][1]

    choices = options[:5]
    top_value = choices[0][0]
    if choices[0][1]["kind"] == "buy":
        return choices[0][1]
    ranked = []
    for value, choice in choices:
        if value < top_value - 7 or choice["kind"] == "buy":
            continue
        candidate = deepcopy(g)
        reduce_action(b, candidate, i, choice)
        prediction = odds(b, candidate, i)
        if prediction is None:
            return options[0][1]
        if candidate["winner"] == i:
            return choice
        ranked.append((prediction[i] + 0.003 * value, choice))
    return max(ranked, key=lambda item: item[0])[1]


def choose(b: Chart, g: Game, i: int, level: str = "sailor") -> Action:
    b = quests.visible(b, g)
    a = legal(b, g, i)
    if not a:
        raise ValueError("no action for seat")
    # Public decision state only; unrelated to the authoritative random stream.
    rng = random.Random(g["seq"] * 1789 + 7 * i + len(b["tiles"]))
    phase = g["phase"]
    p = g["players"][i]
    if phase == "trade":
        return _trade(b, g, i, rng)
    if phase in ("gold", "discard"):
        return dict(kind=phase, cards=_pick(b, g, i, a[phase], phase == "discard"))
    if phase == "raid":
        return _raid(b, g, i, a, rng)
    if "knight" in a:
        return {"kind": "knight"}
    if phase == "roll":
        return {"kind": "roll"}
    if phase == "main":
        action = quests.bot_action(b, g, i, a)
        if action:
            return action
        if g["scene"] == "SC_CLVI" and g["turn"] >= 160 and not ("town" in a or "city" in a):
            route = _village_route(b, g, i, a)
            if route:
                return route
        if "bank" in a and g["steps"] < 10:
            goal = None
            if p.get("contacts") and not g.get("quest", {}).get("sent"):
                if g["scene"] == "SC_FTRI":
                    goal = quests.DELIVERY_COST
                if g["scene"] == "SC_CLVI" and any(
                    v["left"] and i in v["partners"] for v in g["quest"]["villages"]
                ):
                    goal = quests.LOOM_COST
            if g["scene"] == "SC_WOND" and p["project"] is not None and not g["quest"]["built"]:
                goal = quests.PROJECTS[p["project"]][2]
            if g["scene"] == "SC_PIRI" and not p["arms"] and p["fort"]:
                goal = quests.ARM_COST if -i - 1 in g["links"] else COSTS["ship"]
            if goal:
                give = [j for j in range(5) if p["hand"][j] >= goal[j] + a["bank"][j]]
                take = [j for j in range(5) if p["hand"][j] < goal[j] and g["bank"][j]]
                if give and take:
                    k = min(give, key=lambda j: a["bank"][j])
                    return dict(
                        kind="bank",
                        give=[a["bank"][k] if j == k else 0 for j in range(5)],
                        take=[int(j == take[0]) for j in range(5)],
                    )
    if "plenty" in a:
        return dict(kind="plenty", cards=_pick(b, g, i, min(2, sum(g["bank"])), False))
    if "monopoly" in a:
        return dict(
            kind="monopoly",
            resource=max(
                range(5),
                key=lambda k: (
                    sum(
                        (2 if h < 0 else 1) * b["nodes"][n]["pips"]
                        for n, h in enumerate(g["houses"])
                        if h
                        and abs(h) != i + 1
                        and any(
                            b["tiles"][t]["kind"] == RESOURCES[k] for t in b["nodes"][n]["tiles"]
                        )
                    )
                    - p["hand"][k]
                ),
            ),
        )
    if "paths" in a:
        return {"kind": "paths"}
    options = _choices(b, g, i, a, rng, level)
    # Preserve building supplies instead of spending them on roads while saving.
    if (
        phase == "main"
        and g["scene"] == "SC_WOND"
        and p["project"] is not None
        and not g["quest"]["built"]
        and sum(p["hand"]) <= 7
    ):
        return {"kind": "end"}
    if (
        phase == "main"
        and g["scene"] == "SC_PIRI"
        and p["fort"]
        and p["arms"] == 0
        and -i - 1 in g["links"]
        and sum(p["hand"]) <= 7
    ):
        return {"kind": "end"}
    if (
        phase == "main"
        and g["scene"] == "SC_FTRI"
        and p["contacts"]
        and not g["deck"]
        and not g["quest"]["sent"]
        and sum(p["hand"]) <= 7
        and "city" not in a
    ):
        return {"kind": "end"}
    if phase == "main" and (
        not options or options[0][0] < 26 or (g["houses"].count(i + 1) == 5 and "city" not in a)
    ):
        trade = _swap(b, g, i, a, rng)
        if trade and g["steps"] < 12:
            return trade
    if options:
        if level == "captain" and phase == "main" and len(options) > 1:
            return _captain(b, g, i, options)
        return options[0][1]
    if phase == "free":
        return {"kind": "finish_paths"}
    if phase == "open_link":
        link_type = next(iter(a))
        return dict(kind=link_type, at=a[link_type][0])
    if phase == "open_town":
        raise ValueError("insufficient starting sites")
    return {"kind": "end"}


def next_bot(g: Game, controls: list[bool]) -> int | None:
    if g["winner"] is not None:
        return None
    if g["phase"] == "trade":
        replies = g["trade"]["replies"]
        pending = [i for i, n in enumerate(replies) if n == 0]
        if pending:
            return next((i for i in pending if controls[i]), None)
    return int(g["actor"]) if controls[g["actor"]] else None
