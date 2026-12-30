"""Fit the nine-scene LightGBM bundle on Colab; score independent boards afterwards."""

from __future__ import annotations

import argparse
import gc
import gzip
import json
import platform
from collections import Counter
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import lightgbm as lgb
import numpy as np

from sea_odds.features import INDEX
from sea_odds.model import SeaOdds
from voyage.atlas import BASE, SCENES, SIZES
from voyage.voyage_model import IDS, META, RAW, SCHEMA, masked, matrix, probability

from .collect import COMBOS, COUNTS, DATA, SAMPLES, SHARD, paths, plan, seed_for, sha, stem, write

OUTPUT = Path("output/expedition")
ROUNDS = 205
PARAMS = {
    "objective": "binary",
    "metric": "binary_logloss",
    "verbosity": -1,
    "num_threads": 2,
    "deterministic": True,
    "force_col_wise": True,
    "num_leaves": 31,
    "seed": 47783,
    "learning_rate": 0.060,
    "feature_fraction": 0.85,
    "min_data_in_leaf": 340,
    "bagging_freq": 1,
    "bagging_fraction": 0.85,
    "max_bin": 63,
    "lambda_l2": 6.0,
}


@dataclass
class Batch:
    meta: np.ndarray
    features: np.ndarray
    wins: np.ndarray
    seeds: np.ndarray
    columns: tuple[str, ...]
    summary: dict[str, Any]


def load(split: str, seen: set[str], out: Path = OUTPUT) -> Batch:
    shape = (len(COMBOS) * COUNTS[split], SAMPLES)
    meta = np.empty((*shape, len(META)), dtype=np.int16)
    raw = np.empty((*shape, 4, len(RAW)), dtype=np.int16)
    wins = np.empty(shape[0], dtype=np.int8)
    seeds = np.empty(shape[0], dtype=np.int64)
    by_scene: dict[str, Any] = {}
    at = 0
    with gzip.open(out / (split + ".games.jsonl.gz"), "wt", encoding="utf-8") as ledger:
        for job in paths(split):
            _, pair, start = job
            scene, size = COMBOS[pair]
            key = scene + "/" + size
            file = stem(job)
            meta_file = json.loads(file.with_suffix(".json").read_text())
            data = file.with_suffix(".npz")
            if sha(data) != meta_file["hash"]:
                raise ValueError(f"shard changed: {file}")
            entries = meta_file["games"]
            if len(entries) != SHARD:
                raise ValueError("incomplete seed ledger")
            count = 0
            summary = by_scene.setdefault(key, dict(done=0, dropped=[], events=Counter()))
            for j, row in enumerate(entries):
                if (
                    row["seed"] != seed_for(split, pair, start + j)
                    or row["cell"] != key
                    or row["layout"] in seen
                ):
                    raise ValueError(f"layout overlap or identity mismatch: {row['seed']}")
                seen.add(row["layout"])
                ledger.write(json.dumps(row, separators=(",", ":")) + "\n")
                if row["winner"] is None:
                    summary["dropped"].append(row["seed"])
                    continue
                if not 0 <= row["winner"] < 4:
                    raise ValueError("invalid outcome")
                wins[at + count] = row["winner"]
                seeds[at + count] = row["seed"]
                summary["events"].update(row["events"])
                summary["done"] += 1
                count += 1
            if count == 0:
                continue
            with np.load(data, allow_pickle=False) as z:
                a, x = z["meta"], z["x"]
                if a.shape != (count, SAMPLES, len(META)) or x.shape != (
                    count,
                    SAMPLES,
                    4,
                    len(RAW),
                ):
                    raise ValueError("wrong sample count")
                if (
                    (a[:, :, 0] != SCENES[scene]).any()
                    or (a[:, :, 5] != IDS.index(scene)).any()
                    or (a[:, :, 6] != SIZES.index(size)).any()
                    or (a[:, :, 3] > 3).any()
                    or (a[:, :, 1] < 1).any()
                    or (a[:, :, 2] > 2).any()
                ):
                    raise ValueError("invalid game context")
                if (x[:, :, :, :-1] < 0).any():
                    raise ValueError("negative public count")

                def field(label: str, values: np.ndarray = x) -> np.ndarray:
                    return values[:, :, :, RAW.index(label)]

                if not np.array_equal(
                    field("vp"),
                    field("towns")
                    + 2 * field("cities")
                    + field("special")
                    + field("mission_vp")
                    + 2 * (field("army_award") + field("road_award")),
                ):
                    raise ValueError("double counted score")
                for k, h in (("resources", "hand_clay"), ("devs", "dev_knight")):
                    pos = INDEX[h]
                    if not np.array_equal(x[:, :, :, pos : pos + 5].sum(axis=3), field(k)):
                        raise ValueError("concealed count mismatch")
                meta[at : at + count] = a
                raw[at : at + count] = x
            at += count
    if at < shape[0] * 0.98 or any(t["done"] < 0.90 * COUNTS[split] for t in by_scene.values()):
        raise ValueError("low completion rate")
    contexts = meta[:at].reshape(-1, len(META))
    x = raw[:at].reshape(-1, 4, len(RAW))
    _, names = matrix(contexts[:1], x[:1])
    both = np.empty((2, len(x), 4, len(names)), dtype=np.float32)
    for start in range(0, len(x), 5000):
        group = slice(start, start + 5000)
        own, _ = matrix(contexts[group], x[group])
        both[0, group] = masked(own, names)
        both[1, group] = own
    print(f"{split}: {at}/{shape[0]} games, {len(x)} positions", flush=True)
    return Batch(contexts, both, np.repeat(wins[:at], SAMPLES), seeds[:at], names, by_scene)


