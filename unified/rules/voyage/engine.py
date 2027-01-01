"""Authoritative rules for Studio's maritime tables.

All actions pass through the same reducer for network seats and bots. A
caller owns a disposable game until reduce_action succeeds. Only projection
functions may serialize a game to a client.
"""

from __future__ import annotations

import random
import secrets
from typing import Any

from . import quests
from .atlas import SIZES
from .board import (
    RESOURCES,
    SCENES,
    Chart,
    Game,
    chart,
    lanes,
    moves,
    rates,
    recalc,
    sites,
    title,
)

COSTS = {
    "road": [1, 1, 0, 0, 0],
    "ship": [1, 0, 1, 0, 0],
    "town": [1, 1, 1, 1, 0],
    "city": [0, 0, 0, 2, 3],
    "buy": [0, 0, 1, 1, 1],
}
DEVS = ("knight", "paths", "plenty", "monopoly", "vp")
STABLE = ("roll", "main")
INITIAL = ("open_town", "open_link")
MAX_TURNS = 450


class RuleError(ValueError):
    pass


def require(ok: object, msg: str = "这个行动现在不可用") -> None:
    if not ok:
        raise RuleError(msg)


def number(n: Any, limit: int) -> bool:
    return type(n) is int and 0 <= n < limit


def pile(v: Any, limit: int = 100) -> list[int]:
    require(
        isinstance(v, list) and len(v) == 5 and all(number(k, limit) for k in v), "资源数量无效"
    )
    return list(v)


def covers(hand: list[int], cost: list[int]) -> bool:
    return all(a >= n for a, n in zip(hand, cost, strict=True))


def transfer(a: list[int], b: list[int], amounts: list[int]) -> None:
    require(covers(a, amounts), "可用资源不足")
    for j, n in enumerate(amounts):
        a[j] -= n
        b[j] += n


def fresh(
    scene: str,
    count: int = 4,
    *,
    seed: int | None = None,
    size: str = "medium",
    chart_key: int | None = None,
) -> tuple[Chart, Game]:
    require(scene in SCENES and type(count) is int and count in (3, 4), "请选择三人或四人桌")
    require(size in SIZES, "未知地图规模")
    require(
        chart_key is None or (scene == "SC_NEW" and number(chart_key, 1_000_000_000)),
        "海图编号无效",
    )
    # Neither board coordinates nor public dice reveal the hidden shuffle.
    seed = secrets.randbits(128) if seed is None else seed
    rng = random.Random(seed)
    layout_seed = rng.getrandbits(80)
    if scene == "SC_NEW":
        chart_key = layout_seed % 1_000_000_000 if chart_key is None else chart_key
        layout_seed = chart_key
    board = chart(scene, layout_seed, size)
    board["chart_key"] = chart_key
    deck = [0] * 14 + [1] * 2 + [2] * 2 + [3] * 2 + [4] * 5
    rng.shuffle(deck)
    desert = next(
        idx
        for idx, t in enumerate(board["tiles"])
        if t["kind"] == "desert" and not t.get("neutral")
    )
    wet = [
        idx
        for idx, t in enumerate(board["tiles"])
        if t["kind"] == "sea"
        and not t.get("fog")
        and idx not in [p["tile"] for p in board["ports"]]
    ]
    pirate = min(
        wet,
        key=lambda idx: (board["tiles"][idx]["x"] - 9) ** 2 + (board["tiles"][idx]["y"] - 9) ** 2,
    )
    first = rng.randrange(count)
    order = [(first + j) % count for j in range(count)]
    game: Game = dict(
        scene=scene,
        size=size,
        version=2,
        chart_key=chart_key,
        target=SCENES[scene],
        secret=rng.getrandbits(128),
        seq=0,
        first=first,
        active=first,
        actor=first,
        turn=0,
        phase="open_town",
        setup=order + order[::-1],
        anchor=None,
        deck=deck,
        bank=[19] * 5,
        houses=[0] * len(board["nodes"]),
        links=[0] * len(board["edges"]),
        robber=desert,
        pirate=pirate,
        route=None,
        army=None,
        dice=None,
        rolled=False,
        dev_used=False,
        moved=False,
        built=[],
        steps=0,
        trade=None,
        offer_count=0,
        free=0,
        due=[0] * count,
        after="",
        winner=None,
        players=[
            dict(
                hand=[0] * 5,
                cards=[0] * 5,
                new=[0] * 5,
                knights=0,
                trail=[],
                land=[],
                special=0,
                bonus=0,
                deliveries=0,
                cloth=0,
                arms=0,
                fort=3 if scene == "SC_PIRI" else 0,
                contacts=0,
                permits=0,
                licenses=[],
                stage=0,
                project=None,
                oasis=False,
                explored=0,
                received=[0] * 5,
                missed=[0] * 5,
                trades=0,
                ships_moved=0,
                robbed=0,
                discarded=0,
            )
            for _ in order
        ],
        histogram=[0] * 13,
        last=None,
        private=[None] * count,
    )
    quests.setup(board, game, rng)
    return board, game


