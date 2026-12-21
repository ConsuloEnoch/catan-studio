"""Local V2 campaign. Run via python -m catan_coach.v2. Never auto-promote."""

from __future__ import annotations

import argparse
import json
import os
import shutil
import sys
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from importlib import import_module
from importlib.util import find_spec
from pathlib import Path
from typing import Any

from catan_coach.domain.campaign import BOARDS, TOURNAMENTS, matches
from catan_coach.engine.analysis_cache import write_cache
from catan_coach.engine.graph_corpus import digest
from catan_coach.engine.v2_runner import (
    ROOT,
    SOURCE_FILES,
    checked_index,
    formal_report,
    freeze,
    freeze_model,
    manifest,
    read,
    run_stage,
)

STEPS = ("smoke", "pilot", "pilot-train", "corpus", "train", "positions", "formal")


def _device(requested: str) -> str:
    """Use local wheels in the controller and its spawned children. Never demote CUDA."""
    local = ROOT.parents[1] / "data" / "v2"
    for name in ("gpu-libs", "train-libs", "train-deps"):
        path = str(local / name)
        if Path(path).is_dir() and path not in sys.path:
            sys.path.insert(0, path)
    if requested not in ("cpu", "cuda", "auto"):
        raise ValueError("invalid device")
    if requested == "cpu":
        if find_spec("torch") is None and (local / "torch").is_dir():
            sys.path.insert(0, str(local / "torch"))
        return "cpu"
    try:
        torch = import_module("torch")
        if not torch.cuda.is_available() or find_spec("cupy") is None:
            raise RuntimeError("CUDA PyTorch and CuPy are required")
        print(f"CUDA: {torch.cuda.get_device_name(0)}, torch={torch.__version__}", flush=True)
        return "cuda"
    except (ImportError, OSError, RuntimeError) as exc:
        if requested == "auto":
            return _device("cpu")
        raise RuntimeError(f"CUDA required, no CPU fallback: {exc}") from exc


@contextmanager
def campaign_lock(folder: Path) -> Iterator[None]:
    """OS file lock releases on crash. A stale PID file never blocks resume."""
    folder.mkdir(parents=True, exist_ok=True)
    with (folder / "campaign.lock").open("a+b") as handle:
        if not handle.tell():
            handle.write(b"0")
            handle.flush()
        handle.seek(0)
        try:
            if sys.platform == "win32":
                import msvcrt

                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl

                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as exc:
            raise RuntimeError("campaign already has an active writer") from exc
        yield


def status(root: Path) -> dict[str, Any]:
    data = read(root / "state.json") if (root / "state.json").is_file() else {}
    data["pause_requested"] = (root / "pause.requested").is_file()
    for stage in (*BOARDS, *TOURNAMENTS):
        folder = root / stage
        files = list((folder / "results").glob("*.json"))
        data[stage] = {
            "results": len(files),
            "scheduled": len(matches(stage)),
            "retries": len(list((folder / "failures").glob("*.json"))),
        }
        if (folder / "index.json").exists():
            index = read(folder / "index.json")
            data[stage].update(
                {k: index[k] for k in ("games", "boards", "examples", "dropped", "size_bytes")}
            )
    data["positions"] = len(list((root / "positions" / "results").glob("*.json")))
    return data


def _completed_smoke(root: Path, model: Path) -> bool:
    # A pilot may predate final training code. Reuse only a complete, verified pilot.
    folder = root / "smoke"
    if not (folder / "index.json").is_file():
        return False
    index = read(folder / "index.json")
    plan = read(folder / "schedule.json")
    expected = manifest("smoke", model, None)
    for key in ("stage", "engine", "schema", "reference", "calibration", "schedule"):
        if plan[key] != json.loads(json.dumps(expected[key])):
            raise ValueError("unrelated pilot")
    rows = [read(folder / "results" / (m.key + ".json")) for m in matches("smoke")]
    if any(
        r["match"] != m or r["winner"] is None for r, m in zip(rows, plan["schedule"], strict=True)
    ):
        raise ValueError("incomplete smoke results")
    checked = checked_index(rows, folder)
    if any(index[k] != checked[k] for k in ("shards", "examples", "boards", "board_ids", "games")):
        raise ValueError("invalid smoke results")
    return True


def _verified_legacy_pilot(root: Path, model: Path) -> bool:
    """A finished pre-CUDA pilot can be consumed, never extended with new code."""
    folder = root / "pilot"
    if not (folder / "index.json").is_file():
        return False
    plan = read(folder / "schedule.json")
    if "device" in plan:
        return False
    expected = manifest("pilot", model, None)
    snapshot = folder / "runtime" / "catan_coach"
    expected["code"] = {name: digest(snapshot / name) for name in SOURCE_FILES}
    del expected["device"]
    if plan != json.loads(json.dumps(expected)):
        raise ValueError("legacy pilot schedule or archived source changed")
    from catan_coach.engine.train_campaign import _inputs

    _inputs(folder)
    return True


