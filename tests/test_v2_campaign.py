"""Frozen campaign schedules, validity boundaries and resumption without playing games."""

from __future__ import annotations

import json
from collections import Counter, defaultdict
from concurrent.futures import Future
from dataclasses import asdict, replace
from pathlib import Path
from typing import Any

import pytest

from catan_coach.domain.campaign import (
    SPLITS,
    TOURNAMENTS,
    Match,
    Outcome,
    evaluate,
    matches,
)

TABLES = {
    "A": ("vfp",) * 4,
    "B": ("master",) * 4,
    "C": ("master", "search8", "search24", "vfp"),
    "D": ("search8", "search24", "ab1", "ab2"),
    "E": ("explore", "master", "search24", "vfp"),
}


@pytest.mark.parametrize(
    ("stage", "groups", "board_count"),
    [
        ("smoke", {"C": 16, "D": 12, "E": 12}, 10),
        ("pilot", {"A": 152, "B": 100, "C": 124, "D": 76, "E": 48}, 314),
        ("corpus", {"A": 3000, "B": 2000, "C": 2500, "D": 1500, "E": 1000}, 6250),
    ],
)
def test_quotas_rotate_each_mixed_board_and_split_it_once(
    stage: str, groups: dict[str, int], board_count: int
) -> None:
    games = matches(stage)
    assert games == matches(stage)
    assert Counter(g.group for g in games) == groups
    assert len({g.key for g in games}) == len(games)
    boards: dict[int, list[Match]] = defaultdict(list)
    for game in games:
        boards[game.seed].append(game)
    assert len(boards) == board_count
    for block in boards.values():
        assert len({(g.group, g.split) for g in block}) == 1
        table = TABLES[block[0].group]
        rotations = 1 if len(set(table)) == 1 else 4
        assert sorted(g.rotation for g in block) == list(range(rotations))
        for g in block:
            r = g.rotation
            assert g.players == table[r:] + table[:r]
        if rotations == 4:
            for seat in range(4):
                assert {g.players[seat] for g in block} == set(table)
    if stage == "corpus":
        assert Counter(g.split for g in games) == {
            "train": 7000,
            "dev": 1000,
            "calibration": 1000,
            "report": 1000,
        }
        assert Counter(block[0].split for block in boards.values()) == {
            "train": 4375,
            "dev": 625,
            "calibration": 625,
            "report": 625,
        }


def test_reserves_have_disjoint_seeds_and_preserve_group_split_and_seating() -> None:
    used = {g.seed for stage in TOURNAMENTS for g in matches(stage)}
    for stage in ("smoke", "pilot", "corpus"):
        originals = matches(stage)
        for attempt in range(3):
            replacement = matches(stage, attempt)
            seeds = {g.seed for g in replacement}
            assert seeds.isdisjoint(used)
            used.update(seeds)
            assert replacement == [
                replace(m, seed=m.seed + 100000 * attempt, attempt=attempt) for m in originals
            ]
    for stage in TOURNAMENTS:
        with pytest.raises(ValueError, match="fixed"):
            matches(stage, 1)
    with pytest.raises(ValueError):
        matches("corpus", 3)


def test_formal_pairs_match_boards_and_candidate_seats_but_have_unique_result_keys() -> None:
    plans = {stage: matches(stage) for stage in TOURNAMENTS}
    assert len({m.key for games in plans.values() for m in games}) == 6000
    assert len({m.seed for games in plans.values() for m in games}) == 4000
    for stage, games in plans.items():
        assert len(games) == len({m.seed for m in games}) == 2000
        assert Counter(m.candidate for m in games) == {seat: 500 for seat in range(4)}
        for i in range(0, 2000, 4):
            assert {m.candidate for m in games[i : i + 4]} == set(range(4))
        for m in games:
            assert m.split == "formal" and m.attempt == 0
            assert m.players[m.candidate] == ("search24" if stage == "anchor_stable" else "gnn")
            opponents = [p for seat, p in enumerate(m.players) if seat != m.candidate]
            assert opponents == ["search24" if stage == "challenge" else "vfp"] * 3
    assert [m.pair for m in plans["anchor_stable"]] == [m.pair for m in plans["anchor_gnn"]]


