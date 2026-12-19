from __future__ import annotations

import json
import random
import shutil
import subprocess
import threading
import uuid
import webbrowser
from pathlib import Path
from typing import cast

from catanatron.game import Game
from catanatron.models.enums import Action
from catanatron.registry import REGISTRY, SpecError, parse_spec
from catanatron.serialization import (
    action_from_json,
    action_record_from_json,
    action_record_to_json,
    state_to_json,
    web_view,
)
from catanatron.state_functions import (
    get_actual_victory_points,
    get_player_freqdeck,
    get_visible_victory_points,
)
from catanatron.web import api as catanatron_api
from catanatron.web import create_app as create_catanatron_app
from catanatron.web.models import StoredAction, StoredGame, db
from flask import Flask, Response, abort, jsonify, request, send_from_directory
from flask.typing import ResponseReturnValue
from sqlalchemy import delete, select, update

from catan_coach.domain.search import Budget
from catan_coach.engine.analysis_cache import LiveProbabilities, model_key
from catan_coach.engine.bot_registry import model_for_game, register_coach_bots
from catan_coach.engine.history import get_game_state
from catan_coach.engine.lines import position_lines
from catan_coach.engine.position import EnginePosition, action_label
from catan_coach.engine.review import advance_blunder_report
from catan_coach.engine.search_session import SearchHub
from catan_coach.engine.timeline import (
    build_game_timeline,
    previous_probabilities,
    seat_win_probabilities,
)
from catan_coach.engine.trades import install_trade_replies, with_recorded_offer

_PROJECT_ROOT = Path(__file__).parents[3]
_DEFAULT_WEB_ROOT = _PROJECT_ROOT / "web" / "dist"
_DEFAULT_DATABASE_PATH = Path.home() / ".catan-coach" / "games.sqlite"
_DEFAULT_MODEL_PATH = _PROJECT_ROOT / "model.txt"
_UPSTREAM_PERSPECTIVE = catanatron_api._perspective


