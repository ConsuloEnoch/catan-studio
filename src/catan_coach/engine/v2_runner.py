"""Resumable, frozen on-disk V2 schedules. Never overwrite deployed weights."""

from __future__ import annotations

import json
import os
import shutil
import sys
import time
from collections import Counter, defaultdict
from concurrent.futures import ProcessPoolExecutor, as_completed
from dataclasses import asdict
from pathlib import Path
from typing import Any

import numpy as np

from catan_coach.domain.calibration import calibration_report
from catan_coach.domain.campaign import SPLITS, TOURNAMENTS, Match, Outcome, evaluate, matches
from catan_coach.engine.analysis_cache import write_cache
from catan_coach.engine.experiment import ENGINE_SHA
from catan_coach.engine.formal_boards import plan_boards, reserved_boards, validate_map
from catan_coach.engine.graph_corpus import configure_worker, digest, run_match
from catan_coach.engine.graph_features import schema_id
from catan_coach.models.gbdt import calibration_sidecar

ROOT = Path(__file__).resolve().parents[1]
SOURCE_FILES = (
    "domain/campaign.py",
    "domain/analysis.py",
    "domain/policy.py",
    "domain/search.py",
    "domain/review.py",
    "engine/graph_corpus.py",
    "engine/action_encoding.py",
    "engine/graph_features.py",
    "engine/experiment.py",
    "engine/board.py",
    "engine/model_player.py",
    "engine/position.py",
    "engine/search.py",
    "engine/trades.py",
    "engine/scoring.py",
    "engine/features.py",
    "engine/chance.py",
    "engine/tactical_solver.py",
    "engine/coach_policy.py",
    "models/gbdt.py",
)
CUDA_FILES = ("engine/campaign_features.py", "models/cuda_trees.py", "models/cuda_policy.py")


def read(path: Path) -> dict[str, Any]:
    result = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(result, dict):
        raise ValueError(f"invalid JSON in {path}")
    return result


def freeze(path: Path, payload: dict[str, Any]) -> None:
    if path.exists():
        if read(path) != json.loads(json.dumps(payload)):
            raise ValueError(
                f"frozen configuration mismatch: {path}. Use a fresh output directory."
            )
    else:
        write_cache(path, payload)


def freeze_model(root: Path, model: Path) -> Path:
    dest = root / "reference" / "model.txt"
    dest.parent.mkdir(parents=True, exist_ok=True)
    for source, target in ((model, dest), (calibration_sidecar(model), calibration_sidecar(dest))):
        if not source.is_file():
            raise ValueError(f"missing reference file {source}")
        if not target.exists():
            with target.open("xb") as out:
                out.write(source.read_bytes())
        if digest(target) != digest(source):
            raise ValueError(f"reference changed: {source}")
    return dest


def manifest(stage: str, model: Path, policy: Path | None, device: str = "cpu") -> dict[str, Any]:
    extra: tuple[str, ...] = (
        ("engine/graph_policy.py", "models/gnn.py", "models/gnn_model.py") if policy else ()
    )
    if device == "cuda":
        extra += CUDA_FILES
    if stage in TOURNAMENTS:
        extra += ("engine/formal_boards.py",)
    return {
        "stage": stage,
        "device": device,
        "engine": ENGINE_SHA,
        "schema": schema_id(),
        "python": sys.version.split()[0],
        "seed": os.environ.get("PYTHONHASHSEED"),
        "code": {k: digest(ROOT / k) for k in SOURCE_FILES + extra},
        "reference": digest(model),
        "calibration": digest(calibration_sidecar(model)),
        "policy": digest(policy) if policy else None,
        "width": 4,
        "depth": 16,
        "schedule": [asdict(m) for m in matches(stage)],
    }


