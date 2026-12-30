"""Collect trace metrics from the isolated 2.1.0 / 2.1.1 browser regression."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
from statistics import median

ROOT = Path(__file__).resolve().parents[1]
QA = ROOT / "build/qa"


def read(file: str):
    return json.loads((QA / file).read_text(encoding="utf8"))


def combined(key: str):
    traces = read(f"release-paired-{key}/summary.json")
    runs = [read(f"release-live-{key}-{k}/live.json") for k in range(1, 4)]
    assert len(traces) == 6 and all(len(v) == 2 for v in runs)
    data = {}
    for name in ["classic", "sea"]:
        stationary = [row for row in traces if row["edition"] == name]
        steps = [x for group in runs for x in group if x["sea"] == (name == "sea")]
        assert len(stationary) == len(steps) == 3
        assert all(r["startedOnBuild"] and r["stress"]["moves"] == 160 for r in stationary)
        assert all(r["accidental"] == 0 and not r["errors"] for r in stationary)
        assert all(r["seq"] == 16 for r in steps)
        record = {
            "pan_from_build_px": [r["panDistance"] for r in stationary],
            "follow_one_finger_px": [r["followDistance"] for r in stationary],
            "pinch_anchor_error_px": [r["anchorError"] for r in stationary],
            "round_trip_error_px": [r["roundTrip"] for r in stationary],
            "read_calls": [r["stress"]["reads"] for r in stationary],
            "style_writes": [r["stress"]["cssWrites"] for r in stationary],
            "script_ms": [r["stress"]["ScriptDuration"] for r in stationary],
            "swipe_clicks": [r["accidental"] for r in stationary],
            "sync_board_rebuilds": [s["during"]["boardRebuilds"] for s in steps],
            "sync_long_tasks": [s["during"]["longTasks"] for s in steps],
            "sync_peak_frame_gap_ms": [s["during"]["max"] for s in steps],
            "sync_catch_up_after_release_ms": [s["caught"] for s in steps],
        }
        data[name] = dict(trials=record, median={k: median(v) for k, v in record.items()})
        if key == "new":
            assert max(record["round_trip_error_px"]) < 3 and max(record["read_calls"]) <= 6
            assert max(record["sync_board_rebuilds"]) == 0
    return data


def main():
    artifact = ROOT / "release/CatanStudio.exe"
    live = read("maps-checked/charts.json")
    actions = read("final-actions/actions.json")
    engines = read("final-platform/checks.json")
    assert len({row["label"] for row in live}) == 30
    assert len(actions) == 6 and all(s["pendingDistance"] > 25 and s["moves"] == 2 for s in actions)
    assert len(engines) == 4 and all(s["restored"] == 2 and not s["problems"] for s in engines)
    report = {
        "version": "2.1.1",
        "sha256": hashlib.sha256(artifact.read_bytes()).hexdigest(),
        "baseline_sha256": hashlib.sha256((QA / "baseline/previous.exe").read_bytes()).hexdigest(),
        "method": dict(
            viewport=[390, 844],
            device_scale_factor=2.5,
            cpu_slowdown=4,
            engine="Chrome",
            trials=3,
            simultaneous_room_actions=16,
        ),
        "2.1.0": combined("old"),
        "2.1.1": combined("new"),
        "chromium_and_webkit": engines,
        "network_pending": actions,
        "chart_coverage": live,
    }
    print(report["sha256"])
    for version in ("2.1.0", "2.1.1"):
        for edition, part in report[version].items():
            print(version, edition, part["median"])
    (ROOT / "docs/手机触控数据.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n"
    )


if __name__ == "__main__":
    main()