def score(model: lgb.Booster, batch: Batch) -> np.ndarray:
    if tuple(model.feature_name()) != batch.columns:
        raise ValueError("changed feature order")
    x = batch.features
    return np.asarray(model.predict(x.reshape(-1, x.shape[-1]), num_threads=2)).reshape(2, -1, 4)


def views(scores: np.ndarray) -> dict[str, np.ndarray]:
    pub, own = scores
    personal = np.repeat(pub[:, None, :], 4, axis=1)
    a = np.arange(4)
    personal[:, a, a] = own
    return {"public": pub[:, None, :], "personal": personal}


def temperature(data: np.ndarray, y: np.ndarray) -> float:
    x = data.reshape(-1, 4)
    logs = np.log(np.clip(x, 1e-6, 1 - 1e-6))
    truth = logs[np.arange(len(x)), np.repeat(y, data.shape[1])].mean()
    lo, hi = 0.25, 3.0
    for _ in range(32):
        k = (lo + hi) / 2
        if (probability(x, k) * logs).sum(axis=1).mean() > truth:
            hi = k
        else:
            lo = k
    return (lo + hi) / 2


def baseline(batch: Batch, use: np.ndarray, old: SeaOdds) -> dict[str, np.ndarray]:
    # The existing 108 features are an exact prefix, including private masking.
    n = len(old.booster.feature_name())
    if list(batch.columns[:n]) != old.booster.feature_name():
        raise ValueError("v1 layout")
    data = batch.features[:, use, :, :n].reshape(-1, n)
    return views(np.asarray(old.booster.predict(data, num_threads=2)).reshape(2, -1, 4))


def checked_plan() -> dict:
    manifest = json.loads((DATA / "plan.json").read_text())
    if manifest != json.loads(json.dumps(plan())):
        raise ValueError("rule code or split changed")
    return manifest


