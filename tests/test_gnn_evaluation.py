"""Teacher-only probability diagnostics and CPU scope checks."""

from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pytest

from catan_coach.engine.graph_features import schema_id
from catan_coach.engine.policy_eval import _teacher_choices

pytestmark = pytest.mark.engine


def _trace(path: Path, *, split: str = "report", winner: int = 2) -> None:
    # Rows include an unscored two-way choice, a forced move, one visited
    # search choice, a proof, and an exploratory decision. All use seed 71.
    np.savez(
        path,
        schema=schema_id(),
        split=split,
        winner=winner,
        teachers=["vfp", "master", "search24", "explore"],
        actor=[0, 1, 2, 2, 3],
        board_seeds=np.full(5, 71),
        offsets=[0, 2, 3, 6, 8, 10],
        chosen=[1, 0, 1, 0, 1],
        visits=[-1, -1, -1, 2, 12, 10, 0, 0, -1, -1],
        verified=[0, 0, 0, 0, 0, 0, 1, 0, 0, 0],
        initial=[-1, -1, -1, 0.1, 0.6, 0.4, 1, 0.6, 0.9, 0.2],
        values=[-1, -1, -1, 0.2, 0.8, 0.3, 1, 0.6, 0.9, 0.2],
    )


def test_actual_played_teacher_estimates_are_paired_by_board(tmp_path: Path) -> None:
    first, second = tmp_path / "a.npz", tmp_path / "b.npz"
    _trace(first)
    _trace(second)
    result = _teacher_choices([first, second])
    json.dumps(result, allow_nan=False)
    assert result["source"] == "teacher_actual_actions_only"
    assert result["counts"] == {
        "plies": 10,
        "forced": 2,
        "no_estimate": 2,
        "scored": 6,
        "chosen_unvisited": 2,
        "verified": 2,
    }
    assert result["all"]["games"] == 2 and result["all"]["boards"] == 1
    assert result["all"]["initial"]["brier_score"] == pytest.approx((0.4**2 + 0.2**2) / 3)
    assert result["all"]["after_search"]["brier_score"] == pytest.approx((0.2**2 + 0.2**2) / 3)
    assert result["searched_unproven"]["decisions"] == 2
    interval = result["searched_unproven"]["brier_difference_after_minus_initial"]
    assert interval["point"] == pytest.approx(0.2**2 - 0.4**2)
    assert interval["lower"] == interval["upper"]
    assert result["by_teacher"]["explore"]["decisions"] == 2


def test_unavailable_estimates_are_not_silently_treated_as_zero(tmp_path: Path) -> None:
    path = tmp_path / "bad.npz"
    _trace(path, split="train")
    with pytest.raises(ValueError, match="split"):
        _teacher_choices([path])
    assert _teacher_choices([])["all"]["decisions"] == 0
