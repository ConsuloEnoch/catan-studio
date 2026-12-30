"""Local storage for atomic room revisions, match rosters and immutable frames."""

from __future__ import annotations

import json
import sqlite3
import time
import zlib
from collections.abc import Iterator
from contextlib import closing, contextmanager
from functools import lru_cache
from pathlib import Path
from typing import Any

from .board import Chart, Game

Room = dict[str, Any]


class Problem(Exception):
    def __init__(self, status: int, message: str):
        self.status = status
        super().__init__(message)


def dumps(obj: object) -> str:
    return json.dumps(obj, ensure_ascii=False, allow_nan=False, separators=(",", ":"))


class Store:
    def __init__(self, path: Path):
        self.path = path
        self.chart = lru_cache(maxsize=32)(self._chart)
        path.parent.mkdir(parents=True, exist_ok=True)
        with closing(self.connect()) as c:
            c.executescript("""
            PRAGMA journal_mode=WAL;
            CREATE TABLE IF NOT EXISTS rooms(
              code TEXT PRIMARY KEY, rev INTEGER NOT NULL, data TEXT NOT NULL,
              touched INTEGER NOT NULL);
            CREATE TABLE IF NOT EXISTS matches(
              id TEXT PRIMARY KEY, room TEXT NOT NULL REFERENCES rooms(code) ON DELETE CASCADE,
              scene TEXT NOT NULL, started INTEGER NOT NULL, roster TEXT NOT NULL,
              board TEXT NOT NULL, winner INTEGER, turns INTEGER, steps INTEGER);
            CREATE INDEX IF NOT EXISTS by_room ON matches(room,started DESC);
            CREATE TABLE IF NOT EXISTS frames(
              match TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
              seq INTEGER NOT NULL, state BLOB NOT NULL, event TEXT NOT NULL,
              forecast TEXT, PRIMARY KEY(match,seq));
            """)

    def connect(self) -> sqlite3.Connection:
        c = sqlite3.connect(self.path, timeout=15, isolation_level=None)
        c.row_factory = sqlite3.Row
        c.execute("PRAGMA foreign_keys=ON")
        return c

    @contextmanager
    def write(self) -> Iterator[sqlite3.Connection]:
        with closing(self.connect()) as c, c:
            c.execute("BEGIN IMMEDIATE")
            yield c

    def create(self, r: Room) -> None:
        with self.write() as c:
            c.execute(
                "INSERT INTO rooms VALUES (?,?,?,?)",
                (r["code"], r["rev"], dumps(r), int(time.time())),
            )

    def read(self, code: str) -> Room:
        with closing(self.connect()) as c:
            row = c.execute("SELECT data FROM rooms WHERE code=?", (code,)).fetchone()
        if not row:
            raise Problem(404, "房间不存在或已关闭")
        room: Room = json.loads(row["data"])
        return room

    def save(self, r: Room, *, board: Chart | None = None, frame: bool = False) -> None:
        previous = r["rev"]
        r["rev"] += 1
        with self.write() as c:
            cur = c.execute(
                "UPDATE rooms SET data=?,rev=?,touched=? WHERE code=? AND rev=?",
                (dumps(r), r["rev"], int(time.time()), r["code"], previous),
            )
            if cur.rowcount != 1:
                raise Problem(409, "局面已更新，请按最新局面操作")
            if board is not None:
                players = [{k: s[k] for k in ("name", "uid", "kind", "level")} for s in r["seats"]]
                c.execute(
                    "INSERT INTO matches (id,room,scene,started,roster,board) VALUES (?,?,?,?,?,?)",
                    (
                        r["match"],
                        r["code"],
                        r["scene"],
                        int(time.time()),
                        dumps(players),
                        dumps(board),
                    ),
                )
            if frame:
                g = r["game"]
                event = {"public": g["last"], "private": g["private"]}
                c.execute(
                    "INSERT INTO frames VALUES (?,?,?,?,?)",
                    (
                        r["match"],
                        g["seq"],
                        zlib.compress(dumps(g).encode(), 2),
                        dumps(event),
                        dumps(r["odds"]),
                    ),
                )
                if g["winner"] is not None:
                    c.execute(
                        "UPDATE matches SET winner=?,turns=?,steps=? WHERE id=?",
                        (g["winner"], g["turn"], g["seq"], r["match"]),
                    )

    def close_room(self, r: Room) -> None:
        with self.write() as c:
            if (
                c.execute(
                    "DELETE FROM rooms WHERE code=? AND rev=?", (r["code"], r["rev"])
                ).rowcount
                != 1
            ):
                raise Problem(409, "房间已更新")

    def _chart(self, match: str) -> Chart:
        with closing(self.connect()) as c:
            row = c.execute("SELECT board FROM matches WHERE id=?", (match,)).fetchone()
        if not row:
            raise Problem(404, "未找到海图")
        b: Chart = json.loads(row["board"])
        return b

    def events(self, match: str, seq: int, viewer: int, limit: int = 24) -> list[Room]:
        with closing(self.connect()) as c:
            rows = c.execute(
                "SELECT event FROM frames WHERE match=? AND seq<=? ORDER BY seq DESC LIMIT ?",
                (match, seq, limit),
            ).fetchall()
        result = []
        for row in rows[::-1]:
            event = json.loads(row["event"])
            if event["public"] is not None:
                result.append({**event["public"], "own": event["private"][viewer]})
        return result

    def history(self, code: str, uid: str) -> list[Room]:
        with closing(self.connect()) as c:
            rows = c.execute(
                """SELECT id,scene,started,roster,winner,turns,steps FROM matches
                            WHERE room=? AND winner IS NOT NULL ORDER BY started DESC,rowid DESC""",
                (code,),
            ).fetchall()
        result = []
        for row in rows:
            players = json.loads(row["roster"])
            if not any(s["uid"] == uid for s in players):
                continue
            result.append(
                dict(
                    match=row["id"],
                    scene=row["scene"],
                    size=self.chart(row["id"]).get("size", "medium"),
                    chart_key=self.chart(row["id"]).get("chart_key"),
                    started=row["started"],
                    winner=row["winner"],
                    names=[s["name"] for s in players],
                    steps=row["steps"],
                    turns=row["turns"],
                )
            )
            if len(result) >= 30:
                break
        return result

    def replay_member(self, code: str, match: str, uid: str) -> tuple[int, list[Room]]:
        with closing(self.connect()) as c:
            row = c.execute(
                "SELECT roster FROM matches WHERE room=? AND id=? AND winner IS NOT NULL",
                (code, match),
            ).fetchone()
        if row:
            players = json.loads(row["roster"])
            for i, player in enumerate(players):
                if player["uid"] == uid:
                    return i, players
        raise Problem(404, "没有可访问的已结束战局")

    def timeline(self, match: str) -> list[Room]:
        with closing(self.connect()) as c:
            rows = c.execute(
                "SELECT seq,forecast,event FROM frames WHERE match=? ORDER BY seq", (match,)
            ).fetchall()
        return [
            dict(
                seq=row["seq"],
                odds=json.loads(row["forecast"]),
                event=json.loads(row["event"])["public"],
            )
            for row in rows
        ]

    def frame(self, match: str, seq: int) -> tuple[Game, list[float] | None]:
        with closing(self.connect()) as c:
            row = c.execute(
                "SELECT state,forecast FROM frames WHERE match=? AND seq=?", (match, seq)
            ).fetchone()
        if not row:
            raise Problem(404, "找不到该步")
        return json.loads(zlib.decompress(row["state"])), json.loads(row["forecast"])
