"""Independent whole-game GNN reviews with deterministic per-decision checkpoints."""

from __future__ import annotations

import json
import random
import threading
from pathlib import Path
from typing import Any

from catanatron.game import Game
from catanatron.models.enums import Action, ActionPrompt
from catanatron.serialization import action_record_from_json
from catanatron.web.models import StoredAction, StoredGame, db
from flask import Flask
from sqlalchemy import select

from catan_coach.domain.prediction import WinProbabilityModel
from catan_coach.domain.review import grade_loss
from catan_coach.domain.search import Budget, Line
from catan_coach.engine.bot_registry import model_for_game
from catan_coach.engine.history import get_game_state
from catan_coach.engine.model_registry import Bundle, ModelRegistry, VersionUnavailable, supported
from catan_coach.engine.position import action_label
from catan_coach.engine.review import match_played_label
from catan_coach.engine.review_store import ReviewStore, identifier
from catan_coach.engine.search import RootPolicy, refine_position
from catan_coach.engine.trades import listed_actions, with_recorded_offer

REVIEW_PROTOCOL = "deep-1"
INFO = ("report_id", "status", "version", "through_index", "head_index", "simulations", "error")


def search_recorded_decision(
    game: Game,
    action: Action,
    model: WinProbabilityModel,
    *,
    game_id: str,
    simulations: int,
    policy: RootPolicy | None,
    stop: threading.Event,
    seed: int = 0,
) -> tuple[Line, Line] | None:
    """Use the same search and per-ply sampling for local and shared reviews."""
    if (
        game.winning_color() is not None
        or game.state.current_prompt == ActionPrompt.BUILD_INITIAL_SETTLEMENT
    ):
        return None
    annotated = with_recorded_offer(game, action)
    actions = listed_actions(annotated)
    if len(actions) < 2:
        return None
    played = match_played_label(action_label(action), [action_label(a) for a in actions])
    ply = len(game.state.action_records)
    # Per-position seeds make the replay independent of pause and restart timing.
    result = None
    for snapshot in refine_position(
        annotated,
        model,
        policy=policy,
        budget=Budget("simulations", simulations=simulations),
        clock=lambda: 0.0,
        rng=random.Random(identifier(game_id, ply, seed)),
        stop=stop.is_set,
        batch_size=1,
        max_depth=16,
        policy_width=4,
    ):
        result = snapshot
    if stop.is_set() or result is None:
        return None
    picked = next(item for item in result.lines if item.action == played)
    best = picked if picked.winning_line else result.lines[0]
    return picked, best


def _decision(
    game: Game, action: Action, row: dict[str, Any], bundle: Bundle, stop: threading.Event
) -> dict[str, Any] | None:
    if game.state.current_color().value != row["seat"]:
        return None
    model, fallback = model_for_game(game, bundle.model)
    if fallback or bundle.policy is None:
        raise VersionUnavailable("incompatible review model")
    scored = search_recorded_decision(
        game,
        action,
        model,
        game_id=row["game_id"],
        simulations=row["simulations"],
        policy=bundle.policy,
        stop=stop,
        seed=row["seed"],
    )
    if scored is None:
        return None
    picked, best = scored
    return {
        "ply": len(game.state.action_records),
        "seat": row["seat"],
        "played": picked.action,
        "best": best.action,
        "win_probability": picked.win_probability,
        "loss": picked.loss,
        "grade": grade_loss(picked.loss),
        "reasons": [],
        "winning_line": list(best.winning_line),
    }


