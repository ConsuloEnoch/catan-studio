"""V2 experiment design. A source board (not a seat rotation) owns a split."""

from __future__ import annotations

import random
from collections.abc import Sequence
from dataclasses import dataclass

import numpy as np

from catan_coach.domain.strength import wilson_interval

SPLITS = ("train", "dev", "calibration", "report")
TABLES = {
    "A": ("vfp",) * 4,
    "B": ("master",) * 4,
    "C": ("master", "search8", "search24", "vfp"),
    "D": ("search8", "search24", "ab1", "ab2"),
    "E": ("explore", "master", "search24", "vfp"),
}
# Counts are boards. Only heterogeneous tables rotate the same board.
BOARDS = {
    "corpus": (
        (2100, 300, 300, 300),
        (1400, 200, 200, 200),
        (438, 63, 62, 62),
        (262, 37, 38, 38),
        (175, 25, 25, 25),
    ),
    "pilot": ((106, 16, 15, 15), (70, 10, 10, 10), (22, 3, 3, 3), (13, 2, 2, 2), (8, 1, 1, 2)),
    "smoke": ((0,) * 4, (0,) * 4, (4, 0, 0, 0), (3, 0, 0, 0), (3, 0, 0, 0)),
}
BASES = {"smoke": 510000, "pilot": 520000, "corpus": 540000}
TOURNAMENTS = ("challenge", "anchor_stable", "anchor_gnn")


@dataclass(frozen=True)
class Match:
    stage: str
    group: str
    split: str
    seed: int
    rotation: int
    players: tuple[str, ...]
    candidate: int = -1
    attempt: int = 0

    @property
    def key(self) -> str:
        return f"{self.stage}-{self.group}-{self.seed}-r{self.rotation}"

    @property
    def pair(self) -> tuple[int, int]:
        return (self.seed, self.candidate)


def matches(stage: str, attempt: int = 0) -> list[Match]:
    """Reserved replacements use disjoint seed ranges and the same table/split."""
    if stage in TOURNAMENTS:
        if attempt:
            raise ValueError("formal seeds are fixed")
        base = 900000 if stage == "challenge" else 910000
        opponent = "search24" if stage == "challenge" else "vfp"
        tested = "search24" if stage == "anchor_stable" else "gnn"
        schedule = []
        for block in range(500):
            seats = list(range(4))
            random.Random(base + block).shuffle(seats)
            for off, seat in enumerate(seats):
                players = [opponent] * 4
                players[seat] = tested
                schedule.append(
                    Match(stage, stage, "formal", base + block * 4 + off, 0, tuple(players), seat)
                )
        return schedule
    if stage not in BOARDS or attempt not in (0, 1, 2):
        raise ValueError("unknown data stage or invalid reserve")
    result: list[Match] = []
    seed = BASES[stage] + attempt * 100000
    for (name, table), sizes in zip(TABLES.items(), BOARDS[stage], strict=True):
        splits = [label for label, n in zip(SPLITS, sizes, strict=True) for _ in range(n)]
        random.Random(seed - attempt * 100000).shuffle(splits)
        for split in splits:
            for r in range(1 if len(set(table)) == 1 else 4):
                result.append(
                    Match(stage, name, split, seed, r, table[r:] + table[:r], attempt=attempt)
                )
            seed += 1
    random.Random(123).shuffle(result)
    return result


@dataclass(frozen=True)
class Outcome:
    match: Match
    winner: int | None
    failure: bool = False


def paired_interval(deltas: Sequence[float]) -> list[float]:
    if not deltas:
        raise ValueError("empty sample")
    data = np.array(deltas, dtype=float)
    rng = np.random.default_rng(20261220)
    draws = np.concatenate([rng.choice(data, (100, len(data))).mean(axis=1) for _ in range(40)])
    return [float(data.mean()), *np.percentile(draws, [2.5, 97.5]).tolist()]


def evaluate(rows: Sequence[Outcome]) -> dict[str, object]:
    """Never discard an unmatched pair. The schedule is the denominator."""
    expected = {m.key: m for name in TOURNAMENTS for m in matches(name)}
    seen: dict[str, Outcome] = {}
    for o in rows:
        if o.match.key in seen or expected.get(o.match.key) != o.match:
            raise ValueError("duplicate or unregistered formal result")
        if o.winner is not None and o.winner not in range(4):
            raise ValueError("invalid winning seat")
        seen[o.match.key] = o
    groups: dict[str, dict[tuple[int, int], int | None]] = {s: {} for s in TOURNAMENTS}
    valid = len(seen) == len(expected) and not any(o.failure for o in rows)
    for key, m in expected.items():
        winner = seen[key].winner if key in seen else None
        groups[m.stage][m.pair] = None if winner is None else int(winner == m.candidate)
    missing = {k: sum(v is None for v in d.values()) for k, d in groups.items()}
    valid = valid and max(missing.values()) <= 20
    challenge = groups["challenge"]
    n = 2000 - missing["challenge"]
    wins = sum(v or 0 for v in challenge.values())
    completed = wilson_interval(wins, n).lower if n else 0.0
    all_games = wilson_interval(wins, 2000).lower
    pairs = []
    for pair_key, stable in groups["anchor_stable"].items():
        gnn = groups["anchor_gnn"][pair_key]
        pairs.append((gnn or 0) - (1 if stable is None else stable))
    diff = paired_interval(pairs)
    return {
        "valid": valid,
        "missing": missing,
        "challenge_wins": wins,
        "completed": n,
        "completed_lower": completed,
        "losses_lower": all_games,
        "anchor_difference": diff,
        "qualifies": valid and min(completed, all_games) > 0.25 and diff[1] > -0.03,
    }
