"""Audited, deterministic recovery of an already finished V2 map collision.

Run with python -m catan_coach.close_v2 --root ... --archive ... .
The original records remain in place. Only regenerated matches live in
formal_correction. A corrected analysis never authorizes promotion.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import zipfile
from dataclasses import asdict
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from catan_coach.domain.campaign import TOURNAMENTS, Outcome, evaluate, matches
from catan_coach.engine.analysis_cache import write_cache
from catan_coach.engine.formal_boards import plan_boards
from catan_coach.engine.graph_corpus import digest
from catan_coach.engine.train_campaign import _inputs
from catan_coach.engine.v2_runner import ROOT, formal_report, freeze, manifest, play_batch, read
from catan_coach.v2 import _device, campaign_lock, verify_candidate


def verify_zip(path: Path, base: Path | None = None) -> tuple[str, dict[str, str]]:
    with path.open("rb") as handle:
        checksum = hashlib.file_digest(handle, "sha256").hexdigest()
    if checksum != path.with_suffix(".sha256").read_text().split()[0]:
        raise ValueError(f"archive checksum mismatch: {path}")
    with zipfile.ZipFile(path) as z:
        items: dict[str, str] = json.loads(z.read("_checksums.json"))
        if sorted(z.namelist()) != sorted([*items, "_checksums.json"]):
            raise ValueError("archive inventory mismatch")
        for key, h in items.items():
            if hashlib.sha256(z.read(key)).hexdigest() != h:
                raise ValueError(f"damaged archive item: {key}")
            if base is not None:
                rel = Path(key).relative_to(Path("data/v2") / base.name)
                if ".." in rel.parts:
                    raise ValueError("unsafe archive filename")
                if rel.as_posix() != "state.json" and digest(base / rel) != h:
                    raise ValueError(f"original input changed: {key}")
    return checksum, items


def close(root: Path, archive: Path) -> dict[str, Any]:
    if os.environ.get("PYTHONHASHSEED") != "0":
        raise ValueError("start with PYTHONHASHSEED=0")
    with campaign_lock(root):
        if (root / "pause.requested").exists():
            raise InterruptedError("pause requested")
        state = read(root / "state.json")
        if state.get("stage") != "formal" or state.get("device") != "cuda":
            raise ValueError("expected a CUDA formal run")
        if not (
            (
                state["state"] == "paused"
                and state.get("error") == "overlapping board in a formal experiment"
            )
            or (state["state"] == "complete" and state.get("corrected"))
        ):
            raise ValueError("not a completed collision incident")
        source_hash, source = verify_zip(archive / "source-before.zip")
        raw_hash, raw = verify_zip(archive / "run01-original.zip", root)
        model = root / "reference" / "model.txt"
        policy = verify_candidate(root)
        _, dataset = _inputs(root / "corpus")
        if read(root / "corpus" / "training" / "selection.json")["dataset"] != dataset:
            raise ValueError("unverified training dataset")
        pos = read(root / "positions" / "report.json")
        if not (pos["valid"] and pos["complete"] and pos["positions"] == 200):
            raise ValueError("incomplete paired study")
        device = _device("cuda")
        print("Raw archive, training, positions and frozen policy verified", flush=True)
        plan = plan_boards(root)
        maps = plan["assignments"]
        repairs = {k: v for k, v in maps.items() if int(k) != v["map_seed"]}
        if not repairs:
            raise ValueError("no reproducible map collision")
        old = []
        schedules = {}
        for name in TOURNAMENTS:
            cfg = read(root / name / "schedule.json")
            expected = manifest(name, model, policy, device)
            expected["code"] = {
                key: source["src/catan_coach/" + key]
                for key in expected["code"]
                if key != "engine/formal_boards.py"
            }
            if cfg != json.loads(json.dumps(expected)):
                raise ValueError(f"mismatched preregistration: {name}")
            for key, sha in cfg["code"].items():
                if key != "engine/graph_corpus.py" and digest(ROOT / key) != sha:
                    raise ValueError(f"unrelated engine change: {key}")
            schedules[name] = digest(root / name / "schedule.json")
            tables = matches(name)
            dest = root / name / "results"
            if {f.stem for f in dest.glob("*.json")} != {m.key for m in tables}:
                raise ValueError("expected every original game exactly once")
            for m in tables:
                f = dest / (m.key + ".json")
                if "data/v2/" + root.name + "/" + f.relative_to(root).as_posix() not in raw:
                    raise ValueError("missing archive row")
                row = read(f)
                if (
                    row["match"] != json.loads(json.dumps(asdict(m)))
                    or row.get("failure")
                    or row["winner"] not in range(4)
                    or row["board"] != maps[str(m.seed)]["original"]
                ):
                    raise ValueError(f"invalid original outcome {m.key}")
                old.append(Outcome(m, row["winner"]))
        correction = root / "formal_correction"
        freeze(root / "formal_boards.json", plan)
        receipt = {
            "protocol": plan["protocol"],
            "replacements": repairs,
            "original_raw_sha256": raw_hash,
            "original_source_sha256": source_hash,
            "schedules": schedules,
            "layout_sha256": digest(root / "formal_boards.json"),
            "policy": digest(policy),
            "reference": digest(model),
            "runtime": {
                k: digest(ROOT / k)
                for k in (
                    "engine/graph_corpus.py",
                    "engine/formal_boards.py",
                    "engine/v2_runner.py",
                    "close_v2.py",
                )
            },
        }
        freeze(correction / "plan.json", receipt)
        print("Frozen layout replacements", repairs, flush=True)
        original = evaluate(old)
        freeze(
            correction / "original.json",
            {
                **original,
                "valid": False,
                "qualifies": False,
                "reason": "reused board across different game seeds",
                "raw_games": len(old),
            },
        )
        changed = {}
        for name in TOURNAMENTS:
            jobs = [m for m in matches(name) if str(m.seed) in repairs]
            if not jobs:
                continue
            rows = play_batch(
                jobs, correction / name, model, policy, min(len(jobs), 2), device, maps
            )
            if any(x.get("failure") or x["winner"] not in range(4) for x in rows):
                raise ValueError("incomplete supplemental matches")
            for m in jobs:
                path = correction / name / "results" / (m.key + ".json")
                changed[m.key] = digest(path)
        freeze(correction / "replayed.json", changed)
        report = formal_report(root)
        if not report["valid"] or any(report["missing"].values()):
            raise ValueError("corrected schedule is not complete")
        report.update(
            corrected=True,
            original_valid=False,
            original_games=len(old),
            replays=len(changed),
            evaluated_games=len(old),
            distinct_boards=len({v["board"] for v in maps.values()}),
            correction_plan=digest(correction / "plan.json"),
            promotion_authorized=False,
            positions_qualify=pos["qualifies"],
        )
        for name in ("formal_report.json", "formal_summary.json"):
            freeze(root / name, report)
        if state["state"] != "complete":
            write_cache(
                root / "state.json",
                {
                    "stage": "formal",
                    "state": "complete",
                    "device": device,
                    "workers": state["workers"],
                    "pid": os.getpid(),
                    "time": datetime.now(UTC).isoformat(),
                    "corrected": True,
                    "qualifies": report["qualifies"],
                    "promotion_authorized": False,
                    "formal_report_sha256": digest(root / "formal_report.json"),
                },
            )
        print("Finished formal", {k: v for k, v in report.items() if k != "forecasts"}, flush=True)
        return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument("--archive", type=Path, required=True)
    args = parser.parse_args()
    close(args.root.resolve(), args.archive.resolve())