def play_batch(
    todo: list[Match],
    folder: Path,
    model: Path,
    policy: Path | None,
    workers: int,
    device: str = "cpu",
    assignments: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    results = []
    pending = []
    start = time.monotonic()
    for m in todo:
        dest = folder / "results" / (m.key + ".json")
        if dest.is_file():
            row = read(dest)
            if row["match"] != json.loads(json.dumps(asdict(m))):
                raise ValueError(f"wrong table in {dest}")
            if assignments is not None and row["winner"] is not None:
                validate_map(row, assignments)
            if m.split != "formal" and row["winner"] is not None:
                shard = folder / m.split / (m.key + ".npz")
                if not shard.exists() or row["sha256"] != digest(shard):
                    raise ValueError(f"missing or damaged shard {shard}")
            results.append(row)
        else:
            pending.append(m)
    if not pending:
        return results
    print(
        f"{folder.name}: resuming {len(results)}/{len(todo)}, workers={workers}, device={device}",
        flush=True,
    )
    executor = (
        ProcessPoolExecutor(max_workers=workers)
        if device == "cpu"
        else ProcessPoolExecutor(
            max_workers=workers, initializer=configure_worker, initargs=(device, model, policy)
        )
    )
    with executor as pool:
        jobs = [
            pool.submit(
                run_match,
                m,
                folder,
                model,
                policy,
                assignments[str(m.seed)]["map_seed"] if assignments else None,
            )
            for m in pending
        ]
        try:
            for future in as_completed(jobs):
                row = future.result()
                if assignments is not None and row["winner"] is not None:
                    validate_map(row, assignments)
                results.append(row)
                if (folder.parent / "pause.requested").is_file():
                    raise InterruptedError("pause requested, completed games have been saved")
                if len(results) % 25 == 0 and shutil.disk_usage(folder).free < 2 * 1024**3:
                    raise RuntimeError("less than 2 GiB free, preserving completed games")
                if len(results) <= 8 or len(results) % 10 == 0 or len(results) == len(todo):
                    print(
                        f"{folder.name}: {len(results)}/{len(todo)} games, "
                        f"{int(time.monotonic() - start)}s",
                        flush=True,
                    )
        except BaseException:
            for job in jobs:
                job.cancel()
            raise
    return results


def checked_index(rows: list[dict[str, Any]], folder: Path) -> dict[str, Any]:
    split_by_board: dict[str, str] = {}
    seen: dict[str, int] = {}
    by_seed: dict[int, str] = {}
    recorded: set[tuple[int, int]] = set()
    shards: dict[str, list[str]] = defaultdict(list)
    seconds: dict[str, list[float]] = defaultdict(list)
    for r in rows:
        m = r["match"]
        seed, split = m["seed"], m["split"]
        pair = (seed, m["rotation"])
        if pair in recorded:
            raise ValueError("duplicate board rotation")
        recorded.add(pair)
        if (
            seen.setdefault(r["board"], seed) != seed
            or by_seed.setdefault(seed, r["board"]) != r["board"]
            or split_by_board.setdefault(r["board"], split) != split
        ):
            raise ValueError("A duplicate board or a broken rotation invalidates this corpus")
        key = f"{m['stage']}-{m['group']}-{seed}-r{m['rotation']}"
        shard = folder / split / (key + ".npz")
        if not shard.is_file() or digest(shard) != r["sha256"]:
            raise ValueError(f"unverified shard {shard}")
        shards[split].append(shard.name)
        seconds[m["group"]].append(r["seconds"])
    return {
        "games": len(rows),
        "boards": len(seen),
        "board_ids": sorted(seen),
        "shards": {k: sorted(v) for k, v in shards.items()},
        "size_bytes": sum(r["bytes"] for r in rows),
        "examples": sum(r["examples"] for r in rows),
        "mean_seconds": {k: float(np.mean(sorted(v))) for k, v in seconds.items()},
    }


def run_stage(
    root: Path,
    stage: str,
    model: Path,
    workers: int,
    policy: Path | None = None,
    device: str = "cpu",
) -> dict[str, Any]:
    if os.environ.get("PYTHONHASHSEED") != "0":
        raise ValueError("start with PYTHONHASHSEED=0")
    folder = root / stage
    info = manifest(stage, model, policy, device)
    freeze(folder / "schedule.json", info)
    todo = matches(stage)
    allocations = None
    if stage in TOURNAMENTS:
        schedule = plan_boards(root)
        freeze(root / "formal_boards.json", schedule)
        allocations = schedule["assignments"]
    rows = play_batch(todo, folder, model, policy, workers, device, allocations)
    if stage in TOURNAMENTS:
        return {"games": len(rows), "failures": sum(bool(r.get("failure")) for r in rows)}
    usable: list[dict[str, Any]] = []
    dropped = 0
    attempts = 0
    pending = todo
    for attempt in range(3):
        bad = {row["match"]["seed"] for row in rows if row["winner"] is None}
        dropped += sum(row["winner"] is None for row in rows)
        attempts += len(rows)
        usable.extend(row for row in rows if row["match"]["seed"] not in bad)
        if not bad:
            break
        if attempt == 2 or stage == "smoke":
            raise RuntimeError("unresolved dropped boards")
        seeds = {m.seed + 100000 for m in pending if m.seed in bad}
        pending = [m for m in matches(stage, attempt + 1) if m.seed in seeds]
        rows = play_batch(pending, folder, model, policy, workers, device)
    if dropped / attempts > 0.01 or len(usable) != len(todo):
        raise RuntimeError(f"drop limit exceeded ({dropped}/{attempts})")
    index = checked_index(usable, folder)
    for prev in ("smoke", "pilot", "corpus"):
        path = root / prev / "index.json"
        if (
            prev != stage
            and path.exists()
            and set(read(path)["board_ids"]).intersection(index["board_ids"])
        ):
            raise ValueError("reused boards between stages")
    actual = [len(index["shards"].get(s, [])) for s in SPLITS]
    expected = Counter(m.split for m in todo)
    if actual != [expected[s] for s in SPLITS]:
        raise ValueError("split counts disagree with plan")
    index.update(attempts=attempts, dropped=dropped)
    freeze(folder / "index.json", index)
    brief = {k: v for k, v in index.items() if k not in ("shards", "board_ids")}
    brief["split_counts"] = actual
    print(stage, brief, flush=True)
    return brief


def formal_report(root: Path) -> dict[str, Any]:
    layout_path = root / "formal_boards.json"
    correction = root / "formal_correction" / "plan.json"
    allocations = None
    if layout_path.exists() or correction.exists():
        plan = plan_boards(root)
        if not layout_path.is_file() or read(layout_path) != plan:
            raise ValueError("formal layout plan mismatch")
        allocations = plan["assignments"]
        if correction.exists() and read(correction)["layout_sha256"] != digest(layout_path):
            raise ValueError("formal correction mismatch")
    outcomes = []
    forecasts: dict[str, Any] = {}
    boards: dict[str, int] = dict.fromkeys(reserved_boards(root), -1)
    by_seed: dict[int, str] = {}
    for stage in TOURNAMENTS:
        initial, final, actual = [], [], []
        for m in matches(stage):
            path = root / stage / "results" / (m.key + ".json")
            if not path.is_file():
                continue
            r = read(path)
            if r["match"] != json.loads(json.dumps(asdict(m))):
                raise ValueError("invalid formal pairing")
            if allocations is not None:
                assignment = allocations[str(m.seed)]
                if correction.exists() and assignment["map_seed"] != m.seed:
                    if r.get("board") != assignment["original"] or r.get("failure"):
                        raise ValueError("unexpected original board in formal correction")
                    r = read(root / "formal_correction" / stage / "results" / path.name)
                    if r["match"] != json.loads(json.dumps(asdict(m))):
                        raise ValueError("invalid replacement pairing")
                if r["winner"] is not None:
                    validate_map(r, allocations)
            outcomes.append(Outcome(m, r["winner"], bool(r.get("failure"))))
            if r["winner"] is not None:
                if (
                    boards.setdefault(r["board"], m.seed) != m.seed
                    or by_seed.setdefault(m.seed, r["board"]) != r["board"]
                ):
                    raise ValueError("overlapping board in a formal experiment")
                for e in r.get("estimates", []):
                    initial.append(e["initial"])
                    final.append(e["value"])
                    actual.append(int(r["winner"] == m.candidate))
        if actual:
            forecasts[stage] = {
                "initial": asdict(calibration_report(initial, actual)),
                "search": asdict(calibration_report(final, actual)),
            }
    return {**evaluate(outcomes), "forecasts": forecasts}
