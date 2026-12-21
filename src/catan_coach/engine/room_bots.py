"""Seat-bound multiplayer bot configuration and the single-player model catalog."""

from __future__ import annotations

import math
from typing import Any, cast

from catanatron.game import Game
from catanatron.models.player import Color
from catanatron.registry import REGISTRY, SpecError, describe
from catanatron.web.models import metadata
from flask import abort, current_app
from sqlalchemy import JSON, Column, String, Table

from catan_coach.engine.model_registry import ModelRegistry, supported

# Separate table so an existing rooms database needs no ALTER TABLE. Keys are
# seat colors, never the engine's randomized turn indices.
lineups = Table(
    "studio_room_bots",
    metadata,
    Column("code", String(8), primary_key=True),
    Column("specs", JSON, nullable=False),
)
BotSpec = dict[str, Any]

# Only built-in in-process players are selectable over a network. In particular
# a CLI plugin registered in the process must never become a remote option.
BUILTINS = ("R", "W", "VP", "F", "G", "M", "SAB", "AB", "CATANATRON", "COACH_MODEL", "COACH_SEARCH")
QUICK_BOTS = {"R", "W", "VP", "F"}
_LIMITS = {
    "epsilon": (0, 1),
    "depth": (1, 6),
    "num_playouts": (1, 100),
    "num_simulations": (1, 512),
    "simulations": (0, 128),
}


def registry() -> ModelRegistry:
    return cast(ModelRegistry, current_app.extensions["studio_models"])


def _entry(key: str) -> BotSpec:
    entry: BotSpec = describe(key, REGISTRY[key])
    entry["source"] = "builtin"
    for param in entry["params"]:
        if param["name"] in _LIMITS:
            param["min"], param["max"] = _LIMITS[param["name"]]
    return entry


def bot_options(capacity: int, vps: int) -> BotSpec:
    bundle = registry().installed() if capacity == 4 else None
    return {
        "players": [_entry(k) for k in BUILTINS if k in REGISTRY and REGISTRY[k].IS_BOT],
        "trained": bundle is not None,
        "gnn_available": bool(bundle and bundle.policy and vps == 10),
    }


def validate_spec(raw: object, color: str, capacity: int, vps: int) -> BotSpec:
    if not isinstance(raw, dict) or raw.keys() - {"key", "params"}:
        abort(400, "invalid_bot")
    key, params = raw.get("key"), raw.get("params", {})
    if (
        key not in BUILTINS
        or key not in REGISTRY
        or not REGISTRY[key].IS_BOT
        or not isinstance(params, dict)
    ):
        abort(400, "invalid_bot")
    schema = {field["name"]: field for field in _entry(key)["params"]}
    for name, value in params.items():
        field = schema.get(name)
        if field is None:
            abort(400, "invalid_bot_params")
        if value is None and field["default"] is None:
            continue
        if (
            type(value)
            not in {"int": (int,), "float": (int, float), "bool": (bool,), "str": (str,)}[
                field["type"]
            ]
        ):
            abort(400, "invalid_bot_params")
        if name in _LIMITS and not field["min"] <= value <= field["max"]:
            abort(400, "invalid_bot_params")
        if isinstance(value, float) and not math.isfinite(value):
            abort(400, "invalid_bot_params")
    try:
        spec: BotSpec = REGISTRY.spec_of(REGISTRY.build(raw, Color[color]))
    except SpecError:
        abort(400, "invalid_bot_params")
    if spec["params"].get("gnn") and not bot_options(capacity, vps)["gnn_available"]:
        abort(409, "gnn_unavailable")
    return spec


def pin_model(game: Game) -> str | None:
    coaches = [p for p in game.state.players if p.registry_key in ("COACH_MODEL", "COACH_SEARCH")]
    if not coaches:
        return None
    bundle = registry().installed()
    if any(getattr(p.params, "gnn", False) for p in coaches) and not (
        bundle and bundle.policy and supported(game)
    ):
        abort(409, "gnn_unavailable")
    return bundle.version if bundle else None
