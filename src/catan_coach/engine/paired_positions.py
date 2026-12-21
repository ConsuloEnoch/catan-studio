"""A frozen, resumable comparison of decisions, distinct from the formal games.

Draw one eligible decision per independent VFP board, before consulting either
policy. Both policies see the same position and get 24 simulations. Only their
first moves differ in evaluation: each continuation uses the same four VFPs,
resampled hidden ownership, and matched future randomness. The statistical
unit is a board. Replicate continuations are averaged within their board.
"""

from __future__ import annotations

import os
import random
import sys
from collections import Counter
from concurrent.futures import ProcessPoolExecutor
from contextlib import nullcontext
from dataclasses import dataclass
from pathlib import Path
from time import perf_counter
from typing import Any

from catanatron.game import TURNS_LIMIT, Game
from catanatron.models.enums import ROAD, Action, ActionPrompt, ActionType
from catanatron.models.player import Color
from catanatron.state_functions import (
    get_actual_victory_points,
    get_longest_road_length,
    player_num_resource_cards,
)

from catan_coach.domain.campaign import Match, paired_interval
from catan_coach.engine.analysis_cache import write_cache
from catan_coach.engine.chance import sample_hidden_cards
from catan_coach.engine.experiment import ENGINE_SHA
from catan_coach.engine.graph_corpus import (
    configure_worker,
    digest,
    identity_of_board,
    new_table,
    player_for,
)
from catan_coach.engine.graph_features import schema_id
from catan_coach.engine.model_player import WinProbabilityPlayer
from catan_coach.engine.position import _copy_without_sharing_rng, action_label
from catan_coach.engine.tactical_solver import winning_lines
from catan_coach.engine.trades import listed_actions
from catan_coach.models.gbdt import calibration_sidecar

GROUPS = ("road_race", "cut_risk", "maritime_expansion", "reserve")
_FIRST = 950_000
_SPAN = 1_000
_EXPANSION = {ActionType.BUILD_ROAD, ActionType.BUILD_SETTLEMENT}
_CHANCE = {ActionType.ROLL, ActionType.MOVE_ROBBER}


@dataclass(frozen=True)
class _Job:
    folder: Path
    model: Path
    policy: Path
    group: str
    seed: int
    pairs: int
    identity: str

    @property
    def path(self) -> Path:
        return self.folder / "results" / f"{self.group}-{self.seed}.json"


def _road_race(game: Game, actor: Color, roads: list[Action]) -> bool:
    """Two directions to choose from and a shared edge or close trophy race."""
    if len(roads) < 2:
        return False
    state = game.state
    edges = {tuple(sorted(a.value)) for a in roads}
    for rival in state.colors:
        if rival == actor:
            continue
        theirs = get_longest_road_length(state, rival)
        if theirs >= 4 and abs(theirs - get_longest_road_length(state, actor)) <= 1:
            return True
        if not edges.isdisjoint(state.board.buildable_edges(rival)):
            return True
    return False


def _cut_risk(game: Game, actor: Color) -> bool:
    """An open internal junction a rival could settle on now or reach in one road."""
    state = game.state
    degree = Counter(n for e in state.buildings_by_color[actor].get(ROAD, ()) for n in e)
    junctions = {n for n in state.board.buildable_node_ids(actor, True) if degree[n] >= 2}
    if not junctions:
        return False
    for rival in state.colors:
        if rival == actor:
            continue
        if junctions.intersection(state.board.buildable_node_ids(rival)):
            return True
        if any(u in junctions or v in junctions for u, v in state.board.buildable_edges(rival)):
            return True
    return False


def _eligible(game: Game, group: str) -> bool:
    state = game.state
    if state.is_initial_build_phase or state.current_prompt != ActionPrompt.PLAY_TURN:
        return False
    actions = game.playable_actions
    kinds = {a.action_type for a in actions}
    actor = state.current_color()
    if ActionType.END_TURN not in kinds or get_actual_victory_points(state, actor) < 3:
        return False
    if group == "road_race":
        roads = [a for a in actions if a.action_type == ActionType.BUILD_ROAD]
        return _road_race(game, actor, roads)
    if group == "cut_risk":
        return bool(kinds & _EXPANSION) and _cut_risk(game, actor)
    if group == "reserve":
        return (
            player_num_resource_cards(state, actor) in (6, 7)
            and ActionType.BUY_DEVELOPMENT_CARD in kinds
        )
    if group != "maritime_expansion":
        raise ValueError(f"unknown position group {group}")
    if kinds >= _EXPANSION:
        return False
    for a in actions:
        if a.action_type == ActionType.MARITIME_TRADE:
            after = _copy_without_sharing_rng(game)
            after.execute(a)
            if any(x.action_type in _EXPANSION - kinds for x in after.playable_actions):
                return True
    return False


