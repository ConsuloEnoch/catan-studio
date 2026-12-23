"""Read a saved head or replay its log without expiring one ORM object per ply."""

from __future__ import annotations

import json
from dataclasses import replace

from catanatron.game import Game
from catanatron.serialization import action_record_from_json, state_from_json
from catanatron.web.models import StoredAction, StoredGame, db
from catanatron.web.models import get_game_state as read_head
from flask import abort
from sqlalchemy import select

from catan_coach.engine.road_rules import restore_roads


def get_game_state(game_id: str, state_index: int | None = None) -> Game:
    stored = db.session.get(StoredGame, game_id)
    if stored is None or (
        state_index is not None and not stored.base_index <= state_index <= stored.head_index
    ):
        abort(404, description="Position not found")
    head = read_head(game_id)
    restore_roads(head)
    # Older saved player specs predate the optional extra resource knowledge.
    # Registry defaults apply to newly seated players, not to a resumed game.
    for player, spec in zip(head.state.players, json.loads(stored.player_specs), strict=True):
        if spec["key"] in ("COACH_MODEL", "COACH_SEARCH") and "know_resources" not in spec.get(
            "params", {}
        ):
            player.params = replace(player.params, know_resources=False)
    base = json.loads(stored.base_state)
    head.studio_version = base.get("studio_version")
    head.studio_map = base.get("studio_map", "BASE")
    if state_index is None or state_index == stored.head_index:
        return head
    game = state_from_json(base, head.state.players)
    restore_roads(game)
    game.studio_version = head.studio_version
    game.studio_map = head.studio_map
    # Also repair the identity on reads of forks saved before this fix.
    game.id = game_id
    log = db.session.execute(
        select(StoredAction.index, StoredAction.payload)
        .where(
            StoredAction.uuid == game_id,
            StoredAction.index >= stored.base_index,
            StoredAction.index < state_index,
        )
        .order_by(StoredAction.index)
    )
    for index, payload in log:
        if index != len(game.state.action_records):
            abort(500, description="Missing saved action")
        record = action_record_from_json(json.loads(payload))
        game.execute(record.action, validate_action=False, action_record=record)
    if len(game.state.action_records) != state_index:
        abort(500, description="Incomplete saved history")
    return game
