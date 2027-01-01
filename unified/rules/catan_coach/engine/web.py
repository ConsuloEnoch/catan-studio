from __future__ import annotations

import json
import os
import random
import shutil
import subprocess
import threading
import uuid
import webbrowser
from contextlib import suppress
from pathlib import Path
from typing import cast

from catan_coach.domain.prediction import WinProbabilityModel
from catan_coach.domain.search import Budget
from catan_coach.engine.analysis_cache import LiveProbabilities, model_key
from catan_coach.engine.bot_registry import (
    model_for_game,
    play_bot_tick,
    register_coach_bots,
)
from catan_coach.engine.browser_play import execute_human_action, pass_decision, player_view
from catan_coach.engine.coach_policy import opening_settlement_scores
from catan_coach.engine.development_belief import estimates
from catan_coach.engine.discard import discard_advice
from catan_coach.engine.history import get_game_state
from catan_coach.engine.lines import LINE_COUNT, action_summaries, position_lines
from catan_coach.engine.model_registry import ModelRegistry, VersionUnavailable, supported
from catan_coach.engine.position import EnginePosition, action_label
from catan_coach.engine.review import advance_blunder_report, match_played_label
from catan_coach.engine.review_jobs import DeepReviews
from catan_coach.engine.room_review import RoomReviews
from catan_coach.engine.rooms import install_rooms, lan_addresses, local_browser
from catan_coach.engine.scoring import rank_resolved
from catan_coach.engine.search import RootPolicy
from catan_coach.engine.search_session import SearchHub
from catan_coach.engine.timeline import (
    build_game_timeline,
    previous_probabilities,
    seat_win_probabilities,
)
from catan_coach.engine.trades import install_trade_replies, with_recorded_offer
from catanatron.game import Game
from catanatron.models.enums import Action, ActionPrompt
from catanatron.registry import REGISTRY, SpecError, parse_spec
from catanatron.serialization import (
    action_record_from_json,
    action_record_to_json,
    state_to_json,
)
from catanatron.state_functions import (
    get_actual_victory_points,
    get_visible_victory_points,
)
from catanatron.web import api as catanatron_api
from catanatron.web import create_app as create_catanatron_app
from catanatron.web.models import StoredAction, StoredGame, db
from flask import (
    Flask,
    Response,
    abort,
    current_app,
    jsonify,
    redirect,
    request,
    send_from_directory,
)
from flask.typing import ResponseReturnValue
from sqlalchemy import delete, select, update

from host import thinking

_PROJECT_ROOT = Path(__file__).parents[2] / "classic"
_DEFAULT_WEB_ROOT = _PROJECT_ROOT / "web"
_DEFAULT_DATABASE_PATH = Path.home() / ".catan-coach" / "games.sqlite"
_DEFAULT_MODEL_PATH = _PROJECT_ROOT / "model.txt"
_UPSTREAM_PERSPECTIVE = catanatron_api._perspective