def balanced(people: int, starting: int) -> list[int]:
    return [(starting + i) % people for i in range(people)]


def _victims(b: Chart, g: Game, t: int, i: int, sea: bool) -> list[int]:
    cell = b["tiles"][t]
    if sea:
        people = {-g["links"][e] - 1 for e in cell["edges"] if g["links"][e] < 0}
    else:
        people = {abs(g["houses"][n]) - 1 for n in cell["nodes"] if g["houses"][n]}
    return sorted(
        k
        for k in people
        if k != i and (sum(g["players"][k]["hand"]) or (sea and g["players"][k].get("cloth", 0)))
    )


def _connections(b: Chart, g: Game, i: int, start: int | None = None) -> dict[str, list[int]]:
    out = {}
    for ship in (False, True):
        piece = -(i + 1) if ship else i + 1
        if g["links"].count(piece) >= 15:
            continue
        available = lanes(b, g, i, ship, start=start)
        if available:
            out["ship" if ship else "road"] = available
    return out


def legal(b: Chart, g: Game, i: int) -> dict[str, Any]:
    b = quests.visible(b, g)
    if g["winner"] is not None:
        return {}
    phase = g["phase"]
    p = g["players"][i]
    hand = p["hand"]
    if phase == "trade":
        trade = g["trade"]
        if i == g["active"]:
            return {
                "cancel": True,
                "confirm": [j for j, y in enumerate(trade["replies"]) if y == 1],
            }
        if trade["replies"][i] != 0:
            return {}
        return {"decline": True, **({"accept": True} if covers(hand, trade["take"]) else {})}
    if i != g["actor"]:
        return {}
    if phase == "open_town":
        return {"town": sites(b, g, i, opening=True)}
    if phase == "open_link":
        options = _connections(b, g, i, g["anchor"])
        if g["scene"] == "SC_PIRI" and -(i + 1) not in g["links"] and options.get("ship"):
            return {"ship": options["ship"]}
        return options
    if phase in ("discard", "gold"):
        return {phase: g["due"][i]}
    if phase == "raid":
        return {
            name: [
                [t, _victims(b, g, t, i, sea)]
                for t, cell in enumerate(b["tiles"])
                if bool(cell["kind"] == "sea") == sea
                and t != g[name]
                and cell["kind"] != "fog"
                and not cell.get("neutral")
            ]
            for name, sea in (("robber", False), ("pirate", True))
            if not sea or g["scene"] != "SC_CLVI" or p["contacts"]
        }
    if phase == "free":
        return {**_connections(b, g, i), "finish_paths": True}
    require(phase in STABLE)
    a: dict[str, Any] = {}
    if phase == "roll":
        a["roll"] = True
    else:
        a["end"] = True
        quests.main_actions(b, g, i, a)
        for k, destinations in _connections(b, g, i).items():
            if covers(hand, COSTS[k]):
                a[k] = destinations
        if g["houses"].count(i + 1) < 5 and covers(hand, COSTS["town"]):
            spots = sites(b, g, i)
            if spots:
                a["town"] = spots
        if g["houses"].count(-(i + 1)) < 4 and covers(hand, COSTS["city"]):
            towns = [n for n, h in enumerate(g["houses"]) if h == i + 1]
            if towns:
                a["city"] = towns
        if g["deck"] and covers(hand, COSTS["buy"]):
            a["buy"] = True
        if not g["moved"] and -(i + 1) in g["links"]:
            options_by_ship = moves(b, g, i)
            if options_by_ship:
                a["move"] = {str(e): v for e, v in options_by_ship.items()}
        prices = rates(b, g, i)
        if any(
            n >= prices[k] and any(g["bank"][j] for j in range(5) if j != k)
            for k, n in enumerate(hand)
        ):
            a["bank"] = prices
        if sum(hand) > 0 and g["offer_count"] < 5:
            a["offer"] = True
    if not g["dev_used"]:
        for j, k in enumerate(DEVS[:4]):
            if k == "knight" and g["scene"] == "SC_PIRI" and g["links"].count(-i - 1) <= p["arms"]:
                continue
            if p["cards"][j] <= p["new"][j]:
                continue
            if k == "paths" and not _connections(b, g, i):
                continue
            if k == "plenty" and not sum(g["bank"]):
                continue
            a[k] = True
    return a


