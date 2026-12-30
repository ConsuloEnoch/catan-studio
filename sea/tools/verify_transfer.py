"""Measure the frozen estimates on held-out games of the new live reducer. No fitting."""

from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import os
import random
import sys
from concurrent.futures import ProcessPoolExecutor
from copy import deepcopy
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from voyage.atlas import SCENES, SIZES  # noqa: E402
from voyage.board import points  # noqa: E402
from voyage.bots import choose, next_bot  # noqa: E402
from voyage.engine import fresh, reduce_action  # noqa: E402
from voyage.forecast import odds  # noqa: E402

SAMPLE = 24


def play(key: tuple[str, str, int]) -> dict:
    scenario, size, seed = key
    scene = scenario + "/" + size
    b, g = fresh(scenario, size=size, seed=seed)
    r = random.Random(47832 + seed)
    levels = ["sailor", "sailor", "cadet", "captain" if seed % 8 == 0 else "sailor"]
    r.shuffle(levels)
    snapshots: list[dict] = []
    last_turn = 0
    layout = hashlib.sha256(
        json.dumps([b, g.get("hidden")], sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()
    while g["winner"] is None and g["turn"] <= 480 and g["seq"] < 3200:
        if g["phase"] == "roll" and last_turn < g["turn"] <= 450:
            last_turn = g["turn"]
            draw = r.randrange(g["turn"])
            if draw < SAMPLE:
                if len(snapshots) < SAMPLE:
                    snapshots.append(deepcopy(g))
                else:
                    snapshots[draw] = deepcopy(g)
        i = next_bot(g, [True] * 4)
        assert i is not None
        reduce_action(b, g, i, choose(b, g, i, levels[i]))
    if g["winner"] is None:
        return {"seed": seed, "scene": scene, "winner": None}
    result = []
    frames = []
    for position in sorted(snapshots, key=lambda x: x["turn"]):
        p = odds(b, position)
        viewer = r.randrange(4)
        private = odds(b, position, viewer)
        frames.append([position["turn"], position["seq"], viewer])
        assert p and private
        vp = np.exp(np.array([points(position, i) for i in range(4)]) / 2)
        result.append([p, private, (vp / vp.sum()).tolist()])
    return dict(
        seed=seed,
        scene=scene,
        winner=g["winner"],
        turns=g["turn"],
        points=result,
        frames=frames,
        levels=levels,
        final_round=bool(g["last"].get("final_round")),
        map=layout,
    )


def metrics(data: list[dict]) -> dict:
    complete = [row for row in data if row["winner"] is not None]
    if len(complete) < 0.98 * len(data):
        raise ValueError("many unfinished games")
    assert len({r["map"] for r in complete}) == len(complete)
    counts = np.array([len(row["points"]) for row in complete])
    assert min(counts) > 0 and max(counts) <= SAMPLE
    pred = np.concatenate([np.asarray(row["points"]) for row in complete])
    assert pred.shape == (counts.sum(), 3, 4) and np.isfinite(pred).all()
    np.testing.assert_allclose(pred.sum(axis=-1), 1)
    y = np.eye(4)[np.repeat([row["winner"] for row in complete], counts)]
    per_frame = ((pred - y[:, None, :]) ** 2).mean(axis=2)
    err = np.add.reduceat(per_frame, np.r_[0, counts.cumsum()[:-1]], axis=0) / counts[:, None]
    metrics: dict = dict(
        requested=len(data),
        completed=len(complete),
        snapshots=int(counts.sum()),
        with_captain=sum("captain" in row["levels"] for row in complete),
        final_round=sum(row["final_round"] for row in complete),
        mean_turns=float(np.mean([row["turns"] for row in complete])),
        vp=float(err[:, 2].mean()),
    )
    resample = np.random.default_rng(321).integers(len(complete), size=(4000, len(complete)))
    for k, name in enumerate(("public", "personal")):
        p = pred[:, k].ravel()
        matched = y.ravel()
        bands = np.minimum((p * 10).astype(int), 9)
        ece = 0.0
        for idx in range(10):
            mask = bands == idx
            if mask.any():
                ece += float(mask.mean()) * abs(float((p - matched)[mask].mean()))
        delta = err[:, k] - err[:, 2]
        metrics[name] = dict(
            brier=float(err[:, k].mean()),
            ece=ece,
            ci95_delta_vp=np.quantile(delta[resample].mean(axis=1), [0.025, 0.975]).tolist(),
        )
    return metrics


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=ROOT / "data" / "qa" / "transfer.json")
    parser.add_argument("--workers", type=int, default=3)
    parser.add_argument(
        "--evidence",
        type=Path,
        help="save independent position predictions as compressed JSON lines",
    )
    parser.add_argument("--games", type=int, default=32, help="games per chart")
    parser.add_argument("--size", choices=["all", *SIZES], default="all")
    parser.add_argument("--first", type=int, default=830000)
    args = parser.parse_args()
    args.out.parent.mkdir(exist_ok=True, parents=True)
    if not 1 <= args.games <= 2000:
        parser.error("games must be in 1..2000")
    pairs = [(s, z) for s in SCENES for z in SIZES if args.size in ("all", z)]
    jobs = [
        (s, z, args.first + 2000 * k + j)
        for k, (s, z) in enumerate(pairs)
        for j in range(args.games)
    ]
    rows = []
    with ProcessPoolExecutor(max_workers=args.workers) as pool:
        for row in pool.map(play, jobs, chunksize=2):
            rows.append(row)
            if len(rows) % 32 == 0:
                print("Evaluated", len(rows), "/", len(jobs), flush=True)
    result: dict[str, object] = {
        label: metrics([r for r in rows if r["scene"] == label])
        for label in [s + "/" + z for s, z in pairs]
    }
    result["overall"] = metrics(rows)
    result["first_seed"] = args.first
    result["games_per_chart"] = args.games
    result["unfinished"] = [r["seed"] for r in rows if r["winner"] is None]
    if args.evidence:
        args.evidence.parent.mkdir(exist_ok=True, parents=True)
        with gzip.open(args.evidence, "wt", encoding="utf-8") as out:
            for row in rows:
                out.write(json.dumps(row, separators=(",", ":"), allow_nan=False) + "\n")
        result["evidence"] = hashlib.sha256(args.evidence.read_bytes()).hexdigest()
    args.out.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(result["overall"]), flush=True)


if __name__ == "__main__":
    os.environ["OMP_NUM_THREADS"] = "1"
    os.environ["OPENBLAS_NUM_THREADS"] = "1"
    main()
