"""Golden positions for shipping, accounting, turn phases, privacy and scoring."""

from __future__ import annotations

import json
import random
from copy import deepcopy

import pytest

from voyage.board import (
    SCENES,
    Chart,
    Game,
    closed_ships,
    free_site,
    lanes,
    longest,
    movable,
    moves,
    other,
    points,
    rates,
    recalc,
    title,
)
from voyage.bots import choose
from voyage.engine import RuleError, fresh, legal, reduce_action
from voyage.forecast import observation, odds
from voyage.rooms import game_view


class Dice(random.Random):
    def __init__(self, *faces: int):
        super().__init__(7)
        self.faces = list(faces)

    def randrange(self, start: int, stop: int | None = None, step: int = 1) -> int:
        return self.faces.pop(0)


def turn() -> tuple[Chart, Game]:
    b, g = fresh("SC_NSHO", seed=16)
    g.update(active=0, actor=0, rolled=True, turn=10, phase="main", setup=[])
    return b, g


def give(g: Game, i: int, hand: list[int]) -> None:
    before = g["players"][i]["hand"]
    g["bank"] = [a + b - c for a, b, c in zip(g["bank"], before, hand, strict=True)]
    g["players"][i]["hand"] = hand.copy()


def route(b: Chart, kinds: list[str]) -> tuple[list[int], list[int]]:
    def extend(nodes: list[int], links: list[int]) -> tuple[list[int], list[int]] | None:
        if len(links) == len(kinds):
            return nodes, links
        n = nodes[-1]
        for e in b["nodes"][n]["edges"]:
            edge = b["edges"][e]
            end = other(edge, n)
            if end in nodes or not edge[kinds[len(links)]]:
                continue
            result = extend([*nodes, end], [*links, e])
            if result:
                return result
        return None

    for n in range(len(b["nodes"])):
        r = extend([n], [])
        if r:
            return r
    raise AssertionError("no test path")


@pytest.mark.parametrize("name", SCENES)
def test_charts_and_opening(name: str) -> None:
    for seed in range(12):
        b, g = fresh(name, seed=seed)
        assert b == fresh(name, seed=seed)[0]
        assert len(b["ports"]) == 9
        assert (
            len(
                {
                    n
                    for t in b["ports"]
                    for n in (b["edges"][t["edge"]]["a"], b["edges"][t["edge"]]["b"])
                }
            )
            == 18
        )
        for e in b["edges"]:
            assert 1 <= len(e["tiles"]) <= 2
            assert sum(b["tiles"][t]["number"] in (6, 8) for t in e["tiles"]) <= 1
        actors = []
        while not g["turn"]:
            i = g["actor"]
            a = legal(b, g, i)
            if "town" in a:
                actors.append(i)
                if name == "SC_NSHO":
                    assert all(b["nodes"][n]["island"] == 1 for n in a["town"])
            elif g["phase"] == "open_link":
                for choices in a.values():
                    assert all(
                        g["anchor"] in (b["edges"][e]["a"], b["edges"][e]["b"]) for e in choices
                    )
            reduce_action(b, g, i, choose(b, g, i))
        assert actors[:4] == actors[4:][::-1]
        assert g["phase"] == "roll" and g["active"] == actors[0] and g["turn"] == 1
        for i, p in enumerate(g["players"]):
            assert points(g, i) == 2 and p["special"] == 0 and sum(p["hand"]) <= 3
        assert sum(v != 0 for v in g["links"]) == 8


def test_land_sea_junction_ends_and_cut() -> None:
    b, g = turn()
    g["pirate"] = -1
    n, e = route(b, ["land", "land", "land", "sea", "sea", "sea"])
    for edge in e[:3]:
        g["links"][edge] = 1
    assert e[3] not in lanes(b, g, 0, True)
    for edge in e[3:]:
        g["links"][edge] = -1
    recalc(b, g)
    assert len(longest(b, g, 0)) == 3 and g["route"] is None
    g["houses"][n[3]] = 1
    recalc(b, g)
    assert len(longest(b, g, 0)) == 6 and points(g, 0) == 3 and g["route"] == 0
    g["houses"][n[3]] = 2
    recalc(b, g)
    assert len(longest(b, g, 0)) == 3 and points(g, 0) == 0 and g["route"] is None


def test_award_tie_keeps_prior_and_never_doubles() -> None:
    assert title([5, 5, 3, 1], 0, 5) == 0
    assert title([5, 5, 3, 1], None, 5) is None
    assert title([4, 1, 3, 1], 0, 5) is None
    assert title([6, 7, 3, 1], 0, 5) == 1
    assert title([2, 3, 3, 1], 2, 3) == 2