def create_local_app(
    *,
    database_path: Path = _DEFAULT_DATABASE_PATH,
    web_root: Path = _DEFAULT_WEB_ROOT,
    model_path: Path = _DEFAULT_MODEL_PATH,
    policy_path: Path | None = None,
    testing: bool = False,
) -> Flask:
    install_trade_replies()
    register_coach_bots(model_path)
    database_path.parent.mkdir(parents=True, exist_ok=True)
    review_cache = database_path.parent / "reviews"
    timeline_cache = database_path.parent / "timelines"
    app = cast(
        Flask,
        create_catanatron_app(
            {
                "SQLALCHEMY_DATABASE_URI": f"sqlite:///{database_path}",
                "TESTING": testing,
            }
        ),
    )
    install_rooms(app)
    app.before_request(_validate_local_game_setup)
    # The upstream handler lets an empty request auto-play a human seat.
    app.view_functions["api.post_action_endpoint"] = _post_action
    app.view_functions["api.get_game_endpoint"] = _read_state
    live = LiveProbabilities()
    search_hub = SearchHub()
    app.extensions["search_hub"] = search_hub
    registry = ModelRegistry(
        database_path.parent / "versions",
        model_path,
        policy_path or model_path.with_name("policy.npz"),
    )
    deep = DeepReviews(app, registry, database_path.parent / "deep-reviews")
    app.extensions["room_reviews"] = RoomReviews(database_path.parent / "room-reviews", registry)
    app.extensions.update(studio_models=registry, deep_reviews=deep)
    app.view_functions["api.post_game_endpoint"] = _new_game

    @app.errorhandler(VersionUnavailable)
    def missing_version(error: VersionUnavailable) -> ResponseReturnValue:
        return jsonify(error="version_unavailable", message=str(error)), 409

    @app.get("/api/coach")
    def coach_info() -> ResponseReturnValue:
        bundle = registry.installed()
        ready = bool(bundle and bundle.policy)
        return jsonify(
            gnn_available=ready,
            version=bundle.version if bundle else "fallback",
            notice=None if ready else "GNN-S unavailable",
        )

    @app.get("/api/games/<string:game_id>/reviews")
    def reviews(game_id: str) -> ResponseReturnValue:
        game = get_game_state(game_id)
        bundle = registry.installed()
        return jsonify(
            reports=deep.reports(game_id),
            gnn_available=bool(supported(game) and bundle and bundle.policy),
            version=bundle.version if bundle else "fallback",
            bound_version=game.studio_version,
            version_available=registry.available(game.studio_version),
        )

    @app.post("/api/games/<string:game_id>/reviews/deep")
    def start_review(game_id: str) -> ResponseReturnValue:
        game = get_game_state(game_id)
        bundle = registry.installed()
        if bundle is None:
            raise VersionUnavailable("no trained model")
        return jsonify(deep.start(game, bundle))

    @app.get("/api/games/<string:game_id>/reviews/<string:report_id>")
    @app.post("/api/games/<string:game_id>/reviews/<string:report_id>/resume")
    def read_deep(game_id: str, report_id: str) -> ResponseReturnValue:
        if db.session.get(StoredGame, game_id) is None:
            abort(404)
        try:
            method = deep.get if request.method == "GET" else deep.resume
            return jsonify(method(game_id, report_id))
        except KeyError:
            abort(404)

    @app.get("/api/games")
    def list_games() -> ResponseReturnValue:
        include_details = request.args.get("details") == "1"
        summaries: list[dict[str, object]] = []
        stored_games = db.session.scalars(select(StoredGame).order_by(StoredGame.uuid)).all()
        for stored_game in stored_games:
            game = get_game_state(stored_game.uuid)
            if game is None:
                continue
            winner = game.winning_color()
            player_specs = json.loads(stored_game.player_specs)
            summary: dict[str, object] = {
                "game_id": stored_game.uuid,
                "players": [spec["key"] for spec in player_specs],
                "state_index": stored_game.head_index,
                "status": "finished" if winner is not None else "in_progress",
                "winning_color": winner.value if winner is not None else None,
            }
            if include_details:
                summary["version"] = game.studio_version
                summary["version_available"] = registry.available(game.studio_version)
                summary["gnn_seats"] = [
                    bool(spec.get("params", {}).get("gnn")) for spec in player_specs
                ]
                human_colors = [
                    player.color.value for player in game.state.players if not player.is_bot
                ]
                summary["human_color"] = human_colors[0] if len(human_colors) == 1 else None
                summary["turn_count"] = int(game.state.num_turns)
                summary["vps"] = {
                    color.value: int(
                        get_actual_victory_points(game.state, color)
                        if winner is not None or color.value in human_colors
                        else get_visible_victory_points(game.state, color)
                    )
                    for color in game.state.colors
                }
                summary["colors"] = [color.value for color in game.state.colors]
                summary["vps_to_win"] = int(game.vps_to_win)
            summaries.append(summary)
        return jsonify(summaries)

    @app.delete("/api/games/<string:game_id>")
    def delete_game(game_id: str) -> ResponseReturnValue:
        stored = db.session.get(StoredGame, game_id)
        if stored is None:
            abort(404, description="Resource not found")
        db.session.execute(delete(StoredAction).where(StoredAction.uuid == game_id))
        db.session.delete(stored)
        db.session.commit()
        (review_cache / f"{game_id}.json").unlink(missing_ok=True)
        (timeline_cache / f"{game_id}.json").unlink(missing_ok=True)
        search_hub.stop(game_id, None, cancel=True)
        deep.delete(game_id)
        return jsonify({"deleted": True, "game_id": game_id})

    @app.post("/api/games/<string:game_id>/branch")
    def branch_game(game_id: str) -> ResponseReturnValue:
        body = request.get_json(silent=True)
        if not isinstance(body, dict):
            body = {}
        raw_index = body.get("state_index")
        if isinstance(raw_index, bool) or not isinstance(raw_index, int) or raw_index < 0:
            abort(400, description="state_index must be a whole number")

        stored = db.session.get(StoredGame, game_id)
        if stored is None:
            abort(404, description="Resource not found")
        if not (int(stored.base_index) <= raw_index <= int(stored.head_index)):
            abort(400, description="state_index is out of range for this game")

        branched = get_game_state(game_id, raw_index)
        if branched is None:
            abort(404, description="Resource not found")

        new_id = str(uuid.uuid4())
        branched.id = new_id
        base = json.loads(stored.base_state)
        base["game"]["id"] = new_id
        specs = json.loads(stored.player_specs)
        if body.get("stable") is True:
            bundle = registry.installed()
            base["studio_version"] = bundle.version if bundle else None
            for spec in specs:
                if spec["key"] == "COACH_SEARCH":
                    spec.setdefault("params", {})["gnn"] = False
        # Give the forked game an independent RNG stream so What-if continuations diverge.
        fresh_rng = random.Random()
        branched.seed = fresh_rng.randrange(1 << 30)
        branched.random = fresh_rng
        branched.state.random = fresh_rng

        actions = db.session.scalars(
            select(StoredAction)
            .where(
                StoredAction.uuid == game_id,
                StoredAction.index >= int(stored.base_index),
                StoredAction.index < raw_index,
            )
            .order_by(StoredAction.index)
        ).all()

        new_stored = StoredGame(
            uuid=new_id,
            schema_version=stored.schema_version,
            player_specs=json.dumps(specs),
            base_index=int(stored.base_index),
            base_state=json.dumps(base),
            head_index=raw_index,
            head_state=json.dumps(state_to_json(branched)),
        )
        db.session.add(new_stored)
        for entry in actions:
            db.session.add(
                StoredAction(
                    uuid=new_id,
                    index=int(entry.index),
                    payload=entry.payload,
                )
            )
        db.session.commit()
        return jsonify({"game_id": new_id, "state_index": raw_index})

    @app.get("/api/games/<string:game_id>/win-probabilities")
    def game_win_probabilities(game_id: str) -> ResponseReturnValue:
        raw_index = request.args.get("state_index")
        target_index: int | None = None
        if raw_index is not None:
            if not raw_index.isdigit():
                abort(400, description="state_index must be a whole number")
            target_index = int(raw_index)

        stored = db.session.get(StoredGame, game_id)
        if stored is None:
            abort(404, description="Resource not found")
        resolved_index = int(stored.head_index) if target_index is None else target_index
        game = get_game_state(game_id, resolved_index)
        if game is None:
            abort(404, description="Resource not found")

        model, fallback = model_for_game(game, _bound_path(game, model_path))
        version = model_key(model)
        previous = live.get(game_id, version, resolved_index - 1)
        if previous is None and resolved_index > int(stored.base_index):
            previous = previous_probabilities(get_game_state(game_id, resolved_index - 1), model)
            live.put(game_id, version, resolved_index - 1, previous)
        data = seat_win_probabilities(
            game, model, fallback=fallback, state_index=resolved_index, previous_map=previous
        )
        live.put(
            game_id, version, resolved_index, cast(dict[str, float], data["win_probabilities"])
        )
        return jsonify(data)

    @app.get("/api/games/<string:game_id>/timeline")
    def game_timeline(game_id: str) -> ResponseReturnValue:
        game = get_game_state(game_id)
        if game is None:
            abort(404, description="Resource not found")
        model, fallback = model_for_game(game, _bound_path(game, model_path))
        return jsonify(
            build_game_timeline(
                game_id,
                model=model,
                fallback=fallback,
                cache_dir=timeline_cache,
            )
        )

    @app.get("/api/games/<string:game_id>/human-seat")
    def human_seat(game_id: str) -> ResponseReturnValue:
        game = get_game_state(game_id)
        if game is None:
            abort(404, description="Resource not found")
        colors = [player.color.value for player in game.state.players if not player.is_bot]
        return jsonify({"color": colors[0] if len(colors) == 1 else None})

    @app.get("/api/games/<string:game_id>/analysis")
    def live_analysis(game_id: str) -> ResponseReturnValue:
        game = get_game_state(game_id)
        if game is None:
            abort(404, description="Resource not found")
        expected = request.args.get("state_index")
        if expected is not None and expected != str(len(game.state.action_records)):
            abort(409, description="This position has changed")
        if game.winning_color() is not None:
            abort(409, description="Finished games have no live Analysis")

        if _private_turn(game):
            return jsonify(_private_snapshot(game))
        context, _ = _strategy(game, request.args.get("strategy", "stable"))
        position = EnginePosition(game)
        model, fallback = model_for_game(game, model_path)
        result = position.analyze(model)
        actions_payload: list[dict[str, object]] = [
            {
                "action": row.action.label,
                "winning_line": list(row.winning_line),
                "win_probability": row.win_probability,
                "loss": row.loss,
                "reasons": [
                    {"label": reason.label, "delta": reason.delta} for reason in row.reasons
                ],
            }
            for row in result.ranked
        ]
        notice = "No trained model is available; using the vp-share Baseline." if fallback else None
        if (
            game.state.is_initial_build_phase
            and game.state.current_prompt == ActionPrompt.BUILD_INITIAL_SETTLEMENT
        ):
            scores = opening_settlement_scores(game)
            actions_payload.sort(
                key=lambda item: (-scores.get(str(item["action"]), -1.0), str(item["action"]))
            )
            opening_note = (
                "Initial settlements are ranked by board pips, "
                "resource diversity, and port synergy."
            )
            notice = f"{notice} {opening_note}" if notice else opening_note
        return jsonify(
            {
                "seat": result.seat.name,
                **context,
                "model": model.name,
                "fallback": fallback,
                "notice": notice,
                "forced": result.is_forced,
                "actions": actions_payload,
                "discard_plan": discard_advice(game, model, fallback=fallback),
                "development_estimates": estimates(game),
            }
        )

    @app.get("/api/games/<string:game_id>/states/<int:state_index>/analysis")
    def position_analysis(game_id: str, state_index: int) -> ResponseReturnValue:
        game = get_game_state(game_id, state_index)
        if game is None:
            abort(404, description="Resource not found")
        if _private_turn(game):
            return jsonify(_private_snapshot(game))
        context, _ = _strategy(game, request.args.get("strategy", "stable"))
        model, fallback = model_for_game(game, model_path)
        recorded = _recorded_action(game_id, state_index)
        played_text = action_label(recorded) if recorded is not None else None
        annotated = with_recorded_offer(game, recorded)
        is_opening_override = (
            not fallback
            and annotated.state.is_initial_build_phase
            and annotated.state.current_prompt == ActionPrompt.BUILD_INITIAL_SETTLEMENT
            and bool(annotated.playable_actions)
        )
        if is_opening_override:
            lines = _opening_position_lines(annotated, model, played=played_text)
        else:
            lines = position_lines(annotated, model, played=played_text)
        return jsonify(
            {
                **lines,
                **context,
                "discard_plan": discard_advice(game, model, fallback=fallback),
                "development_estimates": estimates(game),
                "model": model.name,
                "fallback": fallback,
                "notice": _position_notice(
                    fallback=fallback,
                    ordering=str(lines["ordering"]),
                    opening_override=is_opening_override,
                ),
            }
        )

    @app.get("/api/games/<string:game_id>/review")
    def game_review(game_id: str) -> ResponseReturnValue:
        game = get_game_state(game_id)
        if game is None:
            abort(404, description="Resource not found")
        batch = request.args.get("batch", "25")
        if not batch.isdigit() or int(batch) < 1:
            abort(400, description="batch must be a positive integer")
        try:
            model, fallback = model_for_game(game, _bound_path(game, model_path))
        except VersionUnavailable:
            saved = review_cache / f"{game_id}.json"
            if saved.is_file():
                report = json.loads(saved.read_text(encoding="utf-8"))
                if (
                    report.get("complete")
                    and report.get("head_index") == len(game.state.action_records)
                    and report.get("bound_version") == game.studio_version
                ):
                    return jsonify(
                        {
                            **report,
                            "model": "LightGBM",
                            "search_budget": "immediate",
                            "fallback": False,
                            "version": game.studio_version,
                            "notice": "Archived",
                        }
                    )
            raise
        return jsonify(
            {
                **advance_blunder_report(
                    game_id,
                    model=model,
                    fallback=fallback,
                    cache_dir=review_cache,
                    batch_size=int(batch),
                ),
                "version": game.studio_version or model_key(model),
            }
        )

    @app.post("/api/games/<string:game_id>/search")
    def start_position_search(game_id: str) -> ResponseReturnValue:
        body = request.get_json(silent=True)
        if not isinstance(body, dict):
            body = {}
        budget = _search_budget(body)
        state_index = _search_state_index(game_id, body.get("state_index"))
        game = get_game_state(game_id, state_index)
        if game is None:
            abort(404, description="Resource not found")
        if _private_turn(game):
            search_hub.stop(game_id, None, cancel=True)
            return jsonify(_private_snapshot(game))
        context, policy = _strategy(game, body.get("strategy", "stable"))
        model, fallback = model_for_game(game, model_path)
        annotated = with_recorded_offer(game, _recorded_action(game_id, state_index))
        is_opening_override = (
            not fallback
            and annotated.state.is_initial_build_phase
            and annotated.state.current_prompt == ActionPrompt.BUILD_INITIAL_SETTLEMENT
            and bool(annotated.playable_actions)
        )
        if is_opening_override:
            budget = Budget("immediate")
        payload = search_hub.start(
            annotated,
            model,
            game_id=game_id,
            state_index=state_index,
            budget=budget,
            fallback=fallback,
            policy=policy,
            version=context["version"],
        )
        if is_opening_override:
            scores = opening_settlement_scores(annotated)
            raw_lines = cast(list[dict[str, object]], payload.get("lines", []))
            payload["lines"] = sorted(
                raw_lines,
                key=lambda item: (-scores.get(str(item["action"]), -1.0), str(item["action"])),
            )
            payload["notice"] = (
                "Initial settlements are ranked by board pips, "
                "resource diversity, and port synergy."
            )
        return jsonify(payload)

    @app.get("/api/games/<string:game_id>/search")
    def read_position_search(game_id: str) -> ResponseReturnValue:
        payload = search_hub.read(game_id)
        if payload is None:
            abort(404, description="Resource not found")
        return jsonify(payload)

    @app.post("/api/games/<string:game_id>/search/resume")
    def resume_position_search(game_id: str) -> ResponseReturnValue:
        payload = search_hub.resume(game_id, request.args.get("job"))
        if payload is None:
            abort(404, description="Resource not found")
        return jsonify(payload)

    @app.delete("/api/games/<string:game_id>/search")
    def stop_position_search(game_id: str) -> ResponseReturnValue:
        payload = search_hub.stop(
            game_id,
            request.args.get("job"),
            cancel=request.args.get("cancel") == "1",
        )
        if payload is None:
            abort(404, description="Resource not found")
        return jsonify(payload)

    @app.get("/")
    @app.get("/<path:requested_path>")
    def serve_browser(requested_path: str = "") -> ResponseReturnValue:
        if not requested_path and not local_browser():
            return redirect("/rooms")
        candidate = web_root / requested_path
        if requested_path and candidate.is_file():
            return send_from_directory(web_root, requested_path)
        index = web_root / "index.html"
        if index.is_file():
            return send_from_directory(web_root, "index.html")
        abort(503, description="Browser assets are not built")

    return app


