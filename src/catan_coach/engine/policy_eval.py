"""Measure teacher forecast quality and frozen policy latency separately.

The stored posterior is the *teacher's* estimate for its actual action. GNN
priorities are not win probabilities and never enter these Brier scores.
"""

from __future__ import annotations

import os
import platform
from collections import Counter
from dataclasses import asdict
from pathlib import Path
from time import perf_counter
from typing import Any

import numpy as np
from catanatron.game import TURNS_LIMIT, Game
from catanatron.players.value import ValueFunctionPlayer

from catan_coach.domain.calibration import calibration_report, game_brier_difference
from catan_coach.engine.analysis_cache import write_cache
from catan_coach.engine.board import corpus_map
from catan_coach.engine.corpus import COLORS
from catan_coach.engine.graph_corpus import digest
from catan_coach.engine.graph_features import schema_id
from catan_coach.engine.graph_policy import GraphPolicy
from catan_coach.engine.position import action_label
from catan_coach.engine.trades import listed_actions
from catan_coach.engine.train_campaign import _inputs, _load
from catan_coach.engine.v2_runner import read


def _comparison(x: np.ndarray) -> dict[str, Any]:
    """Pair forecasts within decisions, then resample entire board groups."""
    if len(x) == 0:
        return {"decisions": 0, "games": 0, "boards": 0}
    seeds, games, target, initial, final = x[:, :5].T
    boards, group, counts = np.unique(seeds, return_inverse=True, return_counts=True)

    def means(pred: np.ndarray) -> np.ndarray:
        return np.asarray(np.bincount(group, weights=np.square(pred - target)) / counts)

    interval = game_brier_difference(means(final), means(initial), counts, seed=0)
    return {
        "decisions": len(x),
        "games": int(np.unique(games).size),
        "boards": len(boards),
        "initial": asdict(calibration_report(initial, target)),
        "after_search": asdict(calibration_report(final, target)),
        "brier_difference_after_minus_initial": asdict(interval),
    }


def _teacher_choices(files: list[Path]) -> dict[str, Any]:
    """Use the teacher's own legal offsets, not the augmented Studio offer menu."""
    examples = []
    names = []
    counts: Counter[str] = Counter()
    for game_id, path in enumerate(files):
        with np.load(path, allow_pickle=False) as row:
            if row["schema"].item() != schema_id() or row["split"].item() != "report":
                raise ValueError(f"unexpected evaluation split or schema in {path}")
            seats = row["actor"]
            winner = row["winner"].item()
            offsets, chosen = row["offsets"], row["chosen"]
            count = len(seats)
            if (
                seats.shape != (count,)
                or winner not in range(4)
                or offsets.shape != (count + 1,)
                or offsets[0] != 0
                or chosen.shape != (count,)
                or chosen.dtype.kind not in "iu"
                or offsets.dtype.kind not in "iu"
                or np.any((seats < 0) | (seats >= 4))
                or np.any((chosen < 0) | (chosen >= np.diff(offsets)))
            ):
                raise ValueError(f"inconsistent action trace in {path}")
            pick = offsets[:-1] + chosen
            arrays = [row[k] for k in ("initial", "values", "verified", "visits")]
            if any(arr.shape != (offsets[-1],) for arr in arrays):
                raise ValueError(f"unaligned action estimates in {path}")
            before, after, verified, visits = (arr[pick] for arr in arrays)
            for field in (before, after):
                if not np.isfinite(field).all() or np.any(
                    ((field < 0) & (field != -1)) | (field > 1)
                ):
                    raise ValueError(f"invalid action probability in {path}")
            if np.any((before == -1) != (after == -1)):
                raise ValueError(f"unpaired estimates in {path}")
            forced = np.diff(offsets) == 1
            available = ~forced & (after != -1)
            counts["plies"] += count
            counts["forced"] += int(forced.sum())
            counts["no_estimate"] += int((~forced & ~available).sum())
            counts["scored"] += int(available.sum())
            counts["chosen_unvisited"] += int((available & (visits == 0)).sum())
            counts["verified"] += int((available & (verified == 1)).sum())
            if available.any():
                # Include actual exploration choices. Training weights only
                # control imitation loss, not observed-play frequencies.
                outcomes = np.column_stack(
                    (
                        row["board_seeds"],
                        np.full(count, game_id),
                        seats == winner,
                        before,
                        after,
                        verified,
                        visits,
                    )
                )
                examples.append(outcomes[available])
                names.append(row["teachers"][seats[available]])
    combined = np.concatenate(examples, axis=0) if examples else np.empty((0, 7))
    actors = np.concatenate(names) if names else np.empty(0, dtype=str)
    return {
        "source": "teacher_actual_actions_only",
        "description": "Teacher Q0 and final Q for played actions, not GNN forecasts.",
        "counts": dict(counts),
        "all": _comparison(combined),
        "searched_unproven": _comparison(combined[(combined[:, 6] > 0) & (combined[:, 5] == 0)]),
        "by_teacher": {str(k): _comparison(combined[actors == k]) for k in np.unique(actors)},
    }


