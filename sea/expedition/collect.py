"""Deterministic Colab collection for four seats, nine voyages and three scales."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import random
import time
from collections import Counter
from concurrent.futures import ProcessPoolExecutor
from copy import deepcopy
from pathlib import Path

import numpy as np

from voyage.atlas import SIZES
from voyage.bots import choose, next_bot
from voyage.engine import fresh, reduce_action
from voyage.voyage_model import IDS, META, RAW, cell, sample

COUNTS = {"train": 216, "cal": 40, "test": 96, "stress": 32}
SAMPLES = 20
SHARD = 8
COMBOS = [(scene, size) for scene in IDS for size in SIZES]
DATA = Path("data/expedition")
RULES = [
    "voyage/atlas.py",
    "voyage/board.py",
    "voyage/engine.py",
    "voyage/quests.py",
    "voyage/bots.py",
    "voyage/forecast.py",
    "voyage/voyage_model.py",
    "sea_odds/features.py",
    "expedition/collect.py",
]


def sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def write(path: Path, payload: dict) -> None:
    path.parent.mkdir(exist_ok=True, parents=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(
        json.dumps(payload, ensure_ascii=False, allow_nan=False, sort_keys=True, indent=2) + "\n",
        encoding="utf-8",
        newline="\n",
    )
    tmp.replace(path)


def plan() -> dict:
    return dict(
        order=IDS,
        scales=SIZES,
        counts=COUNTS,
        columns=RAW,
        meta=META,
        samples=SAMPLES,
        seed=246810000,
        shard=SHARD,
        rules={f: sha(Path(f)) for f in RULES},
    )


def seed_for(split: str, pair: int, offset: int) -> int:
    return 246810000 + list(COUNTS).index(split) * 10_000_000 + pair * 100_000 + offset


def play(scene: str, size: str, seed: int, stress: bool = False) -> dict:
    board, g = fresh(scene, size=size, seed=seed)
    label = hashlib.sha256(
        json.dumps([board, g.get("hidden")], sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()
    sampler = random.Random(seed ^ 925714986)
    pick = random.Random(seed ^ 773491)
    levels = ["cadet"] * (3 if stress else pick.randint(0, 2))
    levels += ["sailor"] * (4 - len(levels))
    pick.shuffle(levels)
    states: list[dict] = []
    stable = 0
    counts: Counter[str] = Counter()
    while g["winner"] is None and g["turn"] <= 450 and g["seq"] < 3000:
        if g["phase"] in ("roll", "main"):
            stable += 1
            index = sampler.randrange(stable)
            if len(states) < SAMPLES:
                states.append(deepcopy(g))
            elif index < SAMPLES:
                states[index] = deepcopy(g)
        i = next_bot(g, [True] * 4)
        if i is None:
            raise RuntimeError("actor missing")
        action = choose(board, g, i, levels[i])
        event = reduce_action(board, g, i, action)
        counts[event["kind"]] += 1
        for key in ("explored", "gifts", "cloth_link", "oasis", "armed", "hit", "patrol"):
            if event.get(key):
                counts[key] += 1
    receipt = dict(
        seed=seed,
        cell=cell(g),
        winner=g["winner"],
        turns=g["turn"],
        actions=g["seq"],
        layout=label,
        events=dict(counts),
    )
    if g["winner"] is None:
        return dict(receipt=receipt)
    if len(states) != SAMPLES:
        raise ValueError("too few frames")
    examples = [sample(board, s, training=True) for s in sorted(states, key=lambda s: s["seq"])]
    return dict(receipt=receipt, meta=[m for m, _ in examples], x=[x for _, x in examples])


def paths(split: str) -> list[tuple[str, int, int]]:
    # Each set of 27 shards covers every scene/size pair before the next pass.
    return [
        (split, k, offset) for offset in range(0, COUNTS[split], SHARD) for k in range(len(COMBOS))
    ]


def stem(job: tuple[str, int, int]) -> Path:
    split, k, offset = job
    return DATA / split / f"{k:02d}-{offset:04d}"


def collect(job: tuple[str, int, int]) -> int:
    prefix = stem(job)
    split, k, offset = job
    records = prefix.with_suffix(".json")
    array = prefix.with_suffix(".npz")
    if records.is_file():
        if sha(array) != json.loads(records.read_text())["hash"]:
            raise RuntimeError("bad checkpoint")
        return 0
    games = [
        play(*COMBOS[k], seed_for(split, k, j), split == "stress")
        for j in range(offset, offset + SHARD)
    ]
    ok = [g for g in games if g["receipt"]["winner"] is not None]
    tmp = prefix.with_suffix(".part")
    with tmp.open("wb") as stream:
        np.savez_compressed(
            stream,
            meta=np.array([g["meta"] for g in ok], dtype=np.int16),
            x=np.array([g["x"] for g in ok], dtype=np.int16),
        )
    tmp.replace(array)
    write(records, dict(hash=sha(array), games=[g["receipt"] for g in games]))
    return len(ok)


def run(workers: int) -> None:
    DATA.mkdir(exist_ok=True, parents=True)
    manifest = DATA / "plan.json"
    if manifest.exists() and json.loads(manifest.read_text()) != json.loads(json.dumps(plan())):
        raise ValueError("changed sampling plan; use a new directory")
    write(manifest, plan())
    for part in COUNTS:
        (DATA / part).mkdir(exist_ok=True)
    start = time.monotonic()
    with ProcessPoolExecutor(max_workers=workers) as pool:
        for split in COUNTS:
            jobs = paths(split)
            for i, _ in enumerate(pool.map(collect, jobs), 1):
                if i % 9 == 0 or i == len(jobs):
                    print(
                        split,
                        i * SHARD,
                        "/",
                        len(jobs) * SHARD,
                        round(time.monotonic() - start, 1),
                        flush=True,
                    )


if __name__ == "__main__":
    os.environ["OMP_NUM_THREADS"] = "1"
    os.environ["OPENBLAS_NUM_THREADS"] = "1"
    parser = argparse.ArgumentParser()
    parser.add_argument("--workers", type=int, default=2)
    run(parser.parse_args().workers)
