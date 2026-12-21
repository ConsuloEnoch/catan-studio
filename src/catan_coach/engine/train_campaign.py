"""Freeze one reproducible V2 training campaign. No candidate is ever installed here."""

from __future__ import annotations

import hashlib
import json
import os
import time
from collections import Counter
from contextlib import suppress
from dataclasses import asdict, replace
from importlib import import_module
from pathlib import Path
from typing import Any
from uuid import uuid4

from catan_coach.domain.campaign import SPLITS, matches
from catan_coach.engine.analysis_cache import write_cache
from catan_coach.engine.graph_corpus import digest
from catan_coach.engine.graph_features import schema_id
from catan_coach.engine.graph_policy import GraphPolicy
from catan_coach.engine.v2_runner import ROOT, checked_index, freeze, read
from catan_coach.models.train_gnn import evaluate_policy, train_policy

_SOURCES = (
    "engine/action_encoding.py",
    "engine/cuda_graph.py",
    "engine/graph_features.py",
    "engine/graph_policy.py",
    "engine/train_campaign.py",
    "models/cuda_policy.py",
    "models/gnn.py",
    "models/gnn_model.py",
    "models/train_gnn.py",
)


def _fingerprint(data: Any) -> str:
    return hashlib.sha256(json.dumps(data, sort_keys=True, allow_nan=False).encode()).hexdigest()


def _inputs(folder: Path) -> tuple[dict[str, list[Path]], str]:
    """Bind runs to the complete, checked board groups, including reserve rotations."""
    index = read(folder / "index.json")
    schedule = read(folder / "schedule.json")
    stage = folder.name
    original = matches(stage)
    if (
        schedule["stage"] != stage
        or schedule["schema"] != schema_id()
        or _fingerprint(schedule["schedule"]) != _fingerprint([asdict(m) for m in original])
    ):
        raise ValueError("incompatible training schedule")
    expected = {(m.seed, m.rotation): m for m in original}
    counts = Counter(m.split for m in original)
    if (
        index["games"] != len(original)
        or index["attempts"] < len(original)
        or not 0 <= index["dropped"] <= 0.01 * index["attempts"]
        or set(index["shards"]) != set(SPLITS)
    ):
        raise ValueError("incomplete corpus or too many dropped games")
    attempts: dict[int, int] = {}
    inputs: dict[str, list[Path]] = {}
    rows = []
    for split in SPLITS:
        names = index["shards"][split]
        if len(names) != counts[split]:
            raise ValueError(f"incorrect game count for {split}")
        inputs[split] = []
        for name in names:
            if not isinstance(name, str) or Path(name).name != name or not name.endswith(".npz"):
                raise ValueError("unexpected training shard path")
            path = folder / split / name
            row = read(folder / "results" / f"{path.stem}.json")
            record = row["match"]
            attempt = record["attempt"]
            seed = record["seed"]
            base = seed - 100000 * attempt
            match = expected.pop((base, record["rotation"]), None)
            if (
                match is None
                or attempt not in (0, 1, 2)
                or attempts.setdefault(base, attempt) != attempt
                or record["split"] != split
                or row["winner"] not in range(4)
                or _fingerprint(record)
                != _fingerprint(asdict(replace(match, seed=seed, attempt=attempt)))
            ):
                raise ValueError(f"invalid split, board rotation or teacher in {path}")
            if path.stem != replace(match, seed=seed).key:
                raise ValueError(f"invalid shard name {path}")
            inputs[split].append(path)
            rows.append(row)
    verified = checked_index(rows, folder)
    if expected or any(
        index[k] != verified[k]
        for k in ("shards", "board_ids", "games", "boards", "examples", "size_bytes")
    ):
        raise ValueError("the verified training index changed")
    fingerprint = _fingerprint((index, schedule, [r["sha256"] for r in rows]))
    return inputs, fingerprint


def _save(path: Path, data: dict[str, Any]) -> None:
    write_cache(path, {"data": data, "sha256": _fingerprint(data)})


def _load(path: Path, dataset: str) -> dict[str, Any]:
    receipt = read(path)
    data = receipt.get("data")
    if (
        not isinstance(data, dict)
        or data.get("dataset") != dataset
        or receipt.get("sha256") != _fingerprint(data)
    ):
        raise ValueError(f"inconsistent training receipt {path}")
    return data


