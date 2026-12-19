"""Read a saved head or replay its log without expiring one ORM object per ply."""

from __future__ import annotations

import json

from catanatron.game import Game
from catanatron.serialization import action_record_from_json, state_from_json
from catanatron.web.models import StoredAction, StoredGame, db
from catanatron.web.models import get_game_state as read_head
from flask import abort
from sqlalchemy import select


def get_game_state(game_id: str, state_index: int | None = None) -> Game:
    if state_index is None:
        return read_head(game_id)
    stored = db.session.get(StoredGame, game_id)
    if stored is None or not stored.base_index <= state_index <= stored.head_index:
        abort(404, description="Position not found")
    head = read_head(game_id)
    if state_index == stored.head_index:
        return head
    game = state_from_json(json.loads(stored.base_state), head.state.players)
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