def test_ship_movement_and_pirate() -> None:
    b, g = turn()
    g["pirate"] = -1
    n, e = route(b, ["land", "sea", "sea", "sea", "sea"])
    g["houses"][n[1]] = 1
    for k in e[1:4]:
        g["links"][k] = -1
    assert movable(b, g, 0) == [e[3]]
    assert e[4] not in moves(b, g, 0).get(e[3], [])
    g["built"] = [e[3]]
    assert moves(b, g, 0) == {}
    g["built"] = []
    g["pirate"] = next(t for t in b["edges"][e[3]]["tiles"] if not b["tiles"][t]["island"])
    assert e[3] not in movable(b, g, 0)
    assert not set(lanes(b, g, 0, True)).intersection(b["tiles"][g["pirate"]]["edges"])
    g["pirate"] = -1
    g["houses"][n[4]] = 1
    assert closed_ships(b, g, 0) == set(e[1:4])
    assert not movable(b, g, 0)
    g["houses"][n[4]] = 0
    dest = moves(b, g, 0)[e[3]][0]
    reduce_action(b, g, 0, {"kind": "move", "from": e[3], "at": dest})
    assert g["links"][dest] == -1 and not g["links"][e[3]] and g["moved"]
    assert "move" not in legal(b, g, 0)
    assert g["players"][0]["hand"] == [0] * 5


def test_bonus_on_first_arrival_only() -> None:
    b, g = turn()
    give(g, 0, [2, 2, 2, 2, 0])
    g["players"][0]["land"] = [1]
    for expected in (3, 4):
        n = next(
            i
            for i, x in enumerate(b["nodes"])
            if x["island"] == 2 and x["coast"] and free_site(b, g, i)
        )
        e = next(t for t in b["nodes"][n]["edges"] if b["edges"][t]["sea"])
        g["links"][e] = -1
        reduce_action(b, g, 0, {"kind": "town", "at": n})
        assert g["players"][0]["special"] == 2 and points(g, 0) == expected
        assert not free_site(b, g, n)
        assert all(not free_site(b, g, other(b["edges"][k], n)) for k in b["nodes"][n]["edges"])


def test_roll_gold_and_robber() -> None:
    b, g = turn()
    i = next(i for i, t in enumerate(b["tiles"]) if t["kind"] == "gold")
    cell = b["tiles"][i]
    g["houses"][cell["nodes"][0]] = -1
    d1 = min(6, cell["number"] - 1)
    g.update(phase="roll", rolled=False)
    reduce_action(b, g, 0, {"kind": "roll"}, entropy=Dice(d1, cell["number"] - d1))
    assert g["phase"] == "gold" and g["due"][0] == 2
    reduce_action(b, g, 0, {"kind": "gold", "cards": [1, 0, 0, 1, 0]})
    assert g["players"][0]["hand"] == [1, 0, 0, 1, 0] and g["phase"] == "main"
    g.update(phase="roll", rolled=False, robber=i)
    reduce_action(b, g, 0, {"kind": "roll"}, entropy=Dice(d1, cell["number"] - d1))
    assert g["phase"] == "main" and g["players"][0]["hand"] == [1, 0, 0, 1, 0]


def test_seven_discards_then_steals_from_ship() -> None:
    b, g = turn()
    tile = next(i for i, t in enumerate(b["tiles"]) if t["kind"] == "sea" and i != g["pirate"])
    edge = next(e for e in b["tiles"][tile]["edges"] if b["edges"][e]["sea"])
    g["links"][edge] = -3
    give(g, 1, [0, 0, 9, 0, 0])
    give(g, 2, [8, 0, 0, 0, 0])
    give(g, 3, [0, 7, 0, 0, 0])
    g.update(phase="roll", rolled=False)
    reduce_action(b, g, 0, {"kind": "roll"}, entropy=Dice(3, 4))
    assert g["actor"] == 1 and legal(b, g, 1) == {"discard": 4}
    with pytest.raises(RuleError):
        reduce_action(b, g, 1, {"kind": "discard", "cards": [0, 0, 3, 0, 0]})
    first = reduce_action(b, g, 1, {"kind": "discard", "cards": [0, 0, 4, 0, 0]})
    assert "cards" not in first
    reduce_action(b, g, 2, {"kind": "discard", "cards": [4, 0, 0, 0, 0]})
    assert g["actor"] == 0 and g["phase"] == "raid"
    with pytest.raises(RuleError):
        reduce_action(b, g, 0, {"kind": "pirate", "at": tile, "target": 1})
    reduce_action(b, g, 0, {"kind": "pirate", "at": tile, "target": 2})
    assert g["phase"] == "main" and g["players"][0]["hand"][0] == 1
    assert g["private"][0]["took"] == 0 and g["private"][2]["lost"] == 0 and g["private"][1] is None
    assert "took" not in json.dumps(game_view(b, g, 1, None))