def _publish_once(src: Path, dest: Path) -> None:
    if not dest.exists():
        # Commit an immutable copy in one filesystem operation. A racing job
        # cannot silently replace an existing selected policy.
        tmp = dest.with_suffix(f".{uuid4().hex}.tmp")
        try:
            tmp.write_bytes(src.read_bytes())
            with suppress(FileExistsError):
                os.link(tmp, dest)
        finally:
            tmp.unlink(missing_ok=True)
    if digest(src) != digest(dest):
        raise ValueError(f"refusing to replace a different candidate at {dest}")


def train_campaign(root: Path, *, pilot: bool = False, device: str = "cuda") -> dict[str, Any]:
    """Train one 3-epoch pilot or six matched runs, then open the report split once."""
    if device == "auto":
        device = "cuda" if import_module("torch").cuda.is_available() else "cpu"
    if device not in ("cpu", "cuda"):
        raise ValueError("unknown training device")
    stage = "pilot" if pilot else "corpus"
    root = Path(root)
    work = root / stage / "training"
    inputs, dataset = _inputs(root / stage)
    seeds = (0,) if pilot else (0, 1, 2)
    epochs = 3 if pilot else 15
    architectures = ("gnn-s",) if pilot else ("mlp", "gnn-s")
    out = root / ("pilot_model.npz" if pilot else "candidate.npz")
    plan = {
        "dataset": dataset,
        "schema": schema_id(),
        "stage": stage,
        "seeds": seeds,
        "epochs": epochs,
        "architectures": architectures,
        "device": device,
        "batch_size": 128,
        "patience": 3,
        "code": {k: digest(ROOT / k) for k in _SOURCES},
        "selection": "lowest dev_loss among GNN-S runs; tied seeds choose the lowest",
    }
    freeze(work / "plan.json", plan)
    summary_path = work / "summary.json"
    selected_path = work / "selection.json"
    runs = []
    for seed in seeds:
        for arch in architectures:
            trial = f"{arch}-{seed}"
            weights = work / f"{trial}.npz"
            metrics = work / f"{trial}.json"
            if metrics.is_file():
                row = _load(metrics, dataset)
            else:
                if selected_path.exists() or summary_path.exists():
                    raise ValueError(f"missing completed run {trial}")
                print(f"{stage} training {trial}", flush=True)
                begin = time.monotonic()
                info = train_policy(
                    inputs["train"],
                    inputs["dev"],
                    weights,
                    seed=seed,
                    epochs=epochs,
                    graph=arch == "gnn-s",
                    device=device,
                    batch_size=128,
                    patience=3,
                    resume_path=work / f"{trial}.state",
                    dataset_id=dataset,
                )
                row = {
                    **info,
                    "dataset": dataset,
                    "name": trial,
                    "model_sha256": digest(weights),
                    "seconds": round(time.monotonic() - begin, 3),
                }
                _save(metrics, row)
            if (
                row["name"] != trial
                or row["seed"] != seed
                or row["architecture"] != arch
                or not weights.is_file()
                or digest(weights) != row["model_sha256"]
                or GraphPolicy.load(weights).name != arch
            ):
                raise ValueError(f"missing or corrupt training run {trial}")
            runs.append(row)
    winner = min(
        (r for r in runs if r["architecture"] == "gnn-s"), key=lambda r: (r["dev_loss"], r["seed"])
    )
    selected = {
        "dataset": dataset,
        "name": winner["name"],
        "model_sha256": winner["model_sha256"],
        "plan_sha256": digest(work / "plan.json"),
        "runs_sha256": _fingerprint(runs),
    }
    freeze(selected_path, selected)
    _publish_once(work / f"{winner['name']}.npz", out)
    if summary_path.is_file():
        completed = _load(summary_path, dataset)
        if completed.get("selection") != selected:
            raise ValueError("report refers to a different policy")
        return completed
    # The checkpoint is immutable before we access the independent outcome metrics.
    report = evaluate_policy(inputs["report"], out, device=device)
    result = {
        "dataset": dataset,
        "stage": stage,
        "policy": out.name,
        "sha256": digest(out),
        "selection": selected,
        "runs": runs,
        "report": report,
        "split_counts": {k: len(v) for k, v in inputs.items()},
    }
    _save(summary_path, result)
    return result
