"""Shared analysis cache identity and atomic local JSON writes."""

from __future__ import annotations

import json
import threading
from collections import OrderedDict
from pathlib import Path
from uuid import uuid4

from catan_coach.domain.prediction import WinProbabilityModel

# Bump when observation semantics change without renaming a feature.
_FEATURE_VERSION = 4


def model_key(model: WinProbabilityModel) -> str:
    return f"{_FEATURE_VERSION}:{model.name}:{getattr(model, 'cache_key', '')}"


def write_cache(path: Path, payload: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(f".{path.name}.{uuid4().hex}.tmp")
    try:
        temporary.write_text(json.dumps(payload), encoding="utf-8")
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)


class LiveProbabilities:
    """Keep recent immutable per-ply results, never the full engine states."""

    def __init__(self) -> None:
        self._rows: OrderedDict[tuple[str, str, int], dict[str, float]] = OrderedDict()
        self._lock = threading.Lock()

    def get(self, game_id: str, version: str, ply: int) -> dict[str, float] | None:
        with self._lock:
            return self._rows.get((game_id, version, ply))

    def put(self, game_id: str, version: str, ply: int, values: dict[str, float]) -> None:
        key = (game_id, version, ply)
        with self._lock:
            self._rows[key] = values
            self._rows.move_to_end(key)
            if len(self._rows) > 512:
                self._rows.popitem(last=False)