def test_ports_and_trade_confirmation_are_atomic() -> None:
    b, g = turn()
    h = next(p for p in b["ports"] if p["kind"] == "wood")
    g["houses"][b["edges"][h["edge"]]["a"]] = 1
    assert rates(b, g, 0) == [2, 4, 4, 4, 4]
    give(g, 0, [4, 0, 0, 0, 0])
    give(g, 1, [0, 2, 0, 0, 0])
    give(g, 3, [0, 1, 0, 0, 0])
    reduce_action(b, g, 0, dict(kind="bank", give=[2, 0, 0, 0, 0], take=[0, 0, 0, 0, 1]))
    reduce_action(b, g, 0, dict(kind="offer", give=[1, 0, 0, 0, 0], take=[0, 1, 0, 0, 0]))
    assert set(legal(b, g, 2)) == {"decline"}
    with pytest.raises(RuleError):
        reduce_action(b, g, 0, dict(kind="confirm", target=3))
    with pytest.raises(RuleError):
        reduce_action(b, g, 2, dict(kind="accept"))
    reduce_action(b, g, 1, dict(kind="accept"))
    reduce_action(b, g, 3, dict(kind="accept"))
    assert legal(b, g, 0)["confirm"] == [1, 3]
    reduce_action(b, g, 0, dict(kind="confirm", target=1))
    assert g["trade"] is None and g["phase"] == "main"
    assert g["players"][0]["hand"] == [1, 1, 0, 0, 1]
    assert g["players"][1]["hand"] == [1, 1, 0, 0, 0]
    assert g["players"][3]["hand"] == [0, 1, 0, 0, 0]


def test_dev_card_timing_seven_and_unspent_free_action() -> None:
    b, g = turn()
    coast = next(n for n, v in enumerate(b["nodes"]) if v["coast"])
    g["houses"][coast] = 1
    p = g["players"][0]
    give(g, 0, [0, 0, 1, 1, 1])
    g["deck"].remove(1)
    g["deck"].append(1)
    reduce_action(b, g, 0, {"kind": "buy"})
    assert g["private"][0] == {"draw": 1} and "paths" not in legal(b, g, 0)
    assert "draw" not in json.dumps(game_view(b, g, 1, None))
    reduce_action(b, g, 0, {"kind": "end"})
    for i in (1, 2, 3):
        reduce_action(b, g, i, {"kind": "roll"}, entropy=Dice(1, 1))
        reduce_action(b, g, i, {"kind": "end"})
    p["cards"][0] = 1
    assert "paths" in legal(b, g, 0)
    reduce_action(b, g, 0, dict(kind="paths"))
    reduce_action(b, g, 0, dict(kind="finish_paths"))
    assert p["cards"][1] == 1 and not g["dev_used"]
    reduce_action(b, g, 0, dict(kind="paths"))
    for k in ("road", "ship"):
        reduce_action(b, g, 0, dict(kind=k, at=legal(b, g, 0)[k][0]))
    assert g["phase"] == "roll" and g["dev_used"] and "knight" not in legal(b, g, 0)
    assert g["built"]


def test_public_estimator_reads_no_concealed_identity() -> None:
    b, g = turn()
    give(g, 1, [0, 1, 1, 0, 0])
    g["players"][1]["cards"][2] = 1
    old = observation(b, g)
    other = deepcopy(g)
    give(other, 1, [0, 0, 1, 1, 0])
    other["players"][1]["cards"] = [0, 0, 0, 0, 1]
    assert old == observation(b, other)
    assert observation(b, g, 0) == observation(b, other, 0)
    assert observation(b, g, 1) != observation(b, other, 1)
    assert odds(b, g) == odds(b, other)
    assert odds(b, g, 0) == odds(b, other, 0)
    assert sum(odds(b, g) or []) == pytest.approx(1)
    g["phase"] = "gold"
    assert odds(b, g) is None


def test_only_current_player_wins_and_terminal_is_final() -> None:
    b, g = turn()
    g["players"][1]["cards"][4] = 5
    g["players"][1]["special"] = 6
    g["houses"][0] = -2
    assert points(g, 1, private=True) == 13
    assert g["winner"] is None
    reduce_action(b, g, 0, {"kind": "end"})
    assert g["winner"] == 1 and g["phase"] == "over"
    assert odds(b, g) == [0, 1, 0, 0]
    assert not legal(b, g, 1)
    with pytest.raises(RuleError):
        reduce_action(b, g, 1, {"kind": "roll"})


@pytest.mark.parametrize(
    "payload",
    [
        {"kind": "gold", "cards": [True, 0, 0, 0, 0]},
        {"kind": "gold", "cards": [1, 0, 0, -2, 0]},
        {"kind": []},
        {"kind": "end"},
        {"kind": "gold", "cards": [1]},
    ],
)
def test_invalid_payloads_rejected(payload: dict) -> None:
    b, g = turn()
    g.update(phase="gold", due=[1, 0, 0, 0], after="main")
    with pytest.raises(RuleError):
        reduce_action(b, g, 0, payload)
    assert g["seq"] == 0 and g["bank"] == [19] * 5