def _find(job: _Job) -> Game | None:
    match = Match("positions", job.group, "formal", job.seed, 0, ("vfp",) * 4)
    game = new_table(match, job.model)
    while game.winning_color() is None and game.state.num_turns < TURNS_LIMIT:
        if _eligible(game, job.group) and not winning_lines(game):
            return game
        actions = sorted(game.playable_actions, key=action_label)
        game.execute(game.state.current_player().decide(game, actions))
    return None


def _world(game: Game, stream: str) -> Game:
    """Condition on the publicly known fact that nobody has won yet."""
    rng = random.Random(f"{stream}/hands")
    for _ in range(128):
        world = _copy_without_sharing_rng(game)
        sample_hidden_cards(world, rng)
        if world.winning_color() is None:
            return world
    raise RuntimeError("could not sample a nonterminal hidden deal")


def _continue(world: Game, first: Action, stream: str) -> int | None:
    """Play out a forced first action. Branches share no mutable RNG state."""
    game = _copy_without_sharing_rng(world)
    planning = random.Random(f"{stream}/planning")
    shocks: Counter[tuple[int, str]] = Counter()
    action = first
    while True:
        if action.action_type in _CHANCE:
            # Even branches with different numbers of trades use the same
            # future dice by turn, and the same random stream for each steal.
            key = (int(game.state.num_turns), action.action_type.name)
            shocks[key] += 1
            game.random = game.state.random = random.Random(f"{stream}/{key}/{shocks[key]}")
        game.execute(action)
        winner = game.winning_color()
        if winner is not None:
            return int(winner == first.color)
        if game.state.num_turns >= TURNS_LIMIT:
            return None
        menu = sorted(game.playable_actions, key=action_label)
        if len(menu) == 1:
            action = menu[0]
        else:
            # VFP simulates candidate actions on copies. Keep those probes
            # independent of the actual deal, top development card and future RNG.
            view = game.copy()
            view.random = view.state.random = planning
            sample_hidden_cards(view, planning)
            action = view.state.current_player().decide(view, menu)


def _choices(game: Game, job: _Job) -> tuple[list[Action], dict[str, Any]]:
    actor = game.state.current_color()
    actions = sorted(listed_actions(game), key=action_label)
    chosen = []
    meta: dict[str, Any] = {
        "board": identity_of_board(game),
        "ply": len(game.state.action_records),
        "actor": actor.name,
    }
    initial = None
    for name in ("search24", "gnn"):
        player = player_for(name, actor, job.model, job.policy)
        if not isinstance(player, WinProbabilityPlayer):
            raise TypeError("unexpected paired player")
        start = perf_counter()
        choice = player.decide(_copy_without_sharing_rng(game), actions)
        trace = player.trace
        if choice not in actions or sum(trace.visits.values()) != 24 or trace.winning:
            raise ValueError("invalid decision or simulation budget")
        if initial is not None and initial != trace.initial:
            raise ValueError("different initial estimates for paired candidates")
        initial = trace.initial
        chosen.append(choice)
        meta[name] = {
            "chosen": action_label(choice),
            "top": max(trace.values, key=trace.values.__getitem__),
            "visits": trace.visits,
            "ms": round(1000 * (perf_counter() - start), 3),
        }
    return chosen, meta


def _load(job: _Job) -> dict[str, Any] | None:
    from catan_coach.engine.v2_runner import read

    if not job.path.exists():
        return None
    row = read(job.path)
    if (row["identity"], row["seed"], row["group"]) != (job.identity, job.seed, job.group):
        raise ValueError(f"incompatible paired report {job.path}")
    if row["found"]:
        results = row["outcomes"]
        expected = job.pairs if row["gnn"]["chosen"] != row["search24"]["chosen"] else 0
        if (
            len(results) > expected
            or (row["complete"] and len(results) != expected)
            or any(len(pair) != 2 or any(v not in (0, 1, None) for v in pair) for pair in results)
        ):
            raise ValueError(f"broken paired results {job.path}")
    return row


def _run(job: _Job) -> dict[str, Any]:
    saved = _load(job)
    if saved is not None and saved["complete"]:
        return saved
    game = _find(job)
    row: dict[str, Any] = {
        "identity": job.identity,
        "group": job.group,
        "seed": job.seed,
        "complete": False,
        "found": game is not None,
        "outcomes": [],
    }
    if game is None and saved is not None:
        raise ValueError("a saved position could not be reproduced")
    if game is not None:
        (stable, candidate), meta = _choices(game, job)
        row.update(meta)
        if saved is not None:
            for key in ("board", "ply", "actor"):
                if row[key] != saved[key]:
                    raise ValueError("changed position on resume")
            for name in ("search24", "gnn"):
                if any(row[name][k] != saved[name][k] for k in ("chosen", "top", "visits")):
                    raise ValueError("changed decision on resume")
            row = saved
        if stable != candidate:
            for i in range(len(row["outcomes"]), job.pairs):
                stream = f"paired-v2/{job.seed}/{i}"
                world = _world(game, stream)
                row["outcomes"].append([_continue(world, a, stream) for a in (stable, candidate)])
                write_cache(job.path, row)
    row["complete"] = True
    write_cache(job.path, row)
    return row


