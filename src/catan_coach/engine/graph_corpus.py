"""Run fixed Studio tables and persist action-aligned examples, one game per shard."""

from __future__ import annotations

import hashlib
import random
import time
from collections import defaultdict
from dataclasses import asdict
from functools import lru_cache
from pathlib import Path
from typing import Any
from uuid import uuid4

import numpy as np
from catanatron.game import TURNS_LIMIT, Game
from catanatron.models.enums import Action
from catanatron.models.player import Color, Player
from catanatron.players.minimax import AlphaBetaPlayer
from catanatron.players.value import ValueFunctionPlayer

from catan_coach.domain.campaign import Match
from catan_coach.engine.action_encoding import encode_actions
from catan_coach.engine.analysis_cache import write_cache
from catan_coach.engine.board import corpus_map
from catan_coach.engine.experiment import _SEAT_COLORS, _invert_seating, _ReproducibleAlphaBeta
from catan_coach.engine.features import set_worker_cache
from catan_coach.engine.formal_boards import map_id
from catan_coach.engine.graph_features import graph_observation, schema_id
from catan_coach.engine.model_player import DecisionTrace, WinProbabilityPlayer, studio_player
from catan_coach.engine.position import action_label
from catan_coach.engine.search import RootPolicy
from catan_coach.engine.trades import install_trade_replies, listed_actions
from catan_coach.models.gbdt import GbdtModel

_device = "cpu"


def configure_worker(device: str, model: Path, policy: Path | None) -> None:
    """Initialize a process once. Fail before accepting games if CUDA cannot run."""
    global _device
    if device not in ("cpu", "cuda"):
        raise ValueError(f"invalid campaign device {device}")
    _device = device
    teacher.cache_clear()
    graph_policy.cache_clear()
    set_worker_cache(device == "cuda")
    if device == "cuda":
        scorer = teacher(model)
        scorer.predict(np.zeros((1, scorer.width), dtype=np.float64))
        if policy is not None:
            graph_policy(policy)


@lru_cache(maxsize=2)
def teacher(path: Path) -> GbdtModel:
    if _device == "cuda":
        from catan_coach.models.cuda_trees import CudaTeacher

        return CudaTeacher.load(path)
    return GbdtModel.load(path)


@lru_cache(maxsize=2)
def graph_policy(path: Path) -> RootPolicy:
    from catan_coach.engine.graph_policy import GraphPolicy

    return GraphPolicy.load(path, device=_device)


def player_for(name: str, color: Color, model: Path, policy: Path | None = None) -> Player:
    if name == "vfp":
        return ValueFunctionPlayer(color)
    if name in ("ab1", "ab2"):
        return _ReproducibleAlphaBeta(color, AlphaBetaPlayer.Params(depth=int(name[-1])))
    if name == "gnn" and policy is None:
        raise ValueError("candidate not frozen")
    simulations = {"master": 0, "explore": 0, "search8": 8, "search24": 24, "gnn": 24}[name]
    return studio_player(
        color,
        teacher(model),
        simulations,
        explore=name == "explore",
        policy=graph_policy(policy) if name == "gnn" and policy is not None else None,
    )


def new_table(
    match: Match, model: Path, policy: Path | None = None, *, map_seed: int | None = None
) -> Game:
    install_trade_replies()
    players = [
        player_for(name, c, model, policy)
        for name, c in zip(match.players, _SEAT_COLORS, strict=True)
    ]
    game = Game(
        _invert_seating(players, match.seed),
        seed=match.seed,
        catan_map=corpus_map(match.seed if map_seed is None else map_seed),
    )
    if tuple(game.state.colors) != _SEAT_COLORS:
        raise ValueError("mis-seated table")
    return game


def identity_of_board(game: Game) -> str:
    return map_id(game.state.board.map)