def _latency(policy: GraphPolicy) -> dict[str, Any]:
    """Prewarm and measure menu generation through the selected root scorer."""
    seeds = list(range(860000, 860004))
    times = []
    sizes = []
    for seed in seeds:
        game = Game([ValueFunctionPlayer(c) for c in COLORS], seed=seed, catan_map=corpus_map(seed))
        if seed == seeds[0]:
            for _ in range(20):
                policy.priors(game, listed_actions(game))
        while game.winning_color() is None and game.state.num_turns < TURNS_LIMIT:
            start = perf_counter()
            actions = listed_actions(game)
            if len(actions) > 1:
                prior = policy.priors(game, actions)
                times.append((perf_counter() - start) * 1000)
                sizes.append(len(actions))
                if (
                    len(prior) != len(actions)
                    or not np.isclose(sum(prior.values()), 1)
                    or any(v < 0 for v in prior.values())
                ):
                    raise ValueError("invalid policy probabilities")
            # Only the independent reference chooses how the next position arises.
            played = game.state.current_player().decide(
                game, sorted(game.playable_actions, key=action_label)
            )
            game.execute(played)
    p50, p95, p99 = np.percentile(times, [50, 95, 99]).tolist()
    return {
        "scope": "listed_actions + graph encoding + all legal priors, excluding tree search",
        "source": "VFP self-play",
        "seeds": seeds,
        "warmup": 20,
        "positions": len(times),
        "max_menu": max(sizes),
        "p50_ms": p50,
        "p95_ms": p95,
        "p99_ms": p99,
        "meets_target": p95 <= 10.0,
        "numpy": np.__version__,
        "platform": platform.system(),
        "openblas_threads": os.environ.get("OPENBLAS_NUM_THREADS"),
    }


def _cpu(policy: GraphPolicy) -> dict[str, Any]:
    """Compatibility entry point for existing NumPy preview benchmarks."""
    return _latency(policy)


def evaluate_frozen(root: Path, *, pilot: bool = False, device: str = "cpu") -> dict[str, Any]:
    """Read the signed-off policy and report set. Never refit or select a candidate."""
    stage = "pilot" if pilot else "corpus"
    folder = Path(root) / stage
    work = folder / "training"
    files, dataset = _inputs(folder)
    result = _load(work / "summary.json", dataset)
    selected = read(work / "selection.json")
    path = Path(root) / ("pilot_model.npz" if pilot else "candidate.npz")
    sha = digest(path)
    if (
        result["selection"] != selected
        or selected["model_sha256"] != sha
        or result["sha256"] != sha
        or digest(work / "plan.json") != selected["plan_sha256"]
        or result["stage"] != stage
    ):
        raise ValueError("frozen policy does not match the training summary")
    policy = GraphPolicy.load(path, device=device)
    if policy.name != "gnn-s":
        raise ValueError("the selected candidate must be a graph policy")
    payload = {
        "stage": stage,
        "dataset": dataset,
        "policy_sha256": sha,
        "teacher_choices": _teacher_choices(files["report"]),
        device: _latency(policy),
    }
    write_cache(work / "policy_eval.json", payload)
    return payload