def _read_state(game_id: str, state_index: str) -> ResponseReturnValue:
    index = catanatron_api._parse_state_index(state_index)
    game = get_game_state(game_id, index)
    meta = _read_clock(game_id) if index is None else None
    return _state_response(game, meta)


def _read_clock(game_id: str) -> dict:
    doc = json.loads(db.session.get(StoredGame, game_id).head_state)
    return doc.get("_studio_clock", {})


def _local_clock(game: Game, seconds: int, *, timeout: bool = False, delay: int = 0) -> dict:
    waiting = not game.winning_color() and not game.state.current_player().is_bot
    return dict(
        seconds=seconds,
        deadline=thinking.arm(seconds, delay=delay) if waiting else 0,
        timeout=timeout,
    )


def _registry() -> ModelRegistry:
    return cast(ModelRegistry, current_app.extensions["studio_models"])


def _new_game() -> Response:
    payload = request.get_json(silent=True) or {}
    specs = payload.get("players", []) if isinstance(payload, dict) else []
    seconds = payload.get("think_seconds", 0) if isinstance(payload, dict) else 0
    if not thinking.valid(seconds):
        abort(400, description="Invalid decision limit")
    graph = False
    if isinstance(specs, list):
        with suppress(SpecError):
            graph = any(bool(getattr(p.params, "gnn", False)) for p in REGISTRY.build_all(specs))
    bundle = _registry().installed()
    if graph and (
        not bundle
        or not bundle.policy
        or len(specs) != 4
        or payload.get("map_template", "BASE") != "BASE"
        or payload.get("vps_to_win", 10) != 10
        or payload.get("discard_limit", 7) != 7
        or payload.get("friendly_robber", False)
    ):
        raise VersionUnavailable(
            "GNN-S requires an installed graph policy and standard four-player rules"
        )
    response = cast(Response, catanatron_api.post_game_endpoint())
    stored = db.session.get(StoredGame, response.get_json()["game_id"])
    base = json.loads(stored.base_state)
    base.update(
        studio_version=bundle.version if bundle else None,
        studio_map=payload.get("map_template", "BASE"),
    )
    stored.base_state = json.dumps(base)
    if seconds:
        head = json.loads(stored.head_state)
        head["_studio_clock"] = _local_clock(get_game_state(stored.uuid), seconds)
        stored.head_state = json.dumps(head)
    db.session.commit()
    return response