def _begin(g: Game, i: int) -> None:
    if g["scene"] in ("SC_FTRI", "SC_CLVI"):
        g["quest"]["sent"] = False
    if g["scene"] == "SC_PIRI":
        g["quest"]["attacked"] = False
    if g["scene"] == "SC_WOND":
        g["quest"]["built"] = False
    g["players"][i]["new"] = [0] * 5
    g.update(
        active=i,
        actor=i,
        phase="roll",
        turn=g["turn"] + 1,
        anchor=None,
        dice=None,
        rolled=False,
        dev_used=False,
        moved=False,
        built=[],
        steps=0,
        offer_count=0,
        free=0,
        after="",
    )


def _payout(
    b: Chart, g: Game, total: int, entry: dict[str, Any], *, opening: int | None = None
) -> None:
    """Resolve simultaneously. The bank cannot favor an earlier seat."""
    players = g["players"]
    need = [[0] * 5 for _ in players]
    gold = [0] * len(players)
    for t, tile in enumerate(b["tiles"]):
        if not tile["number"]:
            continue
        if opening is None and (tile["number"] != total or t == g["robber"]):
            continue
        for n in tile["nodes"]:
            if opening is not None and n != opening:
                continue
            building = g["houses"][n]
            if not building:
                continue
            i = abs(building) - 1
            amount = 1 + (building < 0)
            if tile["kind"] == "gold":
                gold[i] += amount
            else:
                need[i][RESOURCES.index(tile["kind"])] += amount
    received = [[0] * 5 for _ in players]
    for k, stock in enumerate(g["bank"]):
        seats = [i for i, h in enumerate(need) if h[k] > 0]
        short = sum(h[k] for h in need) > stock
        for i in seats:
            given = (min(stock, need[i][k]) if len(seats) == 1 else 0) if short else need[i][k]
            received[i][k] = given
            g["bank"][k] -= given
            players[i]["hand"][k] += given
            players[i]["received"][k] += given
            players[i]["missed"][k] += need[i][k] - given
    entry["gain"] = received
    g["due"] = gold
    if any(gold) and sum(g["bank"]):
        g["after"] = g["phase"]
        g["phase"] = "gold"
        _advance_due(g)


def _advance_due(g: Game) -> None:
    gold = g["phase"] == "gold"
    for j in balanced(len(g["players"]), g["active"]):
        if gold:
            g["due"][j] = min(g["due"][j], sum(g["bank"]))
        if g["due"][j]:
            g["actor"] = j
            return
    g["actor"] = g["active"]
    g["phase"] = g["after"]
    g["after"] = ""


def _place(b: Chart, g: Game, i: int, what: str, n: int, entry: dict[str, Any]) -> None:
    p = g["players"][i]
    before = g["phase"]
    if before == "main":
        transfer(p["hand"], g["bank"], COSTS[what])
    if what == "town":
        island = b["nodes"][n]["island"]
        g["houses"][n] = i + 1
        if island not in p["land"]:
            if before != "open_town":
                bonus = 1 if g["scene"] in ("SC_WOND", "SC_FOG", "SC_NEW") else 2
                p["special"] += bonus
                entry["island_bonus"] = bonus
            p["land"].append(island)
        if g["scene"] == "SC_TTD" and b["nodes"][n].get("oasis") and not p["oasis"]:
            p["oasis"] = True
            p["bonus"] += 2
            entry["oasis"] = True
        if before == "open_town":
            g.update(anchor=n, phase="open_link")
            if len(g["setup"]) <= len(g["players"]):
                _payout(b, g, 0, entry, opening=n)
    elif what == "city":
        g["houses"][n] = -(i + 1)
    else:
        g["links"][n] = i + 1 if what == "road" else -(i + 1)
        if what == "ship":
            g["built"].append(n)
        if before == "open_link":
            g["setup"].pop(0)
            if g["setup"]:
                g.update(active=g["setup"][0], actor=g["setup"][0], phase="open_town", anchor=None)
            else:
                _begin(g, g["first"])
        if before == "free":
            g["free"] -= 1
            if not g["free"] or not _connections(b, g, i):
                g["phase"] = g["after"]
                g["free"] = 0
    recalc(b, g)


