"""Table-wide opt-in win estimates independent of the gameplay revision."""

from __future__ import annotations

import threading
from typing import Any

from catanatron.game import Game
from catanatron.web.models import db, metadata
from flask import abort
from sqlalchemy import Boolean, Column, Integer, String, Table, update
from sqlalchemy.dialects.sqlite import insert

from catan_coach.engine.analysis_cache import LiveProbabilities, model_key
from catan_coach.engine.bot_registry import model_for_game
from catan_coach.engine.room_bots import registry
from catan_coach.engine.timeline import estimate_probabilities

# A separate revision prevents display changes from overwriting a pending AI
# move, replaying animations, or requiring migrations of existing room rows.
display = Table(
    "studio_room_display",
    metadata,
    Column("code", String(8), primary_key=True),
    Column("enabled", Boolean, nullable=False),
    Column("version", Integer, nullable=False),
)


def save_display(code: str, enabled: bool, version: int) -> None:
    if version == 0:
        stmt = (
            insert(display).values(code=code, enabled=enabled, version=1).on_conflict_do_nothing()
        )
        result = db.session.execute(stmt)
    else:
        result = db.session.execute(
            update(display)
            .where(display.c.code == code, display.c.version == version)
            .values(enabled=enabled, version=version + 1)
        )
    if result.rowcount != 1:
        db.session.rollback()
        abort(409, "room_changed")
    db.session.commit()


class RoomOdds:
    """One cached public distribution per model and saved ply for all viewers."""

    def __init__(self) -> None:
        self.cache = LiveProbabilities()
        self.lock = threading.Lock()

    def read(self, game: Game) -> dict[str, Any]:
        models = registry()
        path = models.resolve(game.studio_version).model if game.studio_version else models.model
        model, fallback = model_for_game(game, path)
        version = model_key(model)
        index = len(game.state.action_records)
        with self.lock:
            values = self.cache.get(game.id, version, index)
            if values is None:
                values = estimate_probabilities(game, model, viewer=None)
                self.cache.put(game.id, version, index, values)
        return {"state_index": index, "fallback": fallback, "win_probabilities": values}
