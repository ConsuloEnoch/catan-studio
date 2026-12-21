"""Check paired decision sampling and recovery without launching a campaign."""

from pathlib import Path
from typing import Any

import numpy as np
import pytest
from catanatron.game import Game
from catanatron.models.enums import Action

from catan_coach.domain.campaign import Match
from catan_coach.engine import paired_positions as pp
from catan_coach.engine.graph_corpus import new_table
from catan_coach.engine.graph_features import graph_encoder
from catan_coach.engine.position import action_label
from catan_coach.models.gnn import initial_weights
from catan_coach.models.gnn_model import GnnModel

pytestmark = pytest.mark.engine
MODEL = Path(__file__).resolve().parents[1] / "model.txt"


def _policy(folder: Path) -> Path:
    layout = graph_encoder().layout
    model = GnnModel(
        layout,
        initial_weights(layout, 2),
        np.zeros(layout.global_dim, np.float32),
        np.ones(layout.global_dim, np.float32),
        graph=True,
    )
    path = folder / "candidate.npz"
    model.save(path)
    return path


def _board() -> Game:
    return new_table(Match("positions", "reserve", "formal", 950000, 0, ("vfp",) * 4), MODEL)


def _case(group: str, number: int, changed: bool) -> dict[str, Any]:
    return {
        "group": group,
        "board": f"{group}/{number}",
        "found": True,
        "complete": True,
        "search24": {"top": "stable"},
        "gnn": {"top": "new" if changed else "stable"},
        "outcomes": [[0, 1]] * 32 if changed else [],
    }


def test_board_is_the_paired_unit_and_equal_actions_contribute_zero() -> None:
    rows = [_case(group, i, i < 25) for group in pp.GROUPS for i in range(50)]
    result = pp._summarize(rows, 50, 32)
    assert result["positions"] == 200
    assert result["disagreements"] == 100
    assert result["continuation_pairs"] == 3200
    assert result["difference"][0] == 0.5
    assert result["valid"] and result["qualifies"]
    assert not pp._summarize(rows[:-1], 50, 32)["qualifies"]
    rows[0]["outcomes"][0] = [None, 0]
    dropped = pp._summarize(rows, 50, 32)
    assert dropped["dropped_pairs"] == 1 and not dropped["valid"]
    with pytest.raises(ValueError, match="twice"):
        pp._summarize(rows + rows[:1], 50, 32)


def test_identical_choices_do_not_establish_an_improvement() -> None:
    rows = [_case(group, i, False) for group in pp.GROUPS for i in range(50)]
    summary = pp._summarize(rows, 50, 32)
    assert summary["valid"] and not summary["qualifies"]
    assert summary["difference"] == [0, 0, 0]
    assert summary["continuation_pairs"] == 0


def test_redeal_is_independent_of_the_actual_deck_and_roll_stream() -> None:
    game = _board()
    while game.state.is_initial_build_phase:
        game.execute(game.playable_actions[0])
    before = game.state.random.getstate()
    first = pp._world(game, "pair 7")
    assert game.state.random.getstate() == before
    game.state.development_listdeck.reverse()
    game.state.random.seed(19)
    second = pp._world(game, "pair 7")
    assert first.state.development_listdeck == second.state.development_listdeck
    assert first.state.player_state == second.state.player_state
    # Play the same first action twice on the same world, with independent copies.
    state = first.state.random.getstate()
    assert pp._continue(first, first.playable_actions[0], "stream") == pp._continue(
        first, first.playable_actions[0], "stream"
    )
    assert first.state.random.getstate() == state


def test_interrupted_point_resumes_at_the_next_pair(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    game = _board()
    moves = list(game.playable_actions[:2])
    job = pp._Job(tmp_path, MODEL, tmp_path / "unused.npz", "road_race", 950000, 3, "record")
    meta: dict[str, Any] = {"board": "board", "ply": 0, "actor": "BLUE"}
    for key, act in zip(("search24", "gnn"), moves, strict=True):
        meta[key] = {"chosen": action_label(act), "top": action_label(act), "visits": {}}
    monkeypatch.setattr(pp, "_find", lambda _: game)
    monkeypatch.setattr(pp, "_choices", lambda *_: (moves, meta))
    calls = []

    def simulate(world: Game, action: Action, stream: str) -> int:
        calls.append(stream)
        if len(calls) == 3:
            raise RuntimeError("interrupted")
        return int(action == moves[1])

    monkeypatch.setattr(pp, "_continue", simulate)
    with pytest.raises(RuntimeError, match="interrupted"):
        pp._run(job)
    partial = pp._load(job)
    assert partial and not partial["complete"] and partial["outcomes"] == [[0, 1]]
    done = pp._run(job)
    assert done["complete"] and done["outcomes"] == [[0, 1]] * 3
    assert pp._run(job) == done and len(calls) == 7
    assert calls.count("paired-v2/950000/0") == 2


def test_small_fixed_budget_run_is_reusable_but_never_a_formal_pass(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("PYTHONHASHSEED", "0")
    policy = _policy(tmp_path)
    result = pp.evaluate_positions(
        tmp_path, MODEL, policy, workers=1, pairs=1, per_group=1, max_attempts=1
    )
    assert 1 <= result["positions"] <= 4 and not result["qualifies"]
    assert all(row["attempts"] == 1 for row in result["groups"].values())
    monkeypatch.setattr(pp, "_find", lambda *_: pytest.fail("completed point ran twice"))
    assert (
        pp.evaluate_positions(
            tmp_path, MODEL, policy, workers=1, pairs=1, per_group=1, max_attempts=1
        )
        == result
    )
    with pytest.raises(ValueError, match="frozen"):
        pp.evaluate_positions(
            tmp_path, MODEL, policy, workers=1, pairs=2, per_group=1, max_attempts=1
        )


def test_insufficient_eligible_boards_fail_explicitly(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("PYTHONHASHSEED", "0")
    monkeypatch.setattr(pp, "_find", lambda _: None)
    report = pp.evaluate_positions(tmp_path, MODEL, _policy(tmp_path), workers=1, max_attempts=1)
    assert not report["complete"] and not report["valid"] and not report["qualifies"]
    assert report["positions"] == 0 and report["requested"] == 200
    assert report["difference"] is None
