"""All-seat normalized win probabilities, opening node heatmap, and game timeline."""

from __future__ import annotations

import json
from collections.abc import Sequence
from pathlib import Path
from typing import Any, TypedDict, cast

import numpy as np
from catanatron.game import Game
from catanatron.models.enums import ActionPrompt, ActionRecord, ActionType
from catanatron.models.player import Color
from catanatron.serialization import action_record_from_json
from catanatron.web.models import StoredAction, StoredGame, db
from flask import abort
from sqlalchemy import select

from catan_coach.domain.analysis import Contribution, ExplainingModel
from catan_coach.domain.prediction import WinProbabilityModel
from catan_coach.engine.analysis_cache import model_key, write_cache
from catan_coach.engine.behavior import node_touches_port, opening_pips
from catan_coach.engine.features import feature_matrix, feature_vector
from catan_coach.engine.history import get_game_state
from catan_coach.engine.lines import action_summaries
from catan_coach.engine.position import action_label
from catan_coach.engine.scoring import rank_resolved

_TIMELINE_CACHE_VERSION = 2
_RESOURCE_VARIETY_WEIGHT = 4.0 * 2.778 / 100.0


def _normalize_probabilities(raw: Sequence[float]) -> list[float]:
    clipped = [max(0.0, float(value)) for value in raw]
    total = sum(clipped)
    if total <= 0.0:
        count = max(1, len(clipped))
        return [1.0 / count for _ in clipped]
    return [value / total for value in clipped]


def _winner_distribution(colors: Sequence[Color], winner: Color) -> list[float]:
    return [1.0 if color == winner else 0.0 for color in colors]


def _explain_rows(
    model: WinProbabilityModel,
    matrix: np.ndarray,
) -> tuple[tuple[Contribution, ...], ...]:
    if isinstance(model, ExplainingModel):
        return model.explain(matrix)
    return tuple(() for _ in range(matrix.shape[0]))


def _opening_node_info(game: Game, node_id: int) -> tuple[int, list[str], str | None]:
    pips = opening_pips(game, node_id)
    resources: list[str] = []
    for tile in game.state.board.map.adjacent_tiles[node_id]:
        if tile.resource is None:
            continue
        name = str(tile.resource)
        if name not in resources:
            resources.append(name)
    port: str | None = None
    for port_resource, nodes in game.state.board.map.port_nodes.items():
        if node_id in nodes:
            port = "3:1" if port_resource is None else f"2:1:{port_resource}"
            break
    if port is None and node_touches_port(game, node_id):
        port = "3:1"
    return pips, resources, port


def seat_win_probabilities(
    game: Game,
    model: WinProbabilityModel,
    *,
    fallback: bool,
    state_index: int,
    previous_map: dict[str, float] | None = None,
) -> dict[str, object]:
    """Compute normalized win probabilities for every seat plus opening heatmap data."""
    colors = list(game.state.colors)
    winner = game.winning_color()
    matrix = feature_matrix([(game, color) for color in colors])
    if winner is not None:
        normalized = _winner_distribution(colors, winner)
    else:
        raw = [float(value) for value in model.predict(matrix)]
        normalized = _normalize_probabilities(raw)

    explanations = _explain_rows(model, matrix)

    seats: list[dict[str, object]] = []
    win_probs: dict[str, float] = {}
    deltas: dict[str, float] = {}
    for idx, color in enumerate(colors):
        prob = normalized[idx]
        delta = prob - previous_map[color.value] if previous_map is not None else 0.0
        win_probs[color.value] = prob
        deltas[color.value] = delta
        seats.append(
            {
                "color": color.value,
                "win_probability": prob,
                "delta": delta,
                "reasons": [
                    {"label": reason.label, "delta": reason.delta}
                    for reason in explanations[idx][:2]
                ],
            }
        )

    opening_nodes: list[dict[str, object]] = []
    if (
        winner is None
        and game.state.is_initial_build_phase
        and game.state.current_prompt == ActionPrompt.BUILD_INITIAL_SETTLEMENT
    ):
        ranked = rank_resolved(game, model)
        summaries = action_summaries(game)
        scored_rows: list[dict[str, object]] = []
        for row in ranked.ranked:
            parts = row.action.label.split(" ", 1)
            if len(parts) != 2 or parts[0] != ActionType.BUILD_SETTLEMENT.name:
                continue
            try:
                node_id = int(parts[1])
            except ValueError:
                continue
            pips, resources, port = _opening_node_info(game, node_id)
            variety_bonus = len(resources) * _RESOURCE_VARIETY_WEIGHT
            port_bonus = 0.8 if port is not None else 0.0
            heuristic = pips + variety_bonus + port_bonus
            scored_rows.append(
                {
                    "node_id": node_id,
                    "action": row.action.label,
                    "summary": summaries.get(row.action.label, ""),
                    "win_probability": row.win_probability,
                    "loss": row.loss,
                    "pips": pips,
                    "resources": resources,
                    "port": port,
                    "heuristic": heuristic,
                }
            )
        scored_rows.sort(
            key=lambda item: (
                -round(float(cast(float, item["win_probability"])), 4),
                -float(cast(float, item["heuristic"])),
                int(cast(int, item["node_id"])),
            )
        )
        for rank_idx, item in enumerate(scored_rows, start=1):
            item["rank"] = rank_idx
            item.pop("heuristic", None)
        opening_nodes = scored_rows

    return {
        "state_index": state_index,
        "model": model.name,
        "fallback": fallback,
        "notice": _model_notice(len(colors), fallback),
        "win_probabilities": win_probs,
        "deltas": deltas,
        "seats": seats,
        "is_opening_settlement": bool(opening_nodes),
        "opening_nodes": opening_nodes,
    }