class Samples:
    def __init__(self) -> None:
        self.arrays: dict[str, list[np.ndarray]] = defaultdict(list)
        self.fields: dict[str, list[int | float]] = defaultdict(list)
        self.offsets = [0]
        self.studio_offsets = [0]

    def capture(self, g: Game, menu: list[Action], chosen: Action, trace: DecisionTrace) -> None:
        labels = [action_label(a) for a in menu]
        selected = labels.index(action_label(chosen))
        studio = sorted(listed_actions(g), key=action_label)
        self.arrays["observations"].append(graph_observation(g))
        self.arrays["actions"].append(encode_actions(g, menu))
        self.arrays["studio_actions"].append(encode_actions(g, studio))
        self.studio_offsets.append(self.studio_offsets[-1] + len(studio))
        self.offsets.append(self.offsets[-1] + len(menu))
        wins = np.asarray([k in trace.winning for k in labels], dtype=np.float32)
        target = np.zeros(len(menu), dtype=np.float32)
        if wins.any():
            target = wins / wins.sum()
        else:
            target[selected] = 1.0
        self.arrays["targets"].append(target)
        self.arrays["verified"].append(wins.astype(np.uint8))
        for key, source in (("initial", trace.initial), ("values", trace.values)):
            self.arrays[key].append(
                np.asarray([source.get(k, -1.0) for k in labels], dtype=np.float32)
            )
        self.arrays["visits"].append(
            np.asarray([trace.visits.get(k, -1) for k in labels], dtype=np.int32)
        )
        # Forced and deliberately sampled near-ties are retained for audit, not imitation.
        self.fields["weights"].append(float(len(menu) > 1 and trace.selection_probability == 1.0))
        self.fields["chosen"].append(selected)
        self.fields["selection_probability"].append(trace.selection_probability)
        self.fields["plies"].append(len(g.state.action_records))
        self.fields["turns"].append(int(g.state.num_turns))
        self.fields["actor"].append(int(g.state.current_player_index))
        self.fields["turn_owner"].append(int(g.state.current_turn_index))

    def save(self, dest: Path, match: Match, winner: int) -> None:
        data: dict[str, Any] = {
            k: np.stack(v) if k == "observations" else np.concatenate(v)
            for k, v in self.arrays.items()
        }
        for k, values in self.fields.items():
            data[k] = np.asarray(
                values, dtype=np.float32 if k in ("weights", "selection_probability") else np.int32
            )
        data.update(
            schema=np.array(schema_id()),
            offsets=np.array(self.offsets),
            studio_offsets=np.array(self.studio_offsets),
            board_seeds=np.full(len(self.offsets) - 1, match.seed, dtype=np.int64),
            winner=np.array(winner),
            split=np.array(match.split),
            match_id=np.array(match.key),
            teachers=np.array(match.players),
        )
        if not np.isfinite(data["observations"]).all():
            raise ValueError("nonfinite observation")
        dest.parent.mkdir(parents=True, exist_ok=True)
        tmp = dest.with_suffix(f".{uuid4().hex}.tmp")
        with tmp.open("xb") as f:
            np.savez_compressed(f, **data)
        tmp.replace(dest)


def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def play(
    match: Match,
    root: Path,
    weights: Path,
    policy: Path | None = None,
    *,
    map_seed: int | None = None,
) -> dict[str, Any]:
    start = time.perf_counter()
    random.seed(match.seed)
    g = new_table(match, weights, policy, map_seed=map_seed)
    board = identity_of_board(g)
    samples = Samples() if match.split != "formal" else None
    estimates: list[dict[str, Any]] = []
    history = hashlib.sha256()
    while g.winning_color() is None and g.state.num_turns < TURNS_LIMIT:
        actor = g.state.current_player()
        studio = isinstance(actor, WinProbabilityPlayer)
        actions = sorted(listed_actions(g) if studio else g.playable_actions, key=action_label)
        chosen = actor.decide(g, actions)
        if samples is not None:
            samples.capture(g, actions, chosen, actor.trace if studio else DecisionTrace())
        elif g.state.current_player_index == match.candidate and studio and actor.trace.values:
            label = action_label(chosen)
            estimates.append(
                {
                    "ply": len(g.state.action_records),
                    "initial": actor.trace.initial[label],
                    "value": actor.trace.values[label],
                    "verified": bool(actor.trace.winning),
                }
            )
        record = g.execute(chosen)
        history.update(repr(record).encode())
    winner = g.winning_color()
    index = None if winner is None else int(g.state.colors.index(winner))
    result: dict[str, Any] = {
        "match": asdict(match),
        "winner": index,
        "board": board,
        "history": history.hexdigest(),
        "plies": len(g.state.action_records),
        "turns": int(g.state.num_turns),
    }
    if map_seed is not None and map_seed != match.seed:
        result["map_seed"] = map_seed
    if index is not None and samples is not None:
        path = root / match.split / (match.key + ".npz")
        samples.save(path, match, index)
        result.update(
            sha256=digest(path),
            bytes=path.stat().st_size,
            examples=int(sum(samples.fields["weights"])),
        )
    result["seconds"] = round(time.perf_counter() - start, 3)
    if samples is None:
        result["estimates"] = estimates
    write_cache(root / "results" / (match.key + ".json"), result)
    return result


def run_match(
    match: Match, root: Path, model: Path, policy: Path | None, map_seed: int | None = None
) -> dict[str, Any]:
    """A single retry for a technical fault; a game without a winner is a drop."""
    for n in (1, 2):
        try:
            return play(match, root, model, policy, map_seed=map_seed)
        except Exception as exc:
            # A failed accelerator must stop the campaign. It is never an
            # individual player's loss or a reason to fall back to a CPU scorer.
            if _device == "cuda" and (
                isinstance(exc, (RuntimeError, MemoryError))
                or type(exc).__module__.startswith(("cupy", "torch"))
            ):
                raise
            error = {
                "match": asdict(match),
                "failure": True,
                "winner": None,
                "error": f"{type(exc).__name__}: {exc}",
            }
            write_cache(root / "failures" / f"{match.key}.{n}.json", error)
    if match.split == "formal":
        write_cache(root / "results" / (match.key + ".json"), error)
        return error
    raise RuntimeError(f"{match.key} failed twice: {error['error']}")