def _private_turn(game: Game) -> bool:
    # Initial placements are public. All later bot menus can reveal private cards.
    return bool(not game.state.is_initial_build_phase and game.state.current_player().is_bot)


def _private_snapshot(game: Game) -> dict[str, object]:
    return dict(
        private_turn=True,
        actions=[],
        lines=[],
        forced=True,
        seat=game.state.current_color().name,
        running=False,
        model="public",
        job_id="",
        source="immediate",
        elapsed=0,
        simulations=0,
        nodes=0,
        horizon=0,
        uncertainty=0,
        notice=None,
        fallback=False,
        played=None,
        ordering="win_probability",
        win_probability=None,
        state_index=len(game.state.action_records),
    )


def _strategy(game: Game, choice: object) -> tuple[dict[str, str], RootPolicy | None]:
    if choice not in ("gnn", "stable"):
        abort(400, description="invalid analysis strategy")
    bundle = _registry().installed()
    if choice == "gnn" and (not supported(game) or not bundle or not bundle.policy):
        raise VersionUnavailable("GNN-S unavailable for this position")
    return {"strategy": str(choice), "version": bundle.version if bundle else "fallback"}, (
        bundle.policy if choice == "gnn" and bundle else None
    )


def _bound_path(game: Game, default: Path) -> Path:
    return _registry().resolve(game.studio_version).model if game.studio_version else default


