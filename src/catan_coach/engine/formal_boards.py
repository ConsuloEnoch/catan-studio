"""Select a distinct map per scheduled deal before any outcomes are used.

The seat and the game RNG seed are never redrawn. Both anchor policies
share one map assignment. A reserved layout cannot steal a later original.
"""

from __future__ import annotations

import hashlib
import json
from collections.abc import Callable, Iterable
from functools import lru_cache
from pathlib import Path
from typing import Any

from catan_coach.domain.campaign import TOURNAMENTS, matches
from catan_coach.engine.board import corpus_map


def map_id(board: Any) -> str:
    signature = [
        [(t.resource, t.number) for _, t in sorted(board.tiles_by_id.items())],
        [p.resource for _, p in sorted(board.ports_by_id.items())],
    ]
    return hashlib.sha256(json.dumps(signature).encode()).hexdigest()


@lru_cache(maxsize=16000)
def board_id(seed: int) -> str:
    return map_id(corpus_map(seed))


def assign_maps(
    seeds: Iterable[int], reserved: set[str], identify: Callable[[int], str] = board_id
) -> dict[str, dict[str, Any]]:
    originals = {s: identify(s) for s in sorted(set(seeds))}
    taken = set(reserved)
    original_ids = set(originals.values())
    result = {}
    for seed, board in originals.items():
        map_seed = seed
        if board in taken:
            for offset in range(1, 129):
                map_seed = seed + offset * 1_000_000
                trial = identify(map_seed)
                if trial not in taken and trial not in original_ids:
                    board = trial
                    break
            else:
                raise ValueError("no distinct reserve map for scheduled game")
        taken.add(board)
        result[str(seed)] = {"map_seed": map_seed, "board": board, "original": originals[seed]}
    return result


def reserved_boards(root: Path) -> set[str]:
    reserved: set[str] = set()
    for stage in ("pilot", "corpus", "smoke"):
        index = root / stage / "index.json"
        if index.exists():
            reserved.update(json.loads(index.read_bytes())["board_ids"])
    for path in (root / "positions" / "results").glob("*.json"):
        record = json.loads(path.read_bytes())
        actual = board_id(int(record["seed"]))
        if record.get("board", actual) != actual:
            raise ValueError(f"position map mismatch: {path}")
        reserved.add(actual)
    return reserved


def plan_boards(root: Path) -> dict[str, Any]:
    seeds = [m.seed for stage in TOURNAMENTS for m in matches(stage)]
    return {
        "protocol": "unique-layout-v1",
        "rule": "ascending game seeds, keep first; map seed + n * 1000000, n=1..128",
        "assignments": assign_maps(seeds, reserved_boards(root)),
    }


def validate_map(row: dict[str, Any], allocation: dict[str, Any]) -> None:
    s = row["match"]["seed"]
    entry = allocation[str(s)]
    if row.get("map_seed", s) != entry["map_seed"] or row["board"] != entry["board"]:
        raise ValueError(f"unexpected formal layout for game {s}")
