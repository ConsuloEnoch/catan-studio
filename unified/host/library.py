"""Local-only save import. Read known columns, copy new identities, never replace a save."""

from __future__ import annotations

import hashlib
import json
import re
import secrets
import sqlite3
import threading
import time
import zlib
from contextlib import closing
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from catan_coach.engine.history import action_record_from_json, state_from_json
from catan_coach.engine.room_bots import BUILTINS
from catan_coach.engine.rooms import Room
from catan_coach.engine.web import REGISTRY
from voyage.atlas import SCENES, SIZES
from voyage.rooms import game_view

MAX_BYTES = 512 * 1024 * 1024
TABLES = {
    "games": (
        "uuid",
        "schema_version",
        "player_specs",
        "base_index",
        "base_state",
        "head_index",
        "head_state",
    ),
    "game_actions": ("uuid", "index", "payload"),
    "studio_rooms": ("code", "revision", "capacity", "vps", "members", "document"),
    "studio_room_bots": ("code", "specs"),
    "studio_room_display": ("code", "enabled", "version"),
    "rooms": ("code", "rev", "data", "touched"),
    "matches": ("id", "room", "scene", "started", "roster", "board", "winner", "turns", "steps"),
    "frames": ("match", "seq", "state", "event", "forecast"),
}
ROOM = re.compile(r"[A-HJ-NP-Z2-9]{8}")
GAME = re.compile(r"[A-Za-z0-9_-]{1,64}")
SCENE_LABELS = {
    "SC_NSHO": "海岬远航",
    "SC_4ISL": "四岛航线",
    "SC_FOG": "雾海寻踪",
    "SC_TTD": "穿越沙脊",
    "SC_FTRI": "遗珠部落",
    "SC_CLVI": "织湾商路",
    "SC_PIRI": "海盗要塞",
    "SC_WOND": "海上奇观",
    "SC_NEW": "自由新世界",
}
SCALE_LABELS = {"small": "小型", "medium": "中型", "large": "大型"}
COLORS = ("RED", "BLUE", "ORANGE", "WHITE")


def check(condition: Any, reason: str = "存档结构不完整，无法导入") -> None:
    if not condition:
        raise ValueError(reason)


def encode(data: Any) -> str:
    return json.dumps(data, ensure_ascii=False, allow_nan=False, separators=(",", ":"))


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def connect(path: Path, *, readonly: bool = False) -> sqlite3.Connection:
    if readonly:
        db = sqlite3.connect(path.resolve().as_uri() + "?mode=ro&immutable=1", uri=True, timeout=10)
        db.execute("PRAGMA query_only=ON")
        db.setlimit(sqlite3.SQLITE_LIMIT_LENGTH, 64 * 1024 * 1024)
    else:
        db = sqlite3.connect(path, timeout=12)
        db.execute("PRAGMA foreign_keys=ON")
    db.execute("PRAGMA trusted_schema=OFF")
    db.row_factory = sqlite3.Row
    return db


def identify(db: sqlite3.Connection) -> str:
    tables = set()
    for kind, name, definition in db.execute("SELECT type,name,sql FROM sqlite_master"):
        check(
            kind not in ("trigger", "view")
            and not (definition or "").lstrip().upper().startswith("CREATE VIRTUAL"),
            "仅支持原程序生成的标准 SQLite 存档",
        )
        if kind == "table" and name in TABLES:
            columns = {row[1] for row in db.execute(f'PRAGMA table_info("{name}")')}
            check(set(TABLES[name]) <= columns, "旧存档字段不兼容")
            tables.add(name)
    if {"rooms", "matches", "frames"} <= tables and "games" not in tables:
        kind = "sea"
    elif (
        "studio_rooms" in tables or {"games", "game_actions"} <= tables
    ) and "rooms" not in tables:
        kind = "classic"
    else:
        raise ValueError("没有识别到经典版或航海版的存档")
    check(
        db.execute("PRAGMA quick_check(1)").fetchone()[0] == "ok",
        "数据库损坏，请使用完好的存档副本",
    )
    return kind