@pytest.fixture(scope="module")
def complete() -> tuple[Outcome, ...]:
    """Exactly 538 challenge wins and identical results against fixed opponents."""
    return tuple(
        Outcome(
            m, m.candidate if i < (538 if stage == "challenge" else 1000) else (m.candidate + 1) % 4
        )
        for stage in TOURNAMENTS
        for i, m in enumerate(matches(stage))
    )


def test_challenge_needs_both_wilson_bounds_and_a_passing_anchor(
    complete: tuple[Outcome, ...],
) -> None:
    report = evaluate(complete[::-1])
    assert report["valid"] and report["qualifies"]
    assert report["challenge_wins"] == 538
    assert report["anchor_difference"] == [0.0, 0.0, 0.0]

    # 537/1980 clears the completed-game bar, 537/2000 fails the losses bar.
    changed = list(complete)
    changed[0] = replace(changed[0], winner=(changed[0].match.candidate + 1) % 4)
    for i in range(1980, 2000):
        changed[i] = replace(changed[i], winner=None)
    report = evaluate(changed)
    assert report["valid"] and report["completed"] == 1980
    completed, losses = report["completed_lower"], report["losses_lower"]
    assert isinstance(completed, float) and completed > 0.25
    assert isinstance(losses, float) and losses <= 0.25
    assert not report["qualifies"]
    changed[1979] = replace(changed[1979], winner=None)
    assert not evaluate(changed)["valid"]

    worse = list(complete)
    for i in range(4000, 4200):
        worse[i] = replace(worse[i], winner=(worse[i].match.candidate + 1) % 4)
    report = evaluate(worse)
    assert report["valid"] and not report["qualifies"]


def test_anchor_drops_are_counted_adversarially_in_the_original_2000_pairs(
    complete: tuple[Outcome, ...],
) -> None:
    changed = list(complete)
    # Remove a stable loss and a GNN win on two different boards.
    for i in (3999, 4000):
        changed[i] = replace(changed[i], winner=None)
    result = evaluate(changed)
    assert result["valid"]
    interval = result["anchor_difference"]
    assert isinstance(interval, list) and interval[0] == pytest.approx(-2 / 2000)
    assert result["missing"] == {"challenge": 0, "anchor_stable": 1, "anchor_gnn": 1}


def test_missing_record_is_not_a_recorded_drop_and_technical_failure_blocks_promotion(
    complete: tuple[Outcome, ...],
) -> None:
    for i in (1999, 3999, 5999):
        absent = evaluate(complete[:i] + complete[i + 1 :])
        assert not absent["valid"] and not absent["qualifies"]
    failed = evaluate((*complete[:-1], replace(complete[-1], winner=None, failure=True)))
    assert not failed["valid"] and not failed["qualifies"]


def test_unknown_duplicate_or_bad_winner_cannot_enter_a_formal_report(
    complete: tuple[Outcome, ...],
) -> None:
    first = complete[0]
    for invalid in (
        first,
        replace(first, match=replace(first.match, candidate=(first.match.candidate + 1) % 4)),
        replace(first, winner=4),
    ):
        with pytest.raises(ValueError):
            evaluate([invalid, first])


def _fixture_row(folder: Path, m: Match) -> dict[str, Any]:
    from catan_coach.engine.analysis_cache import write_cache
    from catan_coach.engine.graph_corpus import digest

    shard = folder / m.split / f"{m.key}.npz"
    shard.parent.mkdir(exist_ok=True, parents=True)
    shard.write_bytes(m.key.encode())
    result = {
        "match": json.loads(json.dumps(asdict(m))),
        "board": f"board-{m.seed}",
        "winner": 0,
        "sha256": digest(shard),
        "seconds": 1.0,
        "examples": 2,
        "bytes": shard.stat().st_size,
    }
    write_cache(folder / "results" / f"{m.key}.json", result)
    return result


