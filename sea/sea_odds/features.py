"""Numerical contract shared by training and inference. All aggregates are public.

Seat order is clockwise. The simulator's coordinates, seat colours, random
seeds, identities and action log are deliberately absent. Every field in a row
can be reconstructed from a current public position plus, optionally, one hand.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any

import numpy as np

SCENARIOS = {"SC_NSHO": 13, "SC_4ISL": 12}
LAND = (
    "vp",
    "special",
    "towns",
    "cities",
    "roads",
    "route",
    "road_award",
    "knights",
    "army_award",
    "resources",
    "devs",
    "pips_clay",
    "pips_ore",
    "pips_wool",
    "pips_grain",
    "pips_wood",
    "lost_pips",
    "numbers",
    "port_any",
    "port_specific",
    "port_output",
    "upgrade_pips",
    "sites",
    "site_pips",
    "road_sites",
)
SEA = (
    "ships",
    "closed",
    "movable",
    "frozen",
    "sea_ends",
    "blocked_ends",
    "sea_sites",
    "islands",
    "coasts",
    "land_now",
    "land_one",
    "land_two",
    "gold_pips",
    "move_ready",
)
PRIVATE = (
    "hand_clay",
    "hand_ore",
    "hand_wool",
    "hand_grain",
    "hand_wood",
    "dev_knight",
    "dev_roads",
    "dev_plenty",
    "dev_monopoly",
    "dev_vp",
)
PUBLIC = LAND + SEA
FIELDS = PUBLIC + PRIVATE
INDEX = {name: idx for idx, name in enumerate(FIELDS)}
META = ("target", "turn", "phase", "actor", "deck")
FLAG = ("army_award", "road_award", "port_any")
SCHEMA = "sea-four-v1"


def _integer(value: object, name: str, maximum: int = 32767) -> int:
    if type(value) is not int or not 0 <= value <= maximum:
        raise ValueError(f"expected integer 0..{maximum} for {name}")
    return value


def parse(position: Mapping[str, Any], viewer: int | None = None) -> tuple[np.ndarray, np.ndarray]:
    """Project a public JSON snapshot or retain the chosen player's hand only."""
    if viewer is not None:
        _integer(viewer, "viewer", 3)
    if set(position) != {"scenario", "target", "turn", "phase", "actor", "deck", "seats"}:
        raise ValueError("expected scenario, target, turn, phase, actor, deck and seats")
    scenario = position["scenario"]
    if not isinstance(scenario, str) or SCENARIOS.get(scenario) != position["target"]:
        raise ValueError("unsupported sea scenario or score target")
    players = position["seats"]
    if not isinstance(players, list) or len(players) != 4:
        raise ValueError("exactly four seats required")
    meta = np.array([[_integer(position[c], c) for c in META]], dtype=np.int32)
    x = np.full((1, 4, len(FIELDS)), -1, dtype=np.int32)
    for i, row in enumerate(players):
        if not isinstance(row, Mapping) or set(row) - set(FIELDS) or set(PUBLIC) - set(row):
            raise ValueError(f"unexpected or missing feature in seat {i}")
        for j, name in enumerate(PUBLIC):
            x[0, i, j] = _integer(row[name], name)
        if i == viewer:
            for name in PRIVATE:
                x[0, i, INDEX[name]] = _integer(row.get(name), name)
    validate(meta, x)
    return meta, x


def validate(meta: np.ndarray, x: np.ndarray) -> None:
    if (
        meta.ndim != 2
        or meta.shape[1] != len(META)
        or x.shape != (len(meta), 4, len(FIELDS))
        or not len(meta)
    ):
        raise ValueError("invalid sea snapshot shape")
    if meta.dtype.kind not in "iu" or x.dtype.kind not in "iu":
        raise ValueError("expected integer statistics")
    target, turn, phase, actor, deck = meta.T
    if (
        not np.isin(target, list(SCENARIOS.values())).all()
        or np.any((turn < 1) | (turn > 450))
        or np.any((actor < 0) | (actor > 3) | (phase < 0) | (phase > 2) | (deck < 0) | (deck > 25))
    ):
        raise ValueError("unsupported turn, phase, seat, deck or target")
    row = {k: x[:, :, i].astype(np.int32) for i, k in enumerate(FIELDS)}
    if (x[:, :, : len(PUBLIC)] < 0).any() or any((row[k] > 1).any() for k in FLAG):
        raise ValueError("invalid public count or flag")
    vp = (
        row["towns"]
        + 2 * row["cities"]
        + row["special"]
        + 2 * (row["road_award"] + row["army_award"])
    )
    if not np.array_equal(vp, row["vp"]):
        raise ValueError("public score must already include awards and island points")
    limits = {
        "roads": 15,
        "ships": 15,
        "towns": 5,
        "cities": 4,
        "knights": 14,
        "numbers": 10,
        "port_specific": 5,
        "devs": 25,
        "islands": 4,
        "special": 6,
        "site_pips": 15,
        "upgrade_pips": 15,
    }
    for key, high in limits.items():
        if (row[key] > high).any():
            raise ValueError(f"unexpected {key} above {high}")
    if (
        ((row["special"] % 2) != 0).any()
        or (row["land_now"] > row["sites"]).any()
        or (row["land_one"] > row["sea_sites"]).any()
        or (row["frozen"] > row["ships"]).any()
        or (row["closed"] + row["movable"] > row["ships"]).any()
        or (row["move_ready"] > row["movable"]).any()
        or (row["coasts"] > row["towns"] + row["cities"]).any()
        or (row["road_award"].sum(axis=1) > 1).any()
        or (row["army_award"].sum(axis=1) > 1).any()
    ):
        raise ValueError("inconsistent public sea statistics")
    hand = x[:, :, len(PUBLIC) :]
    known = (hand >= 0).all(axis=2)
    if not (known | (hand == -1).all(axis=2)).all():
        raise ValueError("partial private hand")
    if (
        known
        & (
            (hand[:, :, :5].sum(axis=2) != row["resources"])
            | (hand[:, :, 5:].sum(axis=2) != row["devs"])
        )
    ).any():
        raise ValueError("private cards do not agree with public hand size")