def has(db: sqlite3.Connection, name: str) -> bool:
    return bool(
        db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (name,)).fetchone()
    )


def read(db: sqlite3.Connection, table: str, where: str = "", params: tuple = ()) -> sqlite3.Cursor:
    columns = ",".join('"' + k + '"' for k in TABLES[table])
    return db.execute(f'SELECT {columns} FROM "{table}" ' + where, params)


def insert(db: sqlite3.Connection, table: str, row: sqlite3.Row) -> None:
    fields = ",".join('"' + k + '"' for k in TABLES[table])
    values = ",".join("?" for k in TABLES[table])
    db.execute(
        f'INSERT INTO "{table}" ({fields}) VALUES ({values})', tuple(row[k] for k in TABLES[table])
    )


def old_version(registry: Any, key: str | None) -> None:
    if key is not None:
        check(
            isinstance(key, str) and registry.available(key),
            "这局绑定了其他版本的经典模型，未更改原来的策略",
        )


def classic_players(specs: list) -> None:
    check(isinstance(specs, list) and 2 <= len(specs) <= 4)
    for spec in specs:
        check(
            isinstance(spec, dict) and spec.get("key") in (*BUILTINS, "H", "HUMAN"),
            "有不支持的自定义玩家",
        )
        check(isinstance(spec.get("params", {}), dict))
        for name, value in spec.get("params", {}).items():
            if name in ("num_simulations", "simulations", "depth", "num_playouts"):
                check(type(value) is int and 0 <= value <= 4096, "AI 参数超出范围")


def verify_classic(
    src: sqlite3.Connection, dst: sqlite3.Connection, row: sqlite3.Row, registry: Any
) -> None:
    check(GAME.fullmatch(row["uuid"]) and 0 <= row["base_index"] <= row["head_index"])
    specs = json.loads(row["player_specs"])
    classic_players(specs)
    for key in ("base", "head"):
        obj = json.loads(row[key + "_state"])
        check(row["schema_version"] == obj["schema_version"] == 2, "该局使用非兼容的经典版存档格式")
        old_version(registry, obj.get("studio_version"))
        check(len(obj["colors"]) == len(specs))
        game = state_from_json(obj, REGISTRY.build_all(specs))
        check(len(game.state.action_records) == row[key + "_index"])
        game.winning_color()
    insert(dst, "games", row)
    index = row["base_index"]
    for action in read(src, "game_actions", 'WHERE uuid=? ORDER BY "index"', (row["uuid"],)):
        check(action["index"] == index, "对局缺少历史步骤")
        action_record_from_json(json.loads(action["payload"]))
        insert(dst, "game_actions", action)
        index += 1
    check(index == row["head_index"], "对局步数不一致")


def validate_room(
    src: sqlite3.Connection, dst: sqlite3.Connection, row: sqlite3.Row, registry: Any
) -> None:
    code = row["code"]
    people = json.loads(row["members"])
    check(ROOM.fullmatch(code) and row["capacity"] in (3, 4) and 3 <= row["vps"] <= 20)
    check("RED" in people and 1 <= len(people) <= row["capacity"])
    for col, p in people.items():
        check(
            col in COLORS[: row["capacity"]]
            and isinstance(p["name"], str)
            and isinstance(p["digest"], str)
        )
    bots = {}
    for table in ("studio_room_bots", "studio_room_display"):
        if has(src, table):
            for extra in read(src, table, "WHERE code=?", (code,)):
                if table == "studio_room_bots":
                    bots = json.loads(extra["specs"])
                    for col, spec in bots.items():
                        check(col in COLORS[: row["capacity"]] and col not in people)
                        classic_players([spec, {"key": "HUMAN"}])
                insert(dst, table, extra)
    if row["document"]:
        doc = json.loads(row["document"])
        old_version(registry, doc.get("_room_model"))
        match = Room(
            code, row["revision"], row["capacity"], row["vps"], people, row["document"], bots
        )
        match.game().winning_color()
    insert(dst, "studio_rooms", row)


