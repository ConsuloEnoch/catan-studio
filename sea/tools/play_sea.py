"""Exercise the live maritime reducer to completion, outside the research corpus."""

from __future__ import annotations

import argparse
import json
import sys
from collections import Counter
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from voyage.atlas import SCENES, SIZES
from voyage.bots import choose, next_bot
from voyage.engine import STABLE, fresh, reduce_action
from voyage.quests import winner as resolve
from voyage.voyage_model import RAW, sample


def play(name: str, seed: int, check: bool, levels: list[str], size: str = "medium") -> dict:
    b, g = fresh(name, seed=seed, size=size)
    stats: Counter[str] = Counter()
    while g["winner"] is None and g["turn"] < 500 and g["seq"] < 4000:
        i = next_bot(g, [True] * 4)
        assert i is not None
        action = choose(b, g, i, levels[i])
        reduce_action(b, g, i, action)
        stats[action["kind"]] += 1
        for k in range(5):
            counts = [p["hand"][k] for p in g["players"]] + [g["bank"][k]]
            assert min(counts) >= 0 and sum(counts) == 19
        if check and g["phase"] in STABLE and g["turn"] <= 450:
            context, seats = sample(b, g, i)
            assert context[0] == g["target"] and context[-1] == SIZES.index(size)
            assert len(seats) == 4 and all(len(row) == len(RAW) for row in seats)
            for j, record in enumerate(seats):
                assert record[RAW.index("hand_clay")] == (
                    g["players"][j]["hand"][1] if i == j else -1
                )
    winner = g["winner"]
    if winner is None:
        raise RuntimeError(f"unresolved {name} seed {seed}, turn {g['turn']}")
    assert resolve(g) == winner or g["last"].get("final_round")
    return dict(
        scenario=name,
        size=size,
        timed=g["last"].get("final_round") is not None,
        seed=seed,
        turns=g["turn"],
        actions=g["seq"],
        winner=winner,
        stats=dict(stats),
    )


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--games", type=int, default=10)
    parser.add_argument("--first", type=int, default=0)
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--captain", action="store_true")
    parser.add_argument("--size", choices=["all", *SIZES], default="all")
    args = parser.parse_args()
    levels = ["captain" if args.captain else "sailor", "sailor", "cadet", "sailor"]
    counts: Counter[str] = Counter()
    for seed in range(args.first, args.first + args.games):
        for scene in SCENES:
            for size in SIZES if args.size == "all" else (args.size,):
                result = play(scene, seed, args.check, levels, size)
                counts.update(result.pop("stats"))
                print(json.dumps(result), flush=True)
    print(dict(counts), flush=True)


if __name__ == "__main__":
    main()