def _raid(
    b: Chart,
    g: Game,
    i: int,
    kind: str,
    at: int,
    victim: Any,
    entry: dict[str, Any],
    rng: random.Random,
    cloth: bool = False,
) -> None:
    require(number(at, len(b["tiles"])) and at != g[kind])
    sea = kind == "pirate"
    require((b["tiles"][at]["kind"] == "sea") == sea)
    options = _victims(b, g, at, i, sea)
    require(
        (not options and victim is None)
        or (number(victim, len(g["players"])) and victim in options),
        "请选择可抢夺的对象",
    )
    if cloth:
        require(options and sea and g["scene"] == "SC_CLVI" and g["players"][victim]["cloth"] > 0)
    if options and (cloth or not sum(g["players"][victim]["hand"])):
        g["players"][victim]["cloth"] -= 1
        g["players"][i]["cloth"] += 1
        entry.update(target=victim, took_cloth=True)
    elif options:
        other = g["players"][victim]
        which = rng.choice([k for k, v in enumerate(other["hand"]) for _ in range(v)])
        other["hand"][which] -= 1
        other["robbed"] += 1
        g["players"][i]["hand"][which] += 1
        g["private"][victim] = {"lost": which}
        g["private"][i] = {"took": which}
        entry["target"] = victim
    g[kind] = at
    g["phase"] = g["after"]
    g["after"] = ""
    entry["at"] = at


def _development(g: Game, i: int, kind: str, action: dict[str, Any], entry: dict[str, Any]) -> None:
    p = g["players"][i]
    if kind == "plenty":
        choice = pile(action.get("cards"))
        require(sum(choice) == min(2, sum(g["bank"])))
        transfer(g["bank"], p["hand"], choice)
        entry["cards"] = choice
    if kind == "monopoly":
        k = action.get("resource")
        require(number(k, 5))
        taken = 0
        for j, rival in enumerate(g["players"]):
            if j == i:
                continue
            taken += rival["hand"][k]
            rival["hand"][k] = 0
        p["hand"][k] += taken
        entry.update(resource=k, count=taken)
    if kind == "knight":
        if g["scene"] == "SC_PIRI":
            p["arms"] += 1
            entry["armed"] = True
        else:
            p["knights"] += 1
            g["army"] = title([seat["knights"] for seat in g["players"]], g["army"], 3)
            g.update(after=g["phase"], phase="raid")
    if kind == "paths":
        g.update(after=g["phase"], phase="free", free=2)
    p["cards"][DEVS.index(kind)] -= 1
    g["dev_used"] = True