def previous_probabilities(game: Game, model: WinProbabilityModel) -> dict[str, float]:
    colors = game.state.colors
    winner = game.winning_color()
    if winner is None:
        matrix = feature_matrix([(game, color) for color in colors])
        norm = _normalize_probabilities([float(p) for p in model.predict(matrix)])
    else:
        norm = _winner_distribution(colors, winner)
    return {color.value: value for color, value in zip(colors, norm, strict=True)}


def _model_notice(num_players: int, fallback: bool) -> str | None:
    if not fallback:
        return None
    if num_players == 3:
        return "Bundled LightGBM model expects 4 players; using the vp-share Baseline."
    return "No trained model is available; using the vp-share Baseline."


def _dice_total(record: ActionRecord) -> int | None:
    if record.action.action_type != ActionType.ROLL:
        return None
    result = record.result
    if isinstance(result, tuple | list) and len(result) == 2:
        return int(result[0]) + int(result[1])
    return None


def _visible_action(record: ActionRecord, human_color: str | None) -> tuple[str | None, str]:
    """Project both strings before caching. The engine still replays the full record."""
    action = record.action
    if action.color.value != human_color:
        if action.action_type in (ActionType.BUY_DEVELOPMENT_CARD, ActionType.DISCARD_RESOURCE):
            return None, action.action_type.name
        if action.action_type == ActionType.MOVE_ROBBER:
            return None, action_label(action)
    return _action_detail(record), action_label(action)


def _action_detail(record: ActionRecord) -> str | None:
    action = record.action
    if action.action_type == ActionType.ROLL:
        total = _dice_total(record)
        return str(total) if total is not None else None
    if action.action_type == ActionType.MOVE_ROBBER:
        return str(record.result) if record.result is not None else None
    if action.action_type == ActionType.DISCARD_RESOURCE:
        return str(record.result) if record.result is not None else None
    if action.action_type == ActionType.BUY_DEVELOPMENT_CARD:
        return str(record.result) if record.result is not None else None
    if action.value is not None:
        return str(action.value)
    return None


class TimelineCache(TypedDict):
    version: int
    model_key: str
    head_index: int
    base_index: int
    model: str
    colors: list[str]
    human_color: str | None
    points: list[dict[str, object]]
    luck_summary: dict[str, dict[str, object]]
    dice_histogram: dict[str, int]