def fit() -> None:
    OUTPUT.mkdir(parents=True, exist_ok=True)
    locked = OUTPUT / "frozen.json"
    if locked.exists():
        raise ValueError("weights already frozen")
    manifest = checked_plan()
    seen: set[str] = set()
    train = load("train", seen)
    names = train.columns
    summary = train.summary
    target = np.tile(np.eye(4, dtype=np.float32)[train.wins].ravel(), 2)
    ds = lgb.Dataset(train.features.reshape(-1, len(names)), label=target, feature_name=list(names))
    del train

    def progress(env: Any) -> None:
        if env.iteration % 40 == 0:
            print("trees", env.iteration, flush=True)

    tree = lgb.train(PARAMS, ds, num_boost_round=ROUNDS, callbacks=[progress])
    del ds
    gc.collect()
    weights = OUTPUT / "voyage.txt"
    weights.write_text(tree.model_to_string(), encoding="utf-8", newline="\n")
    model = lgb.Booster(model_str=weights.read_text())
    cal = load("cal", seen)
    values = score(model, cal)
    powers = {}
    for i, scene in enumerate(IDS):
        keep = cal.meta[:, 5] == i
        powers[scene] = {
            k: temperature(scores, cal.wins[keep]) for k, scores in views(values[:, keep]).items()
        }
    write(
        locked,
        dict(
            schema=SCHEMA,
            features=names,
            scenes=IDS,
            sizes=SIZES,
            raw=RAW,
            sha256=sha(weights),
            train=summary,
            cal=cal.summary,
            plan=manifest,
            params=PARAMS,
            rounds=ROUNDS,
            versions={
                "python": platform.python_version(),
                "numpy": np.__version__,
                "lightgbm": lgb.__version__,
            },
            powers=powers,
            trainer=sha(Path(__file__)),
            reference=[sha(Path("model") / k) for k in ("sea.txt", "sea.calibration.json")],
            gate=(
                "per scenario public and personal paired Brier 95% upper delta below 0 "
                "vs uniform and VP, both test populations; per size independent test "
                "improvement; v1 medium retained unless both views significantly improve"
            ),
            ledgers={k: sha(OUTPUT / (k + ".games.jsonl.gz")) for k in ("train", "cal")},
        ),
    )
    print("frozen", sha(locked), flush=True)