def check_chart(board: dict) -> None:
    check(board["scene"] in SCENES and board.get("size", "medium") in SIZES)
    check(
        1 <= len(board["tiles"]) <= 1000
        and 1 <= len(board["edges"]) <= 5000
        and 1 <= len(board["nodes"]) <= 3000
    )
    for tile in board["tiles"]:
        check(
            tile["kind"] in ("sea", "wood", "clay", "wool", "grain", "ore", "gold", "desert", "fog")
        )
        check(type(tile["number"]) is int and 0 <= tile["number"] <= 12)
    for node in [*board["nodes"], *board["tiles"]]:
        check(all(type(node[axis]) is int and abs(node[axis]) <= 1000 for axis in ("x", "y")))


def verify_sea(src: sqlite3.Connection, dst: sqlite3.Connection, row: sqlite3.Row) -> None:
    room = json.loads(row["data"])
    code = room["code"]
    check(ROOM.fullmatch(code) and row["code"] == code and row["rev"] == room["rev"])
    check(
        room["scene"] in SCENES
        and room.get("size", "medium") in SIZES
        and room["mode"] in ("solo", "friends")
    )
    people = room["seats"]
    check(len(people) in (3, 4) and people[0]["kind"] == "human")
    check(
        all(
            not p
            or (
                p["kind"] in ("human", "bot")
                and isinstance(p["name"], str)
                and isinstance(p["uid"], str)
            )
            for p in people
        )
    )
    insert(dst, "rooms", row)
    found = False
    for match in read(src, "matches", "WHERE room=?", (code,)):
        key = match["id"]
        check(GAME.fullmatch(key) and match["scene"] in SCENES)
        count_seats = len(json.loads(match["roster"]))
        check(count_seats == len(people))
        board = json.loads(match["board"])
        check_chart(board)
        check(board["scene"] == match["scene"])
        insert(dst, "matches", match)
        last = None
        for count, frame in enumerate(read(src, "frames", "WHERE match=? ORDER BY seq", (key,))):
            check(frame["seq"] == count, "缺少航海复盘步骤")
            decoder = zlib.decompressobj()
            state = decoder.decompress(frame["state"], 6 * 1024 * 1024)
            check(decoder.eof and not decoder.unused_data)
            last = json.loads(state)
            check(
                last["seq"] == count
                and last["scene"] == match["scene"]
                and len(last["players"]) == count_seats
                and len(last["private"]) == count_seats
            )
            check(isinstance(json.loads(frame["event"]), dict))
            if frame["forecast"]:
                odds = json.loads(frame["forecast"])
                check(
                    odds is None
                    or (
                        len(odds) == count_seats
                        and all(isinstance(v, (float, int)) and 0 <= v <= 1 for v in odds)
                    )
                )
            insert(dst, "frames", frame)
        check(last is not None and last["winner"] == match["winner"])
        if key == room["match"]:
            check(
                last == room["game"] and match["scene"] == room["scene"],
                "航海存档和最后一次记录不同步",
            )
            game_view(board, last, 0, room["odds"])
            found = True
    check(found == (room["game"] is not None) and found == (room["match"] is not None))