def _delta(row: dict[str, Any]) -> float:
    results = row["outcomes"]
    if not results:
        return 0.0
    # A dropped branch is scored adversarially and disqualifies the run.
    return sum((b or 0) - (1 if a is None else a) for a, b in results) / len(results)


def _summarize(rows: list[dict[str, Any]], per_group: int, pairs: int) -> dict[str, Any]:
    accepted = [r for r in rows if r["found"] and r["complete"]]
    if len({r["board"] for r in accepted}) != len(accepted):
        raise ValueError("a paired board was selected twice")
    groups = {}
    for group in GROUPS:
        selected = [r for r in accepted if r["group"] == group]
        differences = [_delta(r) for r in selected]
        groups[group] = {
            "positions": len(selected),
            "attempts": sum(r["group"] == group for r in rows),
            "disagreements": sum(bool(r["outcomes"]) for r in selected),
            "difference": paired_interval(differences) if differences else None,
        }
    differing = [r for r in accepted if r["outcomes"]]
    dropped = sum(None in ab for r in differing for ab in r["outcomes"])
    values = [_delta(r) for r in accepted]
    interval = paired_interval(values) if values else None
    complete = all(g["positions"] == per_group for g in groups.values())
    valid = complete and not dropped and per_group == 50 and pairs == 32
    return {
        "positions": len(accepted),
        "requested": per_group * len(GROUPS),
        "pairs_per_disagreement": pairs,
        "continuation_pairs": sum(len(r["outcomes"]) for r in differing),
        "dropped_pairs": dropped,
        "disagreements": len(differing),
        "search_top_changes": sum(r["gnn"]["top"] != r["search24"]["top"] for r in accepted),
        "difference": interval,
        "groups": groups,
        "complete": complete,
        "valid": valid,
        "qualifies": bool(valid and interval is not None and interval[1] > 0),
    }


def evaluate_positions(
    root: Path,
    model: Path,
    policy: Path,
    *,
    workers: int = 4,
    pairs: int = 32,
    per_group: int = 50,
    max_attempts: int = 250,
    device: str = "cpu",
) -> dict[str, Any]:
    """Run or resume the frozen position study. Small diagnostic runs never qualify."""
    from catan_coach.engine.v2_runner import CUDA_FILES, ROOT, SOURCE_FILES, freeze, read

    if min(workers, pairs, per_group, max_attempts) < 1 or max_attempts > _SPAN:
        raise ValueError("invalid paired study size")
    if os.environ.get("PYTHONHASHSEED") != "0":
        raise ValueError("start with PYTHONHASHSEED=0")
    folder = root / "positions"
    extra: tuple[str, ...] = (
        "engine/paired_positions.py",
        "engine/graph_policy.py",
        "models/gnn.py",
        "models/gnn_model.py",
    )
    if device == "cuda":
        extra += CUDA_FILES
    plan = {
        "device": device,
        "groups": {k: _FIRST + i * _SPAN for i, k in enumerate(GROUPS)},
        "per_group": per_group,
        "max_attempts": max_attempts,
        "pairs": pairs,
        "simulations": 24,
        "players": ["search24", "gnn"],
        "continuation": "vfp",
        "engine": ENGINE_SHA,
        "schema": schema_id(),
        "python": sys.version.split()[0],
        "model": digest(model),
        "calibration": digest(calibration_sidecar(model)),
        "policy": digest(policy),
        "sources": {k: digest(ROOT / k) for k in SOURCE_FILES + extra},
    }
    schedule = folder / "schedule.json"
    freeze(schedule, plan)
    identity = digest(schedule)
    reserved = set()
    for stage in ("smoke", "pilot", "corpus"):
        path = root / stage / "index.json"
        if path.is_file():
            reserved.update(read(path)["board_ids"])
    rows = []
    # Even one CUDA worker uses its own process so evaluation never changes the
    # desktop or training process's scorer or board cache.
    executor = (
        ProcessPoolExecutor(
            max_workers=workers, initializer=configure_worker, initargs=(device, model, policy)
        )
        if workers > 1 or device != "cpu"
        else nullcontext()
    )
    with executor as pool:
        for i, group in enumerate(GROUPS):
            seed = _FIRST + i * _SPAN
            selected = attempts = 0
            while selected < per_group and attempts < max_attempts:
                count = min(per_group - selected, max_attempts - attempts)
                jobs = [
                    _Job(folder, model, policy, group, seed + attempts + j, pairs, identity)
                    for j in range(count)
                ]
                for row in pool.map(_run, jobs) if pool is not None else map(_run, jobs):
                    if row.get("board") in reserved:
                        raise ValueError("a paired board is also present in the corpus")
                    attempts += 1
                    selected += int(row["found"])
                    rows.append(row)
            print(f"positions {group}: {selected}/{per_group} from {attempts} boards", flush=True)
    result = _summarize(rows, per_group, pairs)
    write_cache(folder / "report.json", result)
    return result