class DeepReviews:
    def __init__(self, app: Flask, registry: ModelRegistry, folder: Path):
        self.app = app
        self.registry = registry
        self.store = ReviewStore(folder)
        self.lock = threading.RLock()
        self.worker = threading.Semaphore(1)
        self.live: dict[tuple[str, str], tuple[threading.Event, threading.Thread]] = {}

    def _info(self, row: dict[str, Any]) -> dict[str, Any]:
        info = {k: row[k] for k in INFO}
        info["decision_count"] = len(row["decisions"])
        info["version_available"] = self.registry.available(row["version"], require_policy=True)
        if row["status"] == "running" and (row["game_id"], row["report_id"]) not in self.live:
            info["status"] = "paused"
        return info

    def reports(self, game_id: str) -> list[dict[str, Any]]:
        with self.lock:
            return [self._info(self.store.load(game_id, k)) for k in self.store.list_ids(game_id)]

    def get(self, game_id: str, key: str) -> dict[str, Any]:
        with self.lock:
            row = self.store.load(game_id, key)
            return {**row, **self._info(row)}

    def start(self, game: Game, bundle: Bundle, simulations: int = 24) -> dict[str, Any]:
        if not supported(game) or not bundle.policy:
            raise VersionUnavailable("GNN review unavailable")
        seat = next(p.color.value for p in game.state.players if not p.is_bot)
        head = len(game.state.action_records)
        key = identifier(game.id, seat, head, bundle.version, simulations, REVIEW_PROTOCOL)
        with self.lock:
            if not self.store.path(game.id, key).exists():
                stored = db.session.get(StoredGame, game.id)
                if stored is None:
                    raise KeyError(game.id)
                self.store.save(
                    {
                        "game_id": game.id,
                        "report_id": key,
                        "version": bundle.version,
                        "status": "paused",
                        "through_index": int(stored.base_index),
                        "head_index": head,
                        "complete": False,
                        "simulations": simulations,
                        "decisions": [],
                        "seat": seat,
                        "notice": None,
                        "error": None,
                        "search_budget": "simulations",
                        "seed": 0,
                        "protocol": REVIEW_PROTOCOL,
                        "model": "GNN-S + LightGBM",
                        "fallback": False,
                    }
                )
            return self.resume(game.id, key)

    def resume(self, game_id: str, key: str) -> dict[str, Any]:
        with self.lock:
            row = self.store.load(game_id, key)
            identity = (game_id, key)
            if row["complete"] or identity in self.live:
                return self._info(row)
            if row["protocol"] != REVIEW_PROTOCOL:
                raise VersionUnavailable("incompatible review protocol")
            bundle = self.registry.resolve(row["version"], require_policy=True)
            row.update(status="running", error=None)
            self.store.save(row)
            stop = threading.Event()
            thread = threading.Thread(
                target=self._run, args=(row, bundle, stop), daemon=True, name=f"review-{key[:8]}"
            )
            self.live[identity] = (stop, thread)
            info = self._info(row)
            thread.start()
            return info

    def _run(self, row: dict[str, Any], bundle: Bundle, stop: threading.Event) -> None:
        game_id = row["game_id"]
        try:
            with self.worker:
                if stop.is_set():
                    return
                # Release the SQLAlchemy session before the CPU-bound search.
                with self.app.app_context():
                    game = get_game_state(game_id, row["through_index"])
                    raw = db.session.execute(
                        select(StoredAction.index, StoredAction.payload)
                        .where(
                            StoredAction.uuid == game_id,
                            StoredAction.index >= row["through_index"],
                            StoredAction.index < row["head_index"],
                        )
                        .order_by(StoredAction.index)
                    ).all()
                for i, payload in raw:
                    if stop.is_set():
                        return
                    if i != row["through_index"]:
                        raise ValueError("incomplete saved history")
                    record = action_record_from_json(json.loads(payload))
                    entry = _decision(game, record.action, row, bundle, stop)
                    if stop.is_set():
                        return
                    game.execute(record.action, validate_action=False, action_record=record)
                    row["through_index"] = i + 1
                    if entry is not None:
                        row["decisions"].append(entry)
                    if entry is not None or (i + 1) % 25 == 0:
                        with self.lock:
                            if not stop.is_set():
                                self.store.save(row)
                if row["through_index"] != row["head_index"]:
                    raise ValueError("incomplete saved history")
                row.update(complete=True, status="complete")
        except Exception as error:
            self.app.logger.exception("Deep review failed")
            row.update(complete=False, status="failed", error=type(error).__name__)
        finally:
            with self.lock:
                self.live.pop((game_id, row["report_id"]), None)
                if not stop.is_set():
                    self.store.save(row)

    def delete(self, game_id: str) -> None:
        with self.lock:
            for (uid, _), (stop, _) in self.live.items():
                if uid == game_id:
                    stop.set()
            self.store.delete(game_id)

    def close(self) -> None:
        with self.lock:
            active = list(self.live.values())
            for stop, _ in active:
                stop.set()
        for _, thread in active:
            thread.join()
