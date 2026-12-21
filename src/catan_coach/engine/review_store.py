"""Durable, immutable-identity review snapshots, isolated from the immediate cache."""

from __future__ import annotations

import hashlib
import json
import re
from pathlib import Path
from typing import Any

from catan_coach.engine.analysis_cache import write_cache


def identifier(*parts: object) -> str:
    return hashlib.sha256(json.dumps(parts, sort_keys=True).encode()).hexdigest()


class ReviewStore:
    def __init__(self, root: Path):
        self.root = root

    def path(self, game_id: str, report_id: str) -> Path:
        if not re.fullmatch("[a-f0-9]{64}", report_id):
            raise KeyError(report_id)
        return self.root / identifier(game_id) / f"{report_id}.json"

    def save(self, row: dict[str, Any]) -> None:
        write_cache(self.path(row["game_id"], row["report_id"]), row)

    def load(self, game_id: str, report_id: str) -> dict[str, Any]:
        path = self.path(game_id, report_id)
        if not path.is_file():
            raise KeyError(report_id)
        row = json.loads(path.read_text(encoding="utf-8"))
        if (
            not isinstance(row, dict)
            or row.get("game_id") != game_id
            or row.get("report_id") != report_id
        ):
            raise ValueError("invalid report identity")
        return row

    def list_ids(self, game_id: str) -> list[str]:
        folder = self.root / identifier(game_id)
        return [
            p.stem
            for p in sorted(folder.glob("*.json"), key=lambda f: f.stat().st_mtime_ns, reverse=True)
        ]

    def delete(self, game_id: str) -> None:
        for key in self.list_ids(game_id):
            self.path(game_id, key).unlink(missing_ok=True)