@pytest.mark.engine
def test_resume_only_submits_the_missing_result_and_checks_reused_shards(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from catan_coach.engine import v2_runner as runner

    first, second = matches("smoke")[:2]
    submitted = []

    class Pool:
        def __init__(self, *, max_workers: int) -> None:
            assert max_workers == 1

        def __enter__(self) -> Pool:
            return self

        def __exit__(self, *args: object) -> None:
            pass

        def submit(
            self, fn: object, m: Match, folder: Path, *args: object
        ) -> Future[dict[str, Any]]:
            submitted.append(m.key)
            f: Future[dict[str, Any]] = Future()
            f.set_result(_fixture_row(folder, m))
            return f

    monkeypatch.setattr(runner, "ProcessPoolExecutor", Pool)
    _fixture_row(tmp_path, first)
    (tmp_path / "results" / f"{second.key}.json.tmp").write_text("partial", encoding="utf-8")

    def run() -> list[dict[str, Any]]:
        return runner.play_batch([first, second], tmp_path, tmp_path / "model.txt", None, 1)

    assert run() == run()
    assert submitted == [second.key]
    (tmp_path / first.split / f"{first.key}.npz").write_bytes(b"changed")
    with pytest.raises(ValueError, match="damaged"):
        run()


@pytest.mark.engine
def test_duplicate_rotation_and_cross_split_board_are_rejected(tmp_path: Path) -> None:
    from catan_coach.engine.v2_runner import checked_index

    first = matches("smoke")[0]
    row = _fixture_row(tmp_path, first)
    with pytest.raises(ValueError):
        checked_index([row, row], tmp_path)
    different_split = _fixture_row(
        tmp_path, replace(first, rotation=(first.rotation + 1) % 4, split="dev")
    )
    with pytest.raises(ValueError):
        checked_index([row, different_split], tmp_path)


@pytest.mark.engine
def test_dropped_rotation_replaces_the_whole_block_and_reserves_never_change_quotas(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from catan_coach.engine import v2_runner as runner

    monkeypatch.setenv("PYTHONHASHSEED", "0")
    plan = matches("pilot")
    target = next(m for m in plan if m.group == "C")
    calls: list[list[Match]] = []
    accepted: list[dict[str, Any]] = []

    def batch(todo: list[Match], *args: object) -> list[dict[str, Any]]:
        calls.append(todo)
        return [
            {
                "match": asdict(m),
                "winner": None
                if (
                    m.attempt < 2 and m.seed == target.seed + m.attempt * 100000 and m.rotation == 0
                )
                else 1,
            }
            for m in todo
        ]

    def index(rows: list[dict[str, Any]], folder: Path) -> dict[str, Any]:
        accepted.extend(rows)
        return {
            "games": len(rows),
            "board_ids": [],
            "shards": {s: [r for r in rows if r["match"]["split"] == s] for s in SPLITS},
        }

    monkeypatch.setattr(runner, "play_batch", batch)
    monkeypatch.setattr(runner, "manifest", lambda *_: {"example": "pilot"})
    monkeypatch.setattr(runner, "checked_index", index)
    summary = runner.run_stage(tmp_path, "pilot", tmp_path / "model.txt", 1)
    assert [len(c) for c in calls] == [500, 4, 4]
    assert (summary["games"], summary["attempts"], summary["dropped"]) == (500, 508, 2)
    assert summary["split_counts"] == [sum(m.split == s for m in plan) for s in SPLITS]
    for attempt, block in enumerate(calls[1:], start=1):
        assert {m.rotation for m in block} == set(range(4))
        assert all(
            (m.seed, m.group, m.split)
            == (target.seed + 100000 * attempt, target.group, target.split)
            for m in block
        )
    kept = Counter(r["match"]["seed"] for r in accepted)
    assert kept[target.seed] == kept[target.seed + 100000] == 0
    assert kept[target.seed + 200000] == 4


@pytest.mark.engine
def test_formal_report_rejects_mismatched_boards_on_an_anchor_pair(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from catan_coach.engine import v2_runner as runner
    from catan_coach.engine.analysis_cache import write_cache

    # Exercise the file-level pairing check before any aggregate is computed.
    monkeypatch.setattr(runner, "matches", lambda stage: matches(stage)[:1])
    for stage in TOURNAMENTS:
        game = matches(stage)[0]
        write_cache(
            tmp_path / stage / "results" / f"{game.key}.json",
            {"match": asdict(game), "winner": 0, "board": f"map-{stage}", "estimates": []},
        )
    with pytest.raises(ValueError):
        runner.formal_report(tmp_path)
