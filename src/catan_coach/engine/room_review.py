"""Read-only postgame reports, shared by all seats without coach output."""

from __future__ import annotations

import hashlib
import json
import logging
import threading
from pathlib import Path
from typing import Any

from catanatron.apply_action import yield_resources
from catanatron.game import Game
from catanatron.models.enums import ActionPrompt, ActionRecord, ActionType
from catanatron.models.player import Color
from catanatron.serialization import board_to_json, map_to_json
from catanatron.state_functions import (
    get_actual_victory_points,
    get_visible_victory_points,
    player_num_dev_cards,
    player_num_resource_cards,
)

from catan_coach.domain.prediction import WinProbabilityModel
from catan_coach.domain.review import grade_loss
from catan_coach.engine.analysis_cache import model_key, write_cache
from catan_coach.engine.bot_registry import model_for_game
from catan_coach.engine.chance import DICE
from catan_coach.engine.model_registry import Bundle, ModelRegistry, VersionUnavailable, supported
from catan_coach.engine.position import action_label
from catan_coach.engine.review import match_played_label
from catan_coach.engine.review_jobs import search_recorded_decision
from catan_coach.engine.review_store import ReviewStore, identifier
from catan_coach.engine.scoring import rank_resolved
from catan_coach.engine.search import RootPolicy
from catan_coach.engine.timeline import replay_timeline
from catan_coach.engine.trades import listed_actions, with_recorded_offer

Report = dict[str, Any]


def _opening(head: Game) -> Game:
    # Rooms (including older saves) always used the default map and canonical
    # color order before shuffling. Never regenerate rolls or private outcomes.
    players = {p.color: p for p in head.state.players}
    game = Game(
        players=[players[c] for c in Color if c in players],
        seed=head.seed,
        vps_to_win=head.vps_to_win,
        discard_limit=head.state.discard_limit,
        friendly_robber=head.friendly_robber,
    )
    if game.state.colors != head.state.colors or map_to_json(game.state.board.map) != map_to_json(
        head.state.board.map
    ):
        raise ValueError("Room setup cannot be reproduced")
    return game


def _decision(
    game: Game, record: ActionRecord, model: WinProbabilityModel, fallback: bool
) -> Report | None:
    # As in single-player, avoid grading initial settlement choices with the
    # four-seat midgame model. A compulsory roll/discard isn't a decision.
    if not fallback and game.state.current_prompt == ActionPrompt.BUILD_INITIAL_SETTLEMENT:
        return None
    position = with_recorded_offer(game, record.action)
    # Trades are generated separately from the engine's base action list.
    # Count the same non-forced choices as the two search modes.
    if len(listed_actions(position)) <= 1:
        return None
    analysis = rank_resolved(position, model, explain=False)
    if analysis.is_forced:
        return None
    rows = {row.action.label: row for row in analysis.ranked}
    played = rows[match_played_label(action_label(record.action), list(rows))]
    return _public_grade(game, record, played.loss)


def _public_grade(game: Game, record: ActionRecord, loss: float) -> Report:
    # A room ply denotes the position AFTER the recorded action. No private
    # labels, alternatives, winning lines or reasons go into the shared cache.
    return dict(
        ply=len(game.state.action_records) + 1,
        seat=record.action.color.value,
        loss=loss,
        grade=grade_loss(loss),
    )


def _public_timeline(head: Game, model: WinProbabilityModel, fallback: bool) -> Report:
    if head.winning_color() is None:
        raise ValueError("Review requires a completed game")
    records = head.state.action_records
    game = _opening(head)
    frames: list[Report] = []
    harvest = {c.value: dict(actual=0, expected=0.0) for c in head.state.colors}
    turn = 1

    def capture(position: Game, upcoming: ActionRecord | None) -> None:
        nonlocal turn
        state = position.state
        vp = get_actual_victory_points if upcoming is None else get_visible_victory_points
        frames.append(
            {
                "turn": turn,
                "robber": list(state.board.robber_coordinate),
                "seats": {
                    c.value: [
                        int(vp(state, c)),
                        int(player_num_resource_cards(state, c)),
                        int(player_num_dev_cards(state, c)),
                    ]
                    for c in state.colors
                },
            }
        )
        if upcoming is None:
            return
        if upcoming.action.action_type == ActionType.END_TURN:
            turn += 1
        if upcoming.action.action_type == ActionType.ROLL:
            rolled = sum(upcoming.result)
            for value, weight in DICE:
                if value == "7":
                    continue
                payouts, _ = yield_resources(state.board, state.resource_freqdeck, int(value))
                for color, cards in payouts.items():
                    harvest[color.value]["expected"] += weight * sum(cards)
                    if rolled == int(value):
                        harvest[color.value]["actual"] += sum(cards)

    timeline = replay_timeline(
        game, records, model, base_index=0, head_index=len(records), observe=capture
    )
    if game.state.player_state != head.state.player_state or board_to_json(
        game.state.board
    ) != board_to_json(head.state.board):
        raise ValueError("Room replay diverged from its saved position")
    for point, frame in zip(timeline["points"], frames, strict=True):
        point["turn"] = frame["turn"]
        point.pop("detail", None)
        point.pop("played", None)
    return dict(
        frames=frames,
        harvest=harvest,
        timeline={**timeline, "game_id": head.id, "fallback": fallback, "notice": None},
    )