def _state_response(game: Game, timer: dict | None = None) -> Response:
    perspective = _local_perspective(game)
    view = player_view(game, perspective)
    if timer and timer.get("seconds"):
        view["clock"] = thinking.view(**timer)
    view.update(
        version=game.studio_version,
        version_available=_registry().available(game.studio_version),
        gnn_supported=supported(game),
    )
    if _private_turn(game):
        view["current_playable_actions"] = []
    return Response(json.dumps(view), mimetype="application/json")


def _post_action(game_id: str) -> ResponseReturnValue:
    game = get_game_state(game_id)
    expected = request.args.get("state_index", "")
    if not expected.isascii() or not expected.isdigit() or len(expected) > 10:
        abort(400, description="state_index is required")
    index = int(expected)
    if index != len(game.state.action_records) or game.winning_color() is not None:
        abort(409, description="This position is no longer playable")

    # A legacy game has no historical model identity. Bind it at the first
    # successful advance only, in the same optimistic transaction as its log.
    metadata: dict[str, str] = {}
    if game.studio_version is None:
        current = _registry().installed()
        if current:
            base = json.loads(db.session.get(StoredGame, game_id).base_state)
            base["studio_version"] = game.studio_version = current.version
            metadata["base_state"] = json.dumps(base)
    elif not _registry().available(game.studio_version):
        raise VersionUnavailable("restore the original model or branch with stable settings")

    timer = _read_clock(game_id)
    due = thinking.expired(timer.get("deadline", 0))
    bot = game.state.current_player().is_bot
    if bot:
        if request.data and (not request.is_json or request.get_json() is not None):
            abort(409, description="Expected a bot turn")
        play_bot_tick(game, _registry())
    elif due:
        pass_decision(game)
    else:
        payload = request.get_json(silent=True)
        if payload == {"timeout": True}:
            abort(409, description="The decision is still open")
        execute_human_action(game, payload)
    head = state_to_json(game)
    if timer:
        timer = _local_clock(game, timer["seconds"], timeout=due, delay=1600 if bot else 0)
        head["_studio_clock"] = timer

    # Commit the new snapshot and its log entry together. Another client may
    # have advanced or deleted the game while a bot was thinking.
    result = db.session.execute(
        update(StoredGame)
        .where(StoredGame.uuid == game_id, StoredGame.head_index == index)
        .values(head_index=len(game.state.action_records), head_state=json.dumps(head), **metadata)
    )
    if result.rowcount != 1:
        db.session.rollback()
        abort(409, description="This position has changed")
    for step, record in enumerate(game.state.action_records[index:], start=index):
        db.session.add(
            StoredAction(
                uuid=game_id, index=step, payload=json.dumps(action_record_to_json(record))
            )
        )
    db.session.commit()
    return _state_response(game, timer)