def game_error(p: np.ndarray, y: np.ndarray) -> np.ndarray:
    if (
        len(p) != len(y)
        or len(y) % SAMPLES
        or not np.isfinite(p).all()
        or not np.allclose(p.sum(axis=-1), 1)
    ):
        raise ValueError("invalid four-seat scores")
    return ((p - np.eye(4)[y][:, None, :]) ** 2).reshape(len(y) // SAMPLES, -1).mean(axis=1)


def ci(delta: np.ndarray) -> list[float]:
    rng = np.random.default_rng(1634)
    draws = np.concatenate(
        [delta[rng.integers(len(delta), size=(250, len(delta)))].mean(axis=1) for _ in range(16)]
    )
    return list(map(float, np.quantile(draws, [0.025, 0.975])))


def stats(
    pred: np.ndarray, truth: np.ndarray, score_share: np.ndarray, prior: np.ndarray | None = None
) -> dict:
    loss = game_error(pred, truth)
    scores = game_error(score_share, truth)
    y = np.broadcast_to(np.eye(4)[truth][:, None, :], pred.shape).reshape(-1)
    raw = pred.reshape(-1)
    bands = np.minimum((raw * 10).astype(int), 9)
    ece = 0.0
    for k in range(10):
        keep = bands == k
        if keep.any():
            ece += float(keep.mean()) * abs(float((raw[keep] - y[keep]).mean()))
    d = dict(
        n=len(loss),
        brier=float(loss.mean()),
        vp=float(scores.mean()),
        ece=ece,
        vp_interval=ci(loss - scores),
        constant_interval=ci(loss - 0.1875),
    )
    if prior is not None:
        old = game_error(prior, truth)
        d.update(previous=float(old.mean()), previous_interval=ci(loss - old))
    return d


def evaluate() -> None:
    frozen = OUTPUT / "frozen.json"
    config = json.loads(frozen.read_text())
    if (
        config["plan"] != checked_plan()
        or config["trainer"] != sha(Path(__file__))
        or sha(OUTPUT / "voyage.txt") != config["sha256"]
        or config["reference"]
        != [sha(Path("model") / k) for k in ("sea.txt", "sea.calibration.json")]
    ):
        raise ValueError("frozen input changed")
    seen: set[str] = set()
    for k in ("train", "cal"):
        ledger = OUTPUT / (k + ".games.jsonl.gz")
        if sha(ledger) != config["ledgers"][k]:
            raise ValueError("changed training ledger")
        with gzip.open(ledger, "rt") as f:
            seen.update(json.loads(line)["layout"] for line in f)
    tree = lgb.Booster(model_str=(OUTPUT / "voyage.txt").read_text())
    old = SeaOdds("model")
    report: dict[str, Any] = {"frozen": sha(frozen), "splits": {}, "scenes": {}, "cells": {}}
    for split in ("test", "stress"):
        batch = load(split, seen)
        report["splits"][split] = batch.summary
        values = score(tree, batch)
        scene_scores: dict[str, Any] = {}
        cell_scores: dict[str, Any] = {}
        # The archive stores each public and own raw forecast once. All four
        # personal views can be recomputed from those eight numbers.
        vp = np.exp(batch.features[0, :, :, 0].astype(np.float64) / 2)
        vp = (vp / vp.sum(axis=1, keepdims=True))[:, None, :]
        evidence = dict(
            seeds=batch.seeds,
            winner=batch.wins[::SAMPLES],
            meta=batch.meta,
            raw=values,
            share=vp[:, 0],
        )
        for idx, scene in enumerate(IDS):
            keep = batch.meta[:, 5] == idx
            preds = {
                view: probability(r, config["powers"][scene][view])
                for view, r in views(values[:, keep]).items()
            }
            scene_scores[scene] = {
                k: stats(r, batch.wins[keep], vp[keep]) for k, r in preds.items()
            }
            for sk, size in enumerate(SIZES):
                within = batch.meta[keep, 6] == sk
                group = keep & (batch.meta[:, 6] == sk)
                reference = {}
                if scene in BASE and size == "medium":
                    v1 = baseline(batch, group, old)
                    reference = {
                        v: probability(
                            r, old.info["powers"][scene]["public" if v == "public" else "viewer"]
                        )
                        for v, r in v1.items()
                    }
                    for v, r in reference.items():
                        evidence[scene + "_" + v] = r
                cell_scores[scene + "/" + size] = {
                    view: stats(r[within], batch.wins[group], vp[group], reference.get(view))
                    for view, r in preds.items()
                }
        report["scenes"][split] = scene_scores
        report["cells"][split] = cell_scores
        np.savez_compressed(OUTPUT / (split + ".npz"), **evidence)
    accepted = []
    retained = []
    unsupported = []
    for scene, size in COMBOS:
        label = scene + "/" + size
        conditions = all(
            report["scenes"][s][scene][view][gate][1] < 0
            for s in ("test", "stress")
            for view in ("public", "personal")
            for gate in ("constant_interval", "vp_interval")
        )
        table = report["cells"]["test"][label]
        passes = conditions and all(m["brier"] < min(m["vp"], 0.1875) for m in table.values())
        if (
            scene in BASE
            and size == "medium"
            and (not passes or not all(m["previous_interval"][1] < 0 for m in table.values()))
        ):
            retained.append(label)
        elif passes:
            accepted.append(label)
        else:
            unsupported.append(label)
    report.update(accepted=accepted, retained=retained, unsupported=unsupported)
    print("Accepted", len(accepted), "v1", retained, "uncleared", unsupported, flush=True)
    write(OUTPUT / "report.json", report)
    include = ("schema", "features", "scenes", "sizes", "raw", "sha256", "powers")
    write(
        OUTPUT / "voyage.calibration.json",
        {
            **{k: config[k] for k in include},
            "accepted": accepted,
            "report": sha(OUTPUT / "report.json"),
        },
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("stage", choices=("fit", "evaluate", "both"))
    step = parser.parse_args().stage
    if step in ("fit", "both"):
        fit()
    if step in ("evaluate", "both"):
        evaluate()