def build_game_timeline(
    game_id: str,
    *,
    model: WinProbabilityModel,
    fallback: bool,
    cache_dir: Path,
) -> dict[str, object]:
    """Build (or load cached) all-seat win-rate timeline and dice-luck breakdown."""
    stored = db.session.get(StoredGame, game_id)
    if stored is None:
        abort(404, description="Resource not found")

    cache_path = cache_dir / f"{game_id}.json"
    cached = _load_timeline_cache(
        cache_path,
        head_index=int(stored.head_index),
        base_index=int(stored.base_index),
        identity=model_key(model),
    )
    if cached is not None:
        return _timeline_payload(cached, game_id=game_id, fallback=fallback)

    base_index = int(stored.base_index)
    head_index = int(stored.head_index)
    game = get_game_state(game_id, base_index)
    if game is None:
        abort(404, description="Resource not found")
    colors = list(game.state.colors)
    human_color = next(
        (player.color.value for player in game.state.players if not player.is_bot),
        None,
    )
    color_names = [color.value for color in colors]

    entries = db.session.scalars(
        select(StoredAction)
        .where(
            StoredAction.uuid == game_id,
            StoredAction.index >= base_index,
            StoredAction.index < head_index,
        )
        .order_by(StoredAction.index)
    ).all()

    # Collect state snapshots and run one batched model call for speed.
    feature_rows: list[np.ndarray] = []
    snapshot_meta: list[dict[str, Any]] = []
    snapshot_winners: list[Color | None] = []

    def capture(
        ply: int,
        actor: str | None,
        action_type: str | None,
        detail: str | None,
        dice_total: int | None,
        played_label: str | None,
    ) -> None:
        snapshot_meta.append(
            {
                "ply": ply,
                "turn": int(game.state.num_turns),
                "actor": actor,
                "action_type": action_type,
                "detail": detail,
                "dice_total": dice_total,
                "played": played_label,
            }
        )
        snapshot_winners.append(game.winning_color())
        for color in colors:
            feature_rows.append(feature_vector(game, color))

    capture(base_index, None, None, None, None, None)
    dice_histogram = {str(total): 0 for total in range(2, 13)}

    for entry in entries:
        record = action_record_from_json(json.loads(entry.payload))
        total = _dice_total(record)
        if total is not None and 2 <= total <= 12:
            dice_histogram[str(total)] += 1
        actor = record.action.color.value
        action_type = record.action.action_type.name
        detail, played_label = _visible_action(record, human_color)
        game.execute(record.action, validate_action=False, action_record=record)
        capture(int(entry.index) + 1, actor, action_type, detail, total, played_label)

    num_colors = len(colors)
    matrix = np.vstack(feature_rows)
    raw_preds = np.asarray(model.predict(matrix), dtype=np.float64)

    points: list[dict[str, object]] = []
    net_luck: dict[str, float] = {name: 0.0 for name in color_names}
    biggest_gain: dict[str, tuple[float, int | None]] = {name: (0.0, None) for name in color_names}
    biggest_drop: dict[str, tuple[float, int | None]] = {name: (0.0, None) for name in color_names}

    prev_probs: dict[str, float] | None = None
    for idx, info in enumerate(snapshot_meta):
        win_color = snapshot_winners[idx]
        if win_color is not None:
            norm = _winner_distribution(colors, win_color)
        else:
            start = idx * num_colors
            norm = _normalize_probabilities(
                [float(value) for value in raw_preds[start : start + num_colors]]
            )
        probs = {name: norm[c_idx] for c_idx, name in enumerate(color_names)}
        is_roll = info["action_type"] == ActionType.ROLL.name and prev_probs is not None
        luck_delta = {
            name: (probs[name] - prev_probs[name] if is_roll and prev_probs is not None else 0.0)
            for name in color_names
        }
        if is_roll:
            ply = int(info["ply"])
            for name in color_names:
                delta = luck_delta[name]
                net_luck[name] += delta
                if delta > biggest_gain[name][0]:
                    biggest_gain[name] = (delta, ply)
                if delta < biggest_drop[name][0]:
                    biggest_drop[name] = (delta, ply)
        points.append(
            {
                "ply": info["ply"],
                "turn": info["turn"],
                "actor": info["actor"],
                "action_type": info["action_type"],
                "detail": info["detail"],
                "dice_total": info["dice_total"],
                "played": info["played"],
                "win_probs": probs,
                "luck_delta": luck_delta,
            }
        )
        prev_probs = probs

    luck_summary: dict[str, dict[str, object]] = {
        name: {
            "net_luck": net_luck[name],
            "biggest_gain": biggest_gain[name][0],
            "biggest_gain_ply": biggest_gain[name][1],
            "biggest_drop": biggest_drop[name][0],
            "biggest_drop_ply": biggest_drop[name][1],
        }
        for name in color_names
    }

    cache: TimelineCache = {
        "version": _TIMELINE_CACHE_VERSION,
        "model_key": model_key(model),
        "head_index": head_index,
        "base_index": base_index,
        "model": model.name,
        "colors": color_names,
        "human_color": human_color,
        "points": points,
        "luck_summary": luck_summary,
        "dice_histogram": dice_histogram,
    }
    write_cache(cache_path, cache)
    return _timeline_payload(cache, game_id=game_id, fallback=fallback)


def _timeline_payload(
    cache: TimelineCache,
    *,
    game_id: str,
    fallback: bool,
) -> dict[str, object]:
    return {
        "game_id": game_id,
        "model": cache["model"],
        "fallback": fallback,
        "notice": _model_notice(len(cache["colors"]), fallback),
        "colors": cache["colors"],
        "human_color": cache["human_color"],
        "head_index": cache["head_index"],
        "points": cache["points"],
        "luck_summary": cache["luck_summary"],
        "dice_histogram": cache["dice_histogram"],
    }


def _load_timeline_cache(
    path: Path,
    *,
    head_index: int,
    base_index: int,
    identity: str,
) -> TimelineCache | None:
    if not path.is_file():
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError):
        return None
    if (
        isinstance(data, dict)
        and data.get("version") == _TIMELINE_CACHE_VERSION
        and data.get("head_index") == head_index
        and data.get("base_index") == base_index
        and data.get("model_key") == identity
        and isinstance(data.get("colors"), list)
        and isinstance(data.get("points"), list)
        and isinstance(data.get("luck_summary"), dict)
        and isinstance(data.get("dice_histogram"), dict)
    ):
        return cast(TimelineCache, data)
    return None