def create_local_app(
    *,
    database_path: Path = _DEFAULT_DATABASE_PATH,
    web_root: Path = _DEFAULT_WEB_ROOT,
    model_path: Path = _DEFAULT_MODEL_PATH,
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
    app.before_request(_validate_local_game_setup)
    # The upstream handler lets an empty request auto-play a human seat.
    app.view_functions["api.post_action_endpoint"] = _post_action
    app.view_functions["api.get_game_endpoint"] = _read_state
    live = LiveProbabilities()
    search_hub = SearchHub()
    app.extensions["search_hub"] = search_hub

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
            player_specs=stored.player_specs,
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

        model, fallback = model_for_game(game, model_path)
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
        model, fallback = model_for_game(game, model_path)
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

        position = EnginePosition(game)
        model, fallback = model_for_game(game, model_path)
        result = position.analyze(model)
        return jsonify(
            {
                "seat": result.seat.name,
                "model": model.name,
                "fallback": fallback,
                "notice": (
                    "No trained model is available; using the vp-share Baseline."
                    if fallback
                    else None
                ),
                "forced": result.is_forced,
                "actions": [
                    {
                        "action": row.action.label,
                        "win_probability": row.win_probability,
                        "loss": row.loss,
                        "reasons": [
                            {"label": reason.label, "delta": reason.delta} for reason in row.reasons
                        ],
                    }
                    for row in result.ranked
                ],
            }
        )

    @app.get("/api/games/<string:game_id>/states/<int:state_index>/analysis")
    def position_analysis(game_id: str, state_index: int) -> ResponseReturnValue:
        game = get_game_state(game_id, state_index)
        if game is None:
            abort(404, description="Resource not found")
        model, fallback = model_for_game(game, model_path)
        recorded = _recorded_action(game_id, state_index)
        lines = position_lines(
            with_recorded_offer(game, recorded),
            model,
            played=action_label(recorded) if recorded is not None else None,
        )
        return jsonify(
            {
                **lines,
                "model": model.name,
                "fallback": fallback,
                "notice": _position_notice(
                    fallback=fallback,
                    ordering=str(lines["ordering"]),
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
        model, fallback = model_for_game(game, model_path)
        return jsonify(
            advance_blunder_report(
                game_id,
                model=model,
                fallback=fallback,
                cache_dir=review_cache,
                batch_size=int(batch),
            )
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
        model, fallback = model_for_game(game, model_path)
        return jsonify(
            search_hub.start(
                with_recorded_offer(game, _recorded_action(game_id, state_index)),
                model,
                game_id=game_id,
                state_index=state_index,
                budget=budget,
                fallback=fallback,
            )
        )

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
    return _state_response(get_game_state(game_id, index))


def _state_response(game: Game) -> Response:
    perspective = _local_perspective(game)
    view = web_view(game, perspective)
    if perspective is not None:
        # Exact deck composition also gives away the card another seat just bought.
        view["development_listdeck"] = {"UNKNOWN": len(game.state.development_listdeck)}
        for record in view["action_records"]:
            if record[0][0] != perspective and record[0][1] == "DISCARD_RESOURCE":
                record[0][2] = record[1] = None
    return Response(json.dumps(view), mimetype="application/json")


def _post_action(game_id: str) -> ResponseReturnValue:
    game = get_game_state(game_id)
    expected = request.args.get("state_index", "")
    if not expected.isascii() or not expected.isdigit() or len(expected) > 10:
        abort(400, description="state_index is required")
    index = int(expected)
    if index != len(game.state.action_records) or game.winning_color() is not None:
        abort(409, description="This position is no longer playable")

    if game.state.current_player().is_bot:
        if request.data and (not request.is_json or request.get_json() is not None):
            abort(409, description="Expected a bot turn")
        game.play_tick()
    else:
        payload = request.get_json(silent=True)
        if payload is None or payload == {}:
            abort(409, description="A human action is required")
        if not isinstance(payload, list) or len(payload) != 3:
            abort(400, description="Expected a player action")
        if payload[0] != game.state.current_color().value:
            abort(409, description="The active seat has changed")
        if payload[1] == "OFFER_TRADE":
            quantities = payload[2]
            hand = get_player_freqdeck(game.state, game.state.current_color())
            if (
                not isinstance(quantities, list)
                or len(quantities) != 10
                or any(type(n) is not int or not 0 <= n <= 19 for n in quantities)
                or any(n > hand[i] for i, n in enumerate(quantities[:5]))
                or game.state.is_road_building
            ):
                abort(400, description="Invalid trade quantities")
        try:
            game.execute(action_from_json(payload))
        except (ValueError, KeyError, IndexError, TypeError):
            abort(400, description="Illegal action")

    # Commit the new snapshot and its log entry together. Another client may
    # have advanced or deleted the game while a bot was thinking.
    result = db.session.execute(
        update(StoredGame)
        .where(StoredGame.uuid == game_id, StoredGame.head_index == index)
        .values(head_index=index + 1, head_state=json.dumps(state_to_json(game)))
    )
    if result.rowcount != 1:
        db.session.rollback()
        abort(409, description="This position has changed")
    record = game.state.action_records[-1]
    db.session.add(
        StoredAction(uuid=game_id, index=index, payload=json.dumps(action_record_to_json(record)))
    )
    db.session.commit()
    return _state_response(game)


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


def _position_notice(*, fallback: bool, ordering: str) -> str | None:
    parts: list[str] = []
    if fallback:
        parts.append("No trained model is available; using the vp-share Baseline.")
    if ordering == "tiles":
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
    app = create_local_app()
    url = f"http://{host}:{port}"
    if open_browser:
        threading.Timer(0.5, webbrowser.open, args=(url,)).start()
    app.run(host=host, port=port, use_reloader=False)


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