def _search_budget(body: dict[str, object]) -> Budget:
    mode = body.get("mode", "immediate")
    if mode == "timed":
        seconds = body.get("seconds")
        if (
            isinstance(seconds, bool)
            or not isinstance(seconds, int | float)
            or seconds <= 0
            or seconds > 600
        ):
            abort(400, description="seconds must be a positive duration up to 600")
        return Budget("timed", float(seconds))
    if mode == "continuous":
        if body.get("seconds") is not None:
            abort(400, description="only a timed Search Budget has a duration")
        return Budget("continuous")
    if mode != "immediate":
        abort(400, description="mode must be immediate, timed, or continuous")
    if body.get("seconds") is not None:
        abort(400, description="only a timed Search Budget has a duration")
    return Budget("immediate")


def _search_state_index(game_id: str, raw: object) -> int:
    if raw is None:
        stored = db.session.scalar(select(StoredGame).where(StoredGame.uuid == game_id))
        if stored is None:
            abort(404, description="Resource not found")
        return int(stored.head_index)
    if isinstance(raw, bool) or not isinstance(raw, int) or raw < 0:
        abort(400, description="state_index must be a whole number")
    return raw


def _recorded_action(game_id: str, state_index: int) -> Action | None:
    entry = db.session.scalar(
        select(StoredAction).where(
            StoredAction.uuid == game_id,
            StoredAction.index == state_index,
        )
    )
    if entry is None:
        return None
    record = action_record_from_json(json.loads(entry.payload))
    return record.action