# Each mode shares a redacted timeline but has its own reproducible decision report.
_PROTOCOL = "room-search-3"
_INFO = (
    "report_id",
    "strategy",
    "simulations",
    "version",
    "through_index",
    "head_index",
    "complete",
    "fallback",
)


def _score(
    game: Game,
    record: ActionRecord,
    row: Report,
    model: WinProbabilityModel,
    policy: RootPolicy | None,
    stop: threading.Event,
) -> Report | None:
    if row["strategy"] == "immediate":
        return _decision(game, record, model, row["fallback"])
    result = search_recorded_decision(
        game,
        record.action,
        model,
        game_id=row["game_id"],
        simulations=row["simulations"],
        policy=policy,
        stop=stop,
    )
    if result is None:
        return None
    picked, _ = result
    return _public_grade(game, record, picked.loss)


class RoomReviews:
    """The host selects a shared report. Jobs are independent of browser lifetimes."""

    def __init__(self, directory: Path, registry: ModelRegistry) -> None:
        self.directory = directory
        self.registry = registry
        # Keep pre-fix reports on disk, but never mix their road bonuses and
        # hidden-bank estimates into a new review or resume their checkpoints.
        self.store = ReviewStore(directory / "reports" / _PROTOCOL)
        self.lock = threading.RLock()
        self.worker = threading.Semaphore(1)
        self.live: dict[str, tuple[str, threading.Event, threading.Thread]] = {}

    def _selected(self, game_id: str) -> Path:
        return self.directory / "selected" / f"{identifier(game_id, _PROTOCOL)}.json"

    def _timeline_path(self, row: Report) -> Path:
        return self.directory / "timelines" / f"{row['timeline_id']}.json"

    def _new(self, head: Game, strategy: str, simulations: int, bundle: Bundle | None) -> Report:
        model, fallback = model_for_game(head, bundle.model if bundle else self.registry.model)
        if strategy != "immediate" and (fallback or not bundle):
            raise VersionUnavailable("A compatible trained model is required")
        if strategy == "gnn" and not (supported(head) and bundle and bundle.policy):
            raise VersionUnavailable("GNN-S requires a standard game and installed policy")
        version = bundle.version if bundle and not fallback else None
        end = len(head.state.action_records)
        timeline_id = identifier(head.id, end, model_key(model), _PROTOCOL)
        key = identifier(timeline_id, version, strategy, simulations)
        if self.store.path(head.id, key).exists():
            return self.store.load(head.id, key)
        row = dict(
            game_id=head.id,
            report_id=key,
            protocol=_PROTOCOL,
            timeline_id=timeline_id,
            strategy=strategy,
            simulations=simulations,
            version=version,
            head_index=end,
            through_index=0,
            decisions=[],
            status="paused",
            complete=False,
            fallback=fallback,
        )
        # Earlier reports didn't count every optional trade. Only their public
        # timeline is reusable, never their list of scored decisions.
        if not self._timeline_path(row).is_file():
            old = f"room-1:{head.id}:{end}:{model_key(model)}"
            legacy = self.directory / (hashlib.sha256(old.encode()).hexdigest() + ".json")
            if legacy.is_file():
                saved = json.loads(legacy.read_text(encoding="utf-8"))
                if saved.get("complete") and saved.get("through_index") == end:
                    write_cache(
                        self._timeline_path(row),
                        {k: saved[k] for k in ("timeline", "frames", "harvest")},
                    )
        self.store.save(row)
        return row

    def _info(self, row: Report) -> Report:
        status = row["status"]
        active = self.live.get(row["game_id"])
        if status in ("running", "queued") and (not active or active[0] != row["report_id"]):
            status = "paused"
        return {**{k: row[k] for k in _INFO}, "status": status}

    def _start(self, head: Game, row: Report) -> None:
        version = row["version"]
        graph = row["strategy"] == "gnn"
        bundle = self.registry.resolve(version, require_policy=graph) if version else None
        model, fallback = model_for_game(head, bundle.model if bundle else self.registry.model)
        if (
            row["protocol"] != _PROTOCOL
            or identifier(head.id, len(head.state.action_records), model_key(model), _PROTOCOL)
            != row["timeline_id"]
            or row["fallback"] != fallback
            or (graph and not bundle)
        ):
            raise VersionUnavailable("Review version unavailable")
        policy = bundle.policy if bundle and graph else None
        row["status"] = "queued"
        self.store.save(row)
        stop = threading.Event()
        thread = threading.Thread(
            target=self._run,
            args=(head, dict(row, decisions=list(row["decisions"])), model, policy, stop),
            daemon=True,
            name=f"room-review-{row['report_id'][:8]}",
        )
        previous = self.live.get(head.id)
        if previous:
            previous[1].set()
        self.live[head.id] = row["report_id"], stop, thread
        thread.start()

    def read(
        self,
        head: Game,
        *,
        choice: Report | None = None,
        retry: bool = False,
        known: str = "",
        progress: bool = False,
        watch: bool = False,
    ) -> Report:
        if head.winning_color() is None:
            raise ValueError("Review requires a completed game")
        with self.lock:
            selected = self._selected(head.id)
            current = (
                json.loads(selected.read_text(encoding="utf-8"))["report_id"]
                if selected.is_file()
                else None
            )
            if watch and known and current == known and choice is None and not retry:
                return {"unchanged": True}
            # A progress poll or archived report doesn't need to reload current weights.
            include_details = not progress or bool(known and known != current)
            new_strategy = choice and "strategy" in choice
            bundle = None
            if len(head.state.colors) == 4 and (include_details or new_strategy or not current):
                bundle = self.registry.installed()
            if choice and "strategy" in choice:
                row = self._new(head, choice["strategy"], choice["simulations"], bundle)
            elif choice or current:
                key = choice["report_id"] if choice else current
                if not isinstance(key, str):
                    raise KeyError(key)
                row = self.store.load(head.id, key)
            else:
                row = self._new(head, "immediate", 0, bundle)
            key = row["report_id"]
            if row["head_index"] != len(head.state.action_records):
                raise KeyError(key)
            if choice or not current or retry:
                active = self.live.get(head.id)
                if row["complete"]:
                    if active:
                        active[1].set()
                        self.live.pop(head.id, None)
                elif not active or active[0] != key:
                    self._start(head, row)
                if current != key:
                    write_cache(selected, {"report_id": key})
            info = self._info(row)
            response = {**info, "decisions": row["decisions"], "queued": info["status"] == "queued"}
            if info["status"] == "failed":
                response["error"] = "review_failed"
            if include_details:
                path = self._timeline_path(row)
                if path.is_file():
                    response.update(json.loads(path.read_text(encoding="utf-8")))
                response["options"] = {
                    "search": bool(bundle),
                    "gnn": bool(bundle and bundle.policy and supported(head)),
                    "version": bundle.version if bundle else None,
                }
                response["reports"] = [
                    self._info(self.store.load(head.id, k))
                    for k in self.store.list_ids(head.id)
                    if k != key
                ]
            return response

    def _save(self, row: Report, stop: threading.Event) -> None:
        with self.lock:
            if not stop.is_set():
                self.store.save(row)

    def _run(
        self,
        head: Game,
        row: Report,
        model: WinProbabilityModel,
        policy: RootPolicy | None,
        stop: threading.Event,
    ) -> None:
        try:
            with self.worker:
                if stop.is_set():
                    return
                row["status"] = "running"
                self._save(row, stop)
                path = self._timeline_path(row)
                if not path.is_file():
                    shared = _public_timeline(head, model, row["fallback"])
                    write_cache(path, shared)
                game = _opening(head)
                for index, record in enumerate(head.state.action_records, 1):
                    if stop.is_set():
                        return
                    if index <= row["through_index"]:
                        game.execute(record.action, validate_action=False, action_record=record)
                        continue
                    decision = _score(game, record, row, model, policy, stop)
                    if stop.is_set():
                        return
                    game.execute(record.action, validate_action=False, action_record=record)
                    row["through_index"] = index
                    if decision:
                        row["decisions"].append(decision)
                    if (decision and row["simulations"]) or index % 24 == 0:
                        self._save(row, stop)
                row.update(complete=True, status="complete")
        except Exception:
            logging.exception("Could not review completed room")
            row.update(complete=False, status="failed")
        finally:
            with self.lock:
                if not stop.is_set():
                    self.live.pop(head.id, None)
                    self.store.save(row)

    def close(self) -> None:
        with self.lock:
            workers = list(self.live.values())
            for _, stop, _ in workers:
                stop.set()
            self.live.clear()
        for _, _, thread in workers:
            thread.join()