def encode(
    meta: np.ndarray, x: np.ndarray, *, marine: bool = True
) -> tuple[np.ndarray, tuple[str, ...]]:
    """Return [frame, seat, feature]. Never reference a rival's hand."""
    n = len(x)
    target, turn, phase, actor, deck = meta.astype(np.float32).T
    public = {c: x[:, :, j].astype(np.float32) for j, c in enumerate(PUBLIC)}
    f: dict[str, np.ndarray] = {k: public[k] for k in LAND if marine or k != "special"}
    if marine:
        f.update({c: public[c] for c in SEA})
    t = target[:, None]
    f["target"] = np.broadcast_to(t, (n, 4))
    f["turn"] = np.broadcast_to(turn[:, None], (n, 4))
    f["phase"] = np.broadcast_to(phase[:, None], (n, 4))
    f["deck"] = np.broadcast_to(deck[:, None], (n, 4))
    f["to_turn"] = (np.arange(4)[None, :] - actor[:, None]) % 4
    f["remaining"] = t - f["vp"]
    f["permanent"] = f["vp"] - 2 * (f["army_award"] + f["road_award"])
    resources = ("clay", "ore", "wool", "grain", "wood")
    production = [f["pips_" + k] for k in resources]
    f["pips"] = sum(production[1:], production[0])
    f["active_pips"] = f["pips"] - f["lost_pips"]
    f["coverage"] = np.sum([v > 0 for v in production], axis=0)
    clay, ore, wool, grain, wood = production
    f["city_rate"] = np.minimum(ore * 2, grain * 3)
    f["dev_rate"] = np.minimum(np.minimum(wool, grain), ore)
    f["road_rate"] = np.minimum(wood, clay)
    f["backlog"] = f["resources"] * (f["to_turn"] == 0)
    f["threat"] = f["vp"] + 0.25 * f["devs"] + 0.08 * f["resources"]
    if marine:
        f["ship_rate"] = np.minimum(wood, wool)
        f["open_ships"] = f["ships"] - f["closed"]
        f["coastal_power"] = f["coasts"] + f["gold_pips"]
        f["bonus_reach"] = (f["land_now"] > 0) * 2 + (f["land_one"] > 0)
        f["crossing_threat"] = f["threat"] + (f["land_now"] > 0) * (f["towns"] < 5) * 1.5
        f["overseas_finish"] = (f["land_now"] > 0) & (f["towns"] < 5) & (f["remaining"] <= 3)
        f["ports_plus_gold"] = f["port_output"] + f["gold_pips"]
    # Rival and relative features give the same answer after rotating all seats.
    compare = [
        "vp",
        "permanent",
        "threat",
        "pips",
        "active_pips",
        "cities",
        "resources",
        "devs",
        "route",
        "knights",
        "sites",
        "city_rate",
        "dev_rate",
    ]
    if marine:
        compare += [
            "ships",
            "land_now",
            "land_one",
            "gold_pips",
            "crossing_threat",
            "ship_rate",
            "frozen",
        ]
    for name in compare:
        own = f[name]
        rivals = np.maximum(
            np.maximum(np.roll(own, 1, axis=1), np.roll(own, 2, axis=1)), np.roll(own, 3, axis=1)
        )
        f["vs_" + name] = own - rivals
        if name in {"vp", "pips", "threat", "crossing_threat", "resources", "devs"}:
            f["max_other_" + name] = rivals
            # Fixed relative order also preserves the exact float32 sum under rotations.
            f["sum_other_" + name] = (
                np.roll(own, 1, axis=1) + np.roll(own, 2, axis=1) + np.roll(own, 3, axis=1)
            )
    # Append the private suffix only after building all public comparisons.
    hand = x[:, :, len(PUBLIC) :].astype(np.float32)
    known = hand[:, :, 0] >= 0
    for j, name in enumerate(PRIVATE):
        f[name] = hand[:, :, j]
    clay, ore, wool, grain, wood = (hand[:, :, j] for j in range(5))
    f["own_remaining"] = np.where(known, f["remaining"] - f["dev_vp"], -1)
    f["need_town"] = np.where(
        known, np.sum([v == 0 for v in (clay, wool, grain, wood)], axis=0), -1
    )
    f["need_city"] = np.where(known, np.maximum(0, 3 - ore) + np.maximum(0, 2 - grain), -1)
    f["need_dev"] = np.where(known, np.sum([v == 0 for v in (wool, grain, ore)], axis=0), -1)
    if marine:
        f["need_ship"] = np.where(known, (wood == 0).astype(int) + (wool == 0), -1)
    return np.stack(list(f.values()), axis=-1, dtype=np.float32), tuple(f)


def hide_private(matrix: np.ndarray, names: Sequence[str]) -> np.ndarray:
    masked = matrix.copy()
    masked[..., names.index(PRIVATE[0]) :] = -1
    return masked