def verify_candidate(root: Path) -> Path:
    policy = root / "candidate.npz"
    selection = read(root / "corpus" / "training" / "selection.json")
    if digest(policy) != selection["model_sha256"]:
        raise ValueError("candidate changed")
    return policy


def _run_step(root: Path, stage: str, model: Path, workers: int, device: str) -> dict[str, Any]:
    if stage in BOARDS:
        if stage == "smoke" and _completed_smoke(root, model):
            return {"verified": 40}
        if stage == "pilot" and _verified_legacy_pilot(root, model):
            index = read(root / stage / "index.json")
            return {
                **{k: v for k, v in index.items() if k not in ("shards", "board_ids")},
                "verified": len(matches(stage)),
                "device": "cpu",
            }
        return run_stage(root, stage, model, workers, device=device)
    if stage in ("pilot-train", "train"):
        from catan_coach.engine.policy_eval import evaluate_frozen
        from catan_coach.engine.train_campaign import train_campaign

        pilot = stage == "pilot-train"
        summary = train_campaign(root, pilot=pilot, device=device)
        evaluation = evaluate_frozen(root, pilot=pilot, device=device)
        if device == "cuda":
            import_module("torch").cuda.empty_cache()
        return {
            "policy": summary["policy"],
            "sha256": summary["sha256"],
            device: evaluation[device],
        }
    policy = verify_candidate(root)
    if stage == "positions":
        from catan_coach.engine.paired_positions import evaluate_positions

        return evaluate_positions(root, model, policy, workers=workers, device=device)
    if stage != "formal":
        raise ValueError(stage)
    from catan_coach.engine.formal_boards import plan_boards

    freeze(root / "formal_boards.json", plan_boards(root))
    # Preregister all three schedules before reading any outcomes.
    for name in TOURNAMENTS:
        freeze(root / name / "schedule.json", manifest(name, model, policy, device))
    for name in TOURNAMENTS:
        run_stage(root, name, model, workers, policy, device)
    report = formal_report(root)
    write_cache(root / "formal_report.json", report)
    return report


def run(root: Path, stage: str, workers: int, device: str, reference: Path) -> None:
    if os.environ.get("PYTHONHASHSEED") != "0":
        raise ValueError("start Python with PYTHONHASHSEED=0")
    if not 1 <= workers <= 32:
        raise ValueError("workers must be in 1..32")

    def progress(step: str, state: str, **fields: Any) -> None:
        write_cache(
            root / "state.json",
            {
                "stage": step,
                "state": state,
                "pid": os.getpid(),
                "time": datetime.now(UTC).isoformat(),
                "workers": workers,
                "device": device,
                **fields,
            },
        )

    with campaign_lock(root):
        if (root / "formal_correction" / "plan.json").is_file():
            raise RuntimeError("This frozen campaign uses the separate close_v2 recovery command.")
        try:
            device = _device(device)
        except Exception as exc:
            progress(stage, "paused", error=str(exc))
            raise
        (root / "pause.requested").unlink(missing_ok=True)
        model = freeze_model(root, reference)
        for step in STEPS if stage == "all" else (stage,):
            if (root / "pause.requested").is_file():
                progress(step, "paused")
                return
            if shutil.disk_usage(root).free < 2 * 1024**3:
                progress(step, "paused", error="insufficient disk space")
                raise RuntimeError("less than 2 GiB free; preserve completed shards")
            progress(step, "running")
            print(f"Starting {step} (device={device})", flush=True)
            try:
                summary = _run_step(root, step, model, workers, device)
                write_cache(root / f"{step}_summary.json", summary)
                progress(step, "complete")
            except InterruptedError:
                progress(step, "paused")
                return
            except BaseException as error:
                progress(step, "paused", error=str(error))
                raise
            print(f"Finished {step}", flush=True)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("stage", choices=(*STEPS, "all", "status", "pause"))
    parser.add_argument("--out", type=Path, default=Path("data/v2/run01"))
    parser.add_argument("--workers", type=int, default=5)
    parser.add_argument("--device", choices=("auto", "cpu", "cuda"), default="cuda")
    parser.add_argument("--model", type=Path, default=ROOT.parents[1] / "model.txt")
    args = parser.parse_args()
    if args.stage == "status":
        print(json.dumps(status(args.out), indent=2))
    elif args.stage == "pause":
        (args.out / "pause.requested").touch()
        print("Pause requested. In-flight games and training steps may still finish.")
    else:
        run(args.out.resolve(), args.stage, args.workers, args.device, args.model.resolve())


if __name__ == "__main__":
    main()