def _exchange(
    b: Chart, g: Game, i: int, kind: str, action: dict[str, Any], entry: dict[str, Any]
) -> None:
    hand = g["players"][i]["hand"]
    if kind in ("offer", "bank"):
        give = pile(action.get("give"))
        take = pile(action.get("take"))
        require(
            sum(give) > 0
            and sum(take) > 0
            and all(not (x and y) for x, y in zip(give, take, strict=True)),
            "双方必须选择不同资源",
        )
        require(covers(hand, give), "手牌不足")
        entry.update(give=give, take=take)
        if kind == "bank":
            cost = rates(b, g, i)
            require(
                all(give[j] % cost[j] == 0 for j in range(5))
                and sum(n // cost[j] for j, n in enumerate(give)) == sum(take),
                "请按各资源对应的港口比例交易",
            )
            require(covers(g["bank"], take), "银行库存不足")
            transfer(hand, g["bank"], give)
            transfer(g["bank"], hand, take)
            g["players"][i]["trades"] += 1
            return
        require(all(n <= 19 for n in take))
        g["offer_count"] += 1
        g["trade"] = dict(
            give=give, take=take, replies=[-2 if j == i else 0 for j in range(len(g["players"]))]
        )
        g["phase"] = "trade"
        return
    trade = g["trade"]
    if kind in ("accept", "decline"):
        trade["replies"][i] = 1 if kind == "accept" else -1
        if 0 in trade["replies"] or 1 in trade["replies"]:
            return
        entry["refused"] = True
    if kind == "confirm":
        target = action.get("target")
        require(number(target, len(g["players"])) and trade["replies"][target] == 1)
        partner = g["players"][target]
        require(covers(partner["hand"], trade["take"]) and covers(hand, trade["give"]))
        transfer(hand, partner["hand"], trade["give"])
        transfer(partner["hand"], hand, trade["take"])
        entry.update(target=target, give=trade["give"], take=trade["take"])
        g["players"][i]["trades"] += 1
        partner["trades"] += 1
    g.update(trade=None, phase="main", actor=g["active"])


def reduce_action(
    b: Chart, g: Game, i: int, action: dict[str, Any], *, entropy: random.Random | None = None
) -> dict[str, Any]:
    """Advance one legal action. All random outcomes come from the host."""
    require(isinstance(action, dict) and number(i, len(g["players"])))
    b = quests.visible(b, g)
    kind = action.get("kind")
    menu = legal(b, g, i)
    require(type(kind) is str and kind in menu)
    at = action.get("at")
    before = g["phase"]
    rng = entropy if entropy is not None else random.Random((g["secret"] << 32) + g["seq"])
    p = g["players"][i]
    entry: dict[str, Any] = dict(kind=kind, seat=i, turn=g["turn"], seq=g["seq"] + 1)
    g["private"] = [None] * len(g["players"])
    if kind in ("town", "city", "road", "ship"):
        if type(at) is not int or at not in menu[kind]:
            raise RuleError("该位置不可建造")
        entry["at"] = at
        _place(b, g, i, kind, at, entry)
    elif kind == "move":
        origin = action.get("from")
        require(
            type(at) is int and type(origin) is int and at in menu["move"].get(str(origin), []),
            "请选择可移动的船和可达的新船位",
        )
        g["links"][origin] = 0
        g["links"][at] = -(i + 1)
        p["ships_moved"] += 1
        g["moved"] = True
        entry.update(origin=origin, at=at)
        recalc(b, g)
    elif kind == "finish_paths":
        if g["free"] == 2:
            p["cards"][1] += 1
            g["dev_used"] = False
            entry["returned"] = True
        g.update(phase=g["after"], free=0, after="")
    elif kind == "roll":
        dice = [rng.randrange(1, 7), rng.randrange(1, 7)]
        total = sum(dice)
        g["histogram"][total] += 1
        g.update(rolled=True, dice=dice, phase="main")
        entry["dice"] = dice
        if g["scene"] == "SC_PIRI":
            quests.patrol(b, g, entry, rng)
        if total == 7:
            counts = [sum(player["hand"]) for player in g["players"]]
            g.update(
                phase="discard",
                due=[n // 2 if n > 7 else 0 for n in counts],
                after="main" if g["scene"] == "SC_PIRI" else "raid",
            )
            _advance_due(g)
            if g["phase"] == "raid":
                g["after"] = "main"
        else:
            _payout(b, g, total, entry)
            if g["scene"] == "SC_CLVI":
                quests.textiles(g, total, entry)
    elif kind in ("gold", "discard"):
        cards = pile(action.get("cards"))
        require(sum(cards) == g["due"][i], "所选数量不对")
        if kind == "gold":
            transfer(g["bank"], p["hand"], cards)
            for j, n in enumerate(cards):
                p["received"][j] += n
            entry["cards"] = cards
        else:
            transfer(p["hand"], g["bank"], cards)
            p["discarded"] += sum(cards)
            g["private"][i] = {"discard": cards}
        g["due"][i] = 0
        entry["count"] = sum(cards)
        _advance_due(g)
        if g["phase"] == "raid":
            g["after"] = "main"
    elif kind in ("robber", "pirate"):
        if type(at) is not int or not any(t == at for t, _ in menu[kind]):
            raise RuleError("请选择目标地块")
        _raid(b, g, i, kind, at, action.get("target"), entry, rng, action.get("cloth") is True)
    elif kind in quests.SPECIAL_ACTIONS:
        quests.specialist(g, i, kind, at, entry, menu, rng)
    elif kind == "buy":
        transfer(p["hand"], g["bank"], COSTS["buy"])
        card = g["deck"].pop()
        p["cards"][card] += 1
        p["new"][card] += 1
        g["private"][i] = {"draw": card}
    elif kind in DEVS[:4]:
        _development(g, i, kind, action, entry)
    elif kind in ("bank", "offer", "confirm", "accept", "decline", "cancel"):
        _exchange(b, g, i, kind, action, entry)
    elif kind == "end":
        if g.get("version") == 2 and g["turn"] >= len(g["players"]) * quests.FINAL_ROUND:
            entry["final_round"] = quests.FINAL_ROUND
        else:
            _begin(g, (i + 1) % len(g["players"]))
    else:
        raise RuleError("未知操作")
    if before == "main" and kind != "end":
        g["steps"] += 1
    if kind in ("ship", "road", "move") and before != "open_link":
        assert isinstance(at, int)
        quests.touched(b, g, i, at, entry)
    won = quests.winner(g)
    if won is None and "final_round" in entry:
        won = quests.final_standings(g)
    if won is not None:
        g.update(winner=won, phase="over", actor=won)
        entry["winner"] = won
    g["seq"] += 1
    g["last"] = entry
    return entry