def summarize(db: sqlite3.Connection, kind: str, registry: Any) -> list[dict]:
    rows = []
    if kind == "classic":
        if has(db, "games"):
            for g in read(db, "games", "ORDER BY rowid DESC"):
                check(GAME.fullmatch(g["uuid"]))
                base = json.loads(g["base_state"])
                title = {"BASE": "标准地图", "TOURNAMENT": "锦标赛", "MINI": "迷你地图"}.get(
                    base.get("studio_map", "BASE"), "经典对局"
                )
                rows.append(
                    dict(
                        id=g["uuid"],
                        type="game",
                        title=title,
                        detail=f"{len(base['colors'])} 人 · 第 {g['head_index']} 步",
                        version=base.get("studio_version"),
                    )
                )
        if has(db, "studio_rooms"):
            for r in read(db, "studio_rooms", "ORDER BY rowid DESC"):
                people = json.loads(r["members"])
                check(ROOM.fullmatch(r["code"]))
                version = json.loads(r["document"]).get("_room_model") if r["document"] else None
                rows.append(
                    dict(
                        id=r["code"],
                        type="classic",
                        title="经典联机 · " + r["code"],
                        detail=people["RED"]["name"]
                        + f" · {r['capacity']} 人桌 · "
                        + ("已开局" if r["document"] else "候场中"),
                        guests=[
                            dict(id=k, name=v["name"]) for k, v in people.items() if k != "RED"
                        ],
                        version=version,
                    )
                )
    else:
        for r in read(db, "rooms", "ORDER BY touched DESC"):
            d = json.loads(r["data"])
            check(ROOM.fullmatch(r["code"]) and d["scene"] in SCENES)
            g = d["game"]
            title = SCENE_LABELS[d["scene"]] + " · " + SCALE_LABELS[d.get("size", "medium")]
            detail = "单机" if d["mode"] == "solo" else "联机 " + r["code"]
            step = (
                "候场中"
                if not g
                else ("可复盘" if g["winner"] is not None else f"第 {g['turn']} 回合")
            )
            rows.append(
                dict(
                    id=r["code"],
                    type="sea",
                    title=title,
                    detail=f"{d['seats'][0]['name']} · {detail} · {len(d['seats'])} 人桌 · {step}",
                    guests=[
                        dict(id=str(i), name=p["name"])
                        for i, p in enumerate(d["seats"])
                        if i and p and p["kind"] == "human"
                    ],
                )
            )
    for x in rows:
        x["key"] = x["type"] + "/" + x["id"]
        x["compatible"] = registry.available(x.pop("version", None))
    return rows


@dataclass
class Preview:
    file: Path
    kind: str
    until: float
    entries: list[dict]


