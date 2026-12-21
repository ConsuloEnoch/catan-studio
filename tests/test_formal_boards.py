"""A seed is not a guarantee of board independence."""

from pathlib import Path

import pytest

from catan_coach.engine.formal_boards import assign_maps, board_id, validate_map
from catan_coach.engine.v2_runner import freeze

pytestmark = pytest.mark.engine


def test_real_run01_collision_only_moves_later_layout() -> None:
    a, b = 910717, 910752
    assert board_id(a) == board_id(b)
    plan = assign_maps([b, a, a, b], set())
    assert plan == assign_maps([a, b], set())
    assert plan[str(a)]["map_seed"] == a
    assert plan[str(b)]["map_seed"] == b + 1_000_000
    assert plan[str(a)]["board"] != plan[str(b)]["board"]
    row = {"match": {"seed": b}, "board": board_id(b)}
    with pytest.raises(ValueError, match="layout"):
        validate_map(row, plan)
    fixed = {**row, "map_seed": b + 1_000_000, "board": board_id(b + 1_000_000)}
    validate_map(fixed, plan)
    with pytest.raises(ValueError, match="layout"):
        validate_map({**fixed, "board": board_id(b)}, plan)


def test_replacement_does_not_claim_reserved_or_future_maps(tmp_path: Path) -> None:
    layouts = {1: "train", 2: "stay", 1_000_001: "stay", 2_000_001: "positions", 3_000_001: "fresh"}
    plan = assign_maps([2, 1, 2], {"train", "positions"}, layouts.__getitem__)
    assert plan["1"]["map_seed"] == 3_000_001
    assert plan["2"]["map_seed"] == 2
    freeze(tmp_path / "plan.json", plan)
    with pytest.raises(ValueError, match="mismatch"):
        freeze(tmp_path / "plan.json", {"1": plan["2"]})


def test_exhaustion_fails_closed() -> None:
    with pytest.raises(ValueError, match="no distinct"):
        assign_maps([10, 11], set(), lambda _: "constant")