def _opening_position_lines(
    game: Game,
    model: WinProbabilityModel,
    *,
    played: str | None,
) -> dict[str, object]:
    analysis = rank_resolved(game, model)
    summaries = action_summaries(game)
    scores = opening_settlement_scores(game)
    ordered = sorted(
        analysis.ranked,
        key=lambda row: (-scores.get(row.action.label, -1.0), row.action.label),
    )
    chosen = ordered[:LINE_COUNT]
    matched: str | None = None
    if played is not None:
        try:
            matched = match_played_label(played, [row.action.label for row in ordered])
        except ValueError:
            matched = None
    if matched is not None and all(row.action.label != matched for row in chosen):
        chosen.append(next(row for row in ordered if row.action.label == matched))
    return {
        "seat": analysis.seat.name,
        "forced": analysis.is_forced,
        "ordering": "tiles",
        "win_probability": ordered[0].win_probability,
        "played": matched,
        "lines": [
            {
                "action": row.action.label,
                "summary": summaries.get(row.action.label, ""),
                "win_probability": row.win_probability,
                "loss": row.loss,
                "reasons": [
                    {"label": reason.label, "delta": reason.delta} for reason in row.reasons
                ],
            }
            for row in chosen
        ],
    }


def _position_notice(
    *,
    fallback: bool,
    ordering: str,
    opening_override: bool = False,
) -> str | None:
    parts: list[str] = []
    if fallback:
        parts.append("No trained model is available; using the vp-share Baseline.")
    if opening_override:
        parts.append(
            "Initial settlements are ranked by board pips, resource diversity, and port synergy."
        )
    elif ordering == "tiles":
        parts.append("These Actions tie on Win Probability. Listed by the hexes they touch.")
    if not parts:
        return None
    return " ".join(parts)