class Library:
    """The host owns both save files. Recent entries never contain credentials."""

    def __init__(self, classic: Path, sea: Path, registry: Any, exe_dir: Path):
        self.paths = {"classic": classic, "sea": sea}
        self.registry = registry
        self.exe_dir = exe_dir
        self.lock = threading.RLock()
        self.previews: dict[str, Preview] = {}
        self.tickets: dict[str, tuple[float, str, str, str, str]] = {}
        self.folder = classic.parent.parent / "pending"
        self.folder.mkdir(exist_ok=True, parents=True)
        # Only our own interrupted imports ever have this exact prefix.
        for path in self.folder.glob("stage-*.part"):
            if (
                re.fullmatch(r"stage-[0-9a-f]{32}\.part", path.name)
                and path.is_file()
                and not path.is_symlink()
            ):
                path.unlink(missing_ok=True)

    def list_games(self) -> list[dict]:
        value = []
        for k, path in self.paths.items():
            with closing(connect(path)) as c:
                value.extend(summarize(c, k, self.registry))
        return value

    def discover(self) -> dict[str, Path]:
        home = Path.home() / ".catan-coach"
        folders = [self.exe_dir, self.exe_dir.parent]
        if (
            self.exe_dir.name.casefold() == "release"
            and self.exe_dir.parent.name.casefold() == "catan-studio-unified"
        ):
            folders.append(self.exe_dir.parent.parent)
        files = [home / "games.sqlite", home / "public/rooms.sqlite"]
        for folder in folders:
            for app in (
                "",
                "Catan-Studio-Sea",
                "Catan-Studio-Sea-V2",
                "catan-studio-sea",
                "catan-studio-sea/release/Catan-Studio-Sea-V2",
                "catan-studio-sea/release/Catan-Studio-Sea",
            ):
                files.extend(
                    folder / app / "saves" / item for item in ("voyage.sqlite3", "remote.sqlite3")
                )
        result = {}
        for f in files:
            if f.is_file() and f.resolve() not in self.paths.values() and not f.is_symlink():
                result[hash_token(str(f.resolve()))[:20]] = f
        return result

    def cleanup(self, *, all_files: bool = False) -> None:
        with self.lock:
            for key, info in list(self.previews.items()):
                if all_files or info.until < time.monotonic():
                    self.cancel(key)
            for ticket, value in list(self.tickets.items()):
                if all_files or value[0] < time.monotonic():
                    self.tickets.pop(ticket, None)

    def cancel(self, key: str) -> None:
        with self.lock:
            item = self.previews.pop(key, None)
            if item:
                item.file.unlink(missing_ok=True)

    def stage(self, reader: Any, known: str = "") -> dict:
        with self.lock:
            self.cleanup()
            check(len(self.previews) < 5, "请先关闭其他导入预览")
            key = secrets.token_hex(16)
            file = self.folder / ("stage-" + key + ".part")
            try:
                if known:
                    path = self.discover().get(known)
                    check(path and path.is_file(), "没有找到这份旧存档")
                    assert path is not None
                    check(
                        not Path(str(path) + "-wal").exists()
                        or not Path(str(path) + "-wal").stat().st_size,
                        "旧程序仍在写入，请先正常退出旧程序再导入",
                    )
                    reader = path.open("rb")
                try:
                    with file.open("xb") as target:
                        amount = 0
                        while block := reader.read(1024 * 1024):
                            amount += len(block)
                            check(amount <= MAX_BYTES, "存档超过 512 MB，无法一次性导入")
                            if target.tell() == 0:
                                check(
                                    block.startswith(b"SQLite format 3\x00"),
                                    "请选择 SQLite 存档文件",
                                )
                            target.write(block)
                        check(amount > 0, "请选择非空存档")
                finally:
                    if known:
                        reader.close()
                with closing(connect(file, readonly=True)) as c:
                    kind = identify(c)
                    entries = summarize(c, kind, self.registry)
                check(bool(entries), "这份存档里还没有对局或房间")
                existing = {r["key"] for r in self.list_games()}
                for row in entries:
                    row["duplicate"] = row["key"] in existing
                self.previews[key] = Preview(file, kind, time.monotonic() + 900, entries)
                return dict(id=key, kind=kind, entries=entries)
            except Exception:
                file.unlink(missing_ok=True)
                raise

    def commit(self, key: str, selected: list[str]) -> list[str]:
        with self.lock:
            self.cleanup()
            p = self.previews.get(key)
            if p is None:
                raise ValueError("预览已过期，请重新选取文件")
            check(
                isinstance(selected, list) and selected and all(type(x) is str for x in selected),
                "请至少选择一局",
            )
            choices = {x["key"] for x in p.entries if not x["duplicate"] and x["compatible"]}
            check(set(selected) <= choices, "包含重复或不兼容的对局，原存档未更改")
            result = []
            with (
                closing(connect(p.file, readonly=True)) as source,
                closing(connect(self.paths[p.kind])) as dest,
                dest,
            ):
                dest.execute("BEGIN IMMEDIATE")
                for wanted in dict.fromkeys(selected):
                    kind, name = wanted.split("/", 1)
                    table, field = {
                        "game": ("games", "uuid"),
                        "classic": ("studio_rooms", "code"),
                        "sea": ("rooms", "code"),
                    }[kind]
                    if dest.execute(f"SELECT 1 FROM {table} WHERE {field}=?", (name,)).fetchone():
                        continue
                    row = read(source, table, f"WHERE {field}=?", (name,)).fetchone()
                    if kind == "game":
                        verify_classic(source, dest, row, self.registry)
                    elif kind == "classic":
                        validate_room(source, dest, row, self.registry)
                    else:
                        verify_sea(source, dest, row)
                    result.append(wanted)
            self.cancel(key)
            return result

    def invite(self, kind: str, code: str, seat: str) -> str:
        """Issue a one-use guest transfer. The current credential still works until claimed."""
        self.cleanup()
        with self.lock:
            self.check_id(kind, code)
            check(
                seat in (("BLUE", "ORANGE", "WHITE") if kind == "classic" else ("1", "2", "3")),
                "无法补发这个座位",
            )
            with closing(connect(self.paths[kind])) as c:
                table = "studio_rooms" if kind == "classic" else "rooms"
                row = read(c, table, "WHERE code=?", (code,)).fetchone()
                check(row, "没有这个房间")
                if kind == "classic":
                    members = json.loads(row["members"])
                    check(seat in members, "这个座位没有玩家")
                    binding = members[seat]["digest"]
                else:
                    seats = json.loads(row["data"])["seats"]
                    check(int(seat) < len(seats), "该牌桌没有这个座位")
                    occupant = seats[int(seat)]
                    check(occupant and occupant["kind"] == "human", "这个座位没有玩家")
                    binding = occupant["credential"]
            for old, item in list(self.tickets.items()):
                if item[1:4] == (kind, code, seat):
                    self.tickets.pop(old, None)
            token = secrets.token_urlsafe(32)
            self.tickets[hash_token(token)] = (time.monotonic() + 600, kind, code, seat, binding)
            return token

    def redeem(self, token: str) -> dict:
        with self.lock:
            self.cleanup()
            key = hash_token(token)
            item = self.tickets.pop(key, None)
            if not item:
                raise ValueError("链接已使用或过期，请让房主重新补发")
            return self._seat(item[1], item[2], item[3], binding=item[4])

    @staticmethod
    def check_id(kind: str, code: str) -> None:
        check(kind in ("classic", "sea") and ROOM.fullmatch(code), "无效的房间")

    def host(self, kind: str, code: str, old: str) -> dict:
        with self.lock:
            self.check_id(kind, code)
            return self._seat(kind, code, "RED" if kind == "classic" else "0", old)

    def _seat(
        self, kind: str, code: str, seat: str, old: str = "", binding: str | None = None
    ) -> dict:
        token = secrets.token_urlsafe(32)
        with closing(connect(self.paths[kind])) as c, c:
            c.execute("BEGIN IMMEDIATE")
            if kind == "classic":
                row = read(c, "studio_rooms", "WHERE code=?", (code,)).fetchone()
                check(row, "房间已不存在")
                members = json.loads(row["members"])
                check(seat in members, "这个座位没有玩家")
                player = members[seat]
                check(
                    binding is None or secrets.compare_digest(binding, player["digest"]),
                    "该座位已更换玩家，请重新申请",
                )
                if old and secrets.compare_digest(player["digest"], hash_token(old)):
                    token = old
                else:
                    player["digest"] = hash_token(token)
                    c.execute(
                        "UPDATE studio_rooms SET revision=revision+1,members=? WHERE code=?",
                        (encode(members), code),
                    )
            else:
                row = read(c, "rooms", "WHERE code=?", (code,)).fetchone()
                check(row, "房间已不存在")
                body = json.loads(row["data"])
                check(0 <= int(seat) < len(body["seats"]), "该牌桌没有这个座位")
                player = body["seats"][int(seat)]
                check(player and player["kind"] == "human", "这个座位没有玩家")
                check(
                    binding is None or secrets.compare_digest(binding, player["credential"]),
                    "该座位已更换玩家，请重新申请",
                )
                if old and secrets.compare_digest(player["credential"], hash_token(old)):
                    token = old
                else:
                    player["credential"] = hash_token(token)
                    body["rev"] += 1
                    c.execute(
                        "UPDATE rooms SET data=?,rev=? WHERE code=?",
                        (encode(body), body["rev"], code),
                    )
        return dict(code=code, token=token, name=player["name"], type=kind)