def _local_perspective(game: Game) -> str | None:
    human_colors = [str(player.color.value) for player in game.state.players if not player.is_bot]
    if len(human_colors) == 1:
        return human_colors[0]
    if request.args.get("as") is not None:
        return cast(str | None, _UPSTREAM_PERSPECTIVE(game))
    return None


def _validate_local_game_setup() -> ResponseReturnValue | None:
    if request.endpoint != "api.post_game_endpoint" or request.method != "POST":
        return None
    body = request.get_json(silent=True)
    if not isinstance(body, dict):
        return None
    if body.get("mode", "play") != "play":
        abort(400, description="Unsupported game mode")
    players = body.get("players")
    if not isinstance(players, list) or len(players) not in (3, 4):
        abort(400, description="A local game needs 3 or 4 players")
    try:
        player_classes = [REGISTRY.lookup(parse_spec(spec)[0]) for spec in players]
    except SpecError:
        return None
    if sum(not player_class.IS_BOT for player_class in player_classes) != 1:
        abort(400, description="A local game needs exactly one human")
    return None


def run_local_server(
    *,
    host: str = "127.0.0.1",
    port: int = 5001,
    open_browser: bool = True,
) -> None:
    _build_browser_assets()
    selected = os.environ.get("CATAN_STUDIO_POLICY")
    app = create_local_app(policy_path=Path(selected) if selected else None)
    shared = host not in ("127.0.0.1", "localhost", "::1")
    addresses = lan_addresses(host)
    app.config.update(ROOMS_SHARED=shared, ROOM_ADDRESSES=addresses)
    browser_host = "127.0.0.1" if host == "0.0.0.0" else host
    url = f"http://{browser_host}:{port}" + ("/rooms" if shared else "")
    for address in addresses:
        print(f"LAN multiplayer: http://{address}:{port}/rooms")
    if open_browser:
        threading.Timer(0.5, webbrowser.open, args=(url,)).start()
    try:
        app.run(host=host, port=port, debug=False, use_reloader=False)
    finally:
        app.extensions["search_hub"].close()
        app.extensions["deep_reviews"].close()
        app.extensions["room_reviews"].close()


def _build_browser_assets() -> None:
    web_root = _PROJECT_ROOT / "web"
    npm_cmd = shutil.which("npm") or "npm"
    try:
        if not (web_root / "node_modules").is_dir():
            subprocess.run([npm_cmd, "ci"], cwd=web_root, check=True)
        subprocess.run([npm_cmd, "run", "build"], cwd=web_root, check=True)
    except (FileNotFoundError, subprocess.CalledProcessError) as error:
        raise RuntimeError(
            "Could not build the browser app. Install Node.js 24 and npm 11, then retry."
        ) from error
