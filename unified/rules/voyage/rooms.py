"""Room service with per-seat capability tokens and an authoritative game clock."""

from __future__ import annotations

import hashlib
import logging
import re
import secrets
import sqlite3
import threading
import time
import unicodedata
from collections.abc import Sequence
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

from host import thinking
from host.chat import REACTIONS, TableChat, chat_text

from .atlas import SIZES
from .board import SCENES, Chart, Game, points, rates
from .bots import LEVELS, choose, next_bot
from .engine import fresh, legal, number, reduce_action, require
from .forecast import odds
from .quests import can_claim, near_fort
from .store import Problem, Room, Store

COLORS = ["RED", "BLUE", "ORANGE", "WHITE"]
BOT_NAMES = ["领航员", "青屿", "晚霞", "白帆"]
CODE_CHARS = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"


def clean(value: Any, size: int) -> str:
    require(type(value) is str)
    result = " ".join("".join(ch for ch in value if unicodedata.category(ch)[0] != "C").split())
    require(1 <= len(result) <= size, f"文本长度应为 1 到 {size} 个字符")
    return result


def digest(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def person(name: str, token: str) -> Room:
    return dict(
        kind="human",
        name=name,
        uid=secrets.token_hex(12),
        credential=digest(token),
        auto=False,
        level="sailor",
    )


def bot(i: int, level: str) -> Room:
    require(level in LEVELS)
    return dict(
        kind="bot",
        name=BOT_NAMES[i],
        uid=secrets.token_hex(12),
        credential="",
        auto=True,
        level=level,
    )


def authenticate(r: Room, token: str) -> int:
    if token:
        value = digest(token)
        for i, s in enumerate(r["seats"]):
            if s and s["kind"] == "human" and secrets.compare_digest(value, s["credential"]):
                return i
    raise Problem(403, "需要原来的席位凭证，请使用加入房间的浏览器")


def public_seats(seats: Sequence[Room | None]) -> list[Room | None]:
    return [{k: s.get(k) for k in ("name", "kind", "level", "auto")} if s else None for s in seats]


def map_options(scene: str, size: Any, key: Any) -> tuple[str, int | None]:
    require(type(size) is str and size in SIZES, "海图规模必须为小、中或大")
    if scene != "SC_NEW":
        require(key is None, "此剧本不使用海图编号")
        return size, None
    if key is None:
        key = secrets.randbelow(1_000_000_000)
    require(number(key, 1_000_000_000), "请输入 0 至 999999999 的海图编号")
    return size, key


def game_view(
    b: Chart, g: Game, i: int, values: list[float] | None, *, can_act: bool = True
) -> Room:
    """Explicit allowlist, shared by live play and replay. No raw state escapes."""
    view = {
        k: g[k]
        for k in (
            "turn",
            "phase",
            "actor",
            "active",
            "first",
            "seq",
            "target",
            "houses",
            "links",
            "robber",
            "pirate",
            "dice",
            "route",
            "army",
            "winner",
            "trade",
            "last",
            "free",
            "histogram",
            "rolled",
            "anchor",
            "moved",
        )
    }
    # The hand contains all the viewer may see. Never reveal the identity of
    # other development cards, pending discards, the shuffle, or random state.
    view["legal"] = legal(b, g, i) if can_act else {}
    view["costs"] = rates(b, g, i)
    view["own"] = g["private"][i]
    view["odds"] = values
    view["deck"] = len(g["deck"])
    view["bank"] = [min(4, n) for n in g["bank"]]
    view["players"] = []
    view["quest"] = g.get("quest", {})
    view["size"] = g.get("size", "medium")
    view["scene"] = g["scene"]
    view["chart_key"] = g.get("chart_key")
    if g["scene"] == "SC_WOND":
        view["eligible"] = can_claim(b, g, i)
    for j, p in enumerate(g["players"]):
        row = dict(
            vp=points(g, j),
            resources=sum(p["hand"]),
            devs=sum(p["cards"]),
            knights=p["knights"],
            special=p["special"],
            route=len(p["trail"]),
            roads=g["links"].count(j + 1),
            ships=g["links"].count(-(j + 1)),
            towns=g["houses"].count(j + 1),
            cities=g["houses"].count(-(j + 1)),
            land=p["land"],
        )
        if i == j:
            row.update(
                hand=p["hand"], cards=p["cards"], new=p["new"], actual=points(g, j, private=True)
            )
        for field in (
            "bonus",
            "cloth",
            "contacts",
            "deliveries",
            "licenses",
            "permits",
            "oasis",
            "arms",
            "fort",
            "stage",
            "project",
            "explored",
        ):
            if field in p:
                row[field] = p[field]
        if g["scene"] == "SC_PIRI":
            row["near_fort"] = near_fort(b, g, j)
        if g["winner"] is not None:
            row.update(
                actual=points(g, j, private=True),
                received=p["received"],
                missed=p["missed"],
                trades=p["trades"],
                moves=p["ships_moved"],
                robbed=p["robbed"],
                discarded=p["discarded"],
            )
        view["players"].append(row)
    view["lead_path"] = g["players"][g["route"]]["trail"] if g["route"] is not None else []
    return view


def _controlled(r: Room) -> list[bool]:
    return [bool(s and (s["kind"] == "bot" or s["auto"])) for s in r["seats"]]


def _running(r: Room) -> bool:
    return bool(r["game"] is not None and r["game"]["winner"] is None)


class Tables:
    def __init__(self, db: Path, *, automatic: bool = True):
        self.store = Store(db)
        self.automatic = automatic
        self.since = time.monotonic()
        self.presence: dict[tuple[str, str], float] = {}
        self.updates = TableChat()
        self.lock = threading.RLock()
        self.jobs: set[str] = set()
        self.errors: set[str] = set()
        self.pool = ThreadPoolExecutor(max_workers=4, thread_name_prefix="sea")
        self.stop = threading.Event()

    def shutdown(self) -> None:
        self.stop.set()
        self.pool.shutdown(wait=True, cancel_futures=True)

    def enter(self, code: str, token: str) -> tuple[Room, int]:
        r = self.store.read(code)
        i = authenticate(r, token)
        with self.lock:
            self.presence[code, r["seats"][i]["uid"]] = time.monotonic()
        # A connected table advances even if the current player has lost
        # their connection. Simultaneous polls share the same revision guard.
        if thinking.expired(r.get("deadline", 0)) and _running(r):
            try:
                self.expire(r)
            except Problem as exc:
                if exc.status != 409:
                    raise
                r = self.store.read(code)
                i = authenticate(r, token)
        return r, i

    def online(self, r: Room, s: Room) -> float:
        with self.lock:
            return time.monotonic() - self.presence.get((r["code"], s["uid"]), self.since)

    def create(self, body: Room) -> tuple[str, str]:
        mode = body.get("mode", "friends")
        scene = body.get("scene", "SC_NSHO")
        require(mode in ("friends", "solo") and type(scene) is str and scene in SCENES)
        size, key = map_options(scene, body.get("size", "medium"), body.get("chart_key"))
        token = secrets.token_urlsafe(32)
        host = person(clean(body.get("name"), 14), token)
        count = body.get("capacity", 4)
        seconds = body.get("think_seconds", 0)
        require(type(count) is int and count in (3, 4), "请选择三人或四人桌")
        require(thinking.valid(seconds), "无效的思考限时")
        levels = body.get("bots", ["sailor" if mode == "solo" else None] * (count - 1))
        require(type(levels) is list and len(levels) == count - 1, "席位数与所选人数不符")
        seats = [host] + [bot(i + 1, v) if v is not None else None for i, v in enumerate(levels)]
        require(mode != "friends" or None in seats, "请至少预留一个好友席位")
        for _ in range(5):
            code = "".join(secrets.choice(CODE_CHARS) for _ in range(8))
            room = dict(
                code=code,
                rev=0,
                think_seconds=seconds,
                deadline=0,
                scene=scene,
                size=size,
                chart_key=key,
                mode=mode,
                seats=seats,
                game=None,
                match=None,
                odds=None,
                show=body.get("show") is True,
                fast=body.get("fast") is True,
                round=0,
            )
            try:
                self.store.create(room)
            except sqlite3.IntegrityError:
                continue
            if mode == "solo":
                self._start(room)
            return code, token
        raise Problem(503, "暂时无法创建房间")

    def join(self, code: str, name: Any, claim: Any = None) -> str:
        r = self.store.read(code)
        # A failed remote response can hide a committed seat. Treat a second
        # presentation of that exact, unguessable seat credential as a resume.
        if claim is not None:
            if not isinstance(claim, str) or not re.fullmatch(r"[A-Za-z0-9_-]{43}", claim):
                raise Problem(400, "无效的入座凭证")
            if any(
                s and secrets.compare_digest(s["credential"], digest(claim)) for s in r["seats"]
            ):
                return claim
        require(r["mode"] == "friends" and r["game"] is None, "该房间已开局或不接受加入")
        require(None in r["seats"], "房间已满")
        name = clean(name, 14)
        require(not any(s and s["name"] == name for s in r["seats"]), "房间里已有同名玩家")
        token = claim if claim is not None else secrets.token_urlsafe(32)
        r["seats"][r["seats"].index(None)] = person(name, token)
        self.store.save(r)
        return token

    def _start(self, r: Room, *, board: Chart | None = None, game: Game | None = None) -> None:
        require(r["game"] is None)
        if r["mode"] == "friends":
            require(
                sum(bool(s and s["kind"] == "human") for s in r["seats"]) >= 2,
                "联机房至少需要两名真人",
            )
        for j, s in enumerate(r["seats"]):
            if not s:
                r["seats"][j] = bot(j, "sailor")
            elif s["kind"] == "human":
                s["auto"] = False
        if board is None or game is None:
            board, game = fresh(
                r["scene"],
                len(r["seats"]),
                size=r.get("size", "medium"),
                chart_key=r.get("chart_key"),
            )
        r.update(match=secrets.token_hex(12), game=game, round=r["round"] + 1)
        r["odds"] = odds(board, game, 0 if r["mode"] == "solo" else None)
        self._clock(r)
        self.store.save(r, board=board, frame=True)

    @staticmethod
    def _thinking_seats(r: Room) -> list[int]:
        if not _running(r):
            return []
        g = r["game"]
        controls = _controlled(r)
        if g["phase"] == "trade":
            pending = [j for j, x in enumerate(g["trade"]["replies"]) if x == 0]
            if pending:
                return [j for j in pending if not controls[j]]
        return [] if controls[g["actor"]] else [g["actor"]]

    def _clock(self, r: Room, *, keep: bool = False) -> None:
        if not self._thinking_seats(r):
            r["deadline"] = 0
        elif not keep or not r.get("deadline"):
            r["deadline"] = thinking.arm(r.get("think_seconds", 0))

    def expire(self, r: Room) -> None:
        # Multiple people may respond to one offer concurrently. Neither the
        # fastest response nor a bot's reply restarts the others' clocks.
        for i in self._thinking_seats(r):
            if not thinking.expired(r.get("deadline", 0)):
                break
            g = r["game"]
            if g["phase"] == "trade":
                action = {"kind": "cancel" if i == g["active"] else "decline"}
            elif g["phase"] in ("roll", "main"):
                action = {"kind": "roll" if g["phase"] == "roll" else "end"}
            else:
                action = choose(self.store.chart(r["match"]), g, i, "sailor")
            self._play(r, i, action, timeout=True)

    def _play(self, r: Room, i: int, action: Room, *, timeout: bool = False) -> None:
        board = self.store.chart(r["match"])
        g = r["game"]
        reduce_action(board, g, i, action)
        if timeout:
            g["last"]["timed_out"] = True
        waiting = g["phase"] == "trade" and 0 in g["trade"]["replies"]
        self._clock(r, keep=waiting and action.get("kind") in ("accept", "decline"))
        r["odds"] = odds(board, g, 0 if r["mode"] == "solo" else None)
        self.store.save(r, frame=True)

    def guard(self, r: Room, rev: Any) -> None:
        if type(rev) is not int or rev != r["rev"]:
            raise Problem(409, "局面已更新，已切到最新一步")

    def change(self, r: Room, i: int, body: Room) -> bool:
        self.guard(r, body.get("revision"))
        name = body.get("command")
        seats = r["seats"]
        if name == "act":
            require(_running(r) and not _controlled(r)[i])
            self._play(r, i, body.get("action", {}))
            return True
        if name == "auto":
            require(_running(r) and type(body.get("enabled")) is bool)
            seats[i]["auto"] = body["enabled"]
        elif name == "leave":
            require(i != 0 and r["game"] is None, "开局后可切换托管，或稍后重连")
            seats[i] = None
            self.store.save(r)
            return False
        elif name == "cover":
            j = body.get("seat")
            require(
                number(j, len(seats)) and j != i and _running(r) and seats[j]["kind"] == "human"
            )
            require(self.online(r, seats[j]) >= 60, "该玩家尚未离线满一分钟")
            seats[j]["auto"] = True
        else:
            if i != 0:
                raise Problem(403, "仅房主可以操作")
            if name == "start":
                self._start(r)
                return True
            if name == "bot":
                j = body.get("seat")
                if (
                    not isinstance(j, int)
                    or not number(j, len(seats))
                    or j == 0
                    or r["game"] is not None
                ):
                    raise Problem(422, "仅可设置未开局的空位或机器人")
                require(not seats[j] or seats[j]["kind"] == "bot", "该位置已有真人")
                level = body.get("level")
                seats[j] = None if level is None else bot(int(j), level)
            elif name == "vacate":
                j = body.get("seat")
                require(number(j, len(seats)) and j != 0 and r["game"] is None and seats[j])
                seats[j] = None
            elif name == "settings":
                for flag in ("show", "fast"):
                    if flag in body:
                        require(type(body[flag]) is bool)
                        r[flag] = body[flag]
                if {"scene", "size", "chart_key"}.intersection(body):
                    scene = body.get("scene", r["scene"])
                    if r["game"] is not None or type(scene) is not str or scene not in SCENES:
                        raise Problem(422, "请在开局前选择有效的剧本或地图规模")
                    key = body.get("chart_key", r.get("chart_key") if r["scene"] == scene else None)
                    r["size"], r["chart_key"] = map_options(
                        scene, body.get("size", r.get("size", "medium")), key
                    )
                    r["scene"] = scene
            elif name == "rematch":
                require(r["game"] is not None and r["game"]["winner"] is not None)
                r.update(game=None, odds=None, match=None, deadline=0)
                for s in seats:
                    if s["kind"] == "human":
                        s["auto"] = False
            elif name == "close":
                self.store.close_room(r)
                with self.lock:
                    self.updates.close_chat(r["code"])
                    self.errors.discard(r["code"])
                return False
            elif name == "retry":
                with self.lock:
                    self.errors.discard(r["code"])
            else:
                raise Problem(400, "未知房间操作")
        if name in ("cover", "auto"):
            self._clock(r, keep=True)
        self.store.save(r)
        return True

    def chat(self, r: Room, i: int, text: object) -> None:
        self.updates.post_chat(r["code"], COLORS[i], r["seats"][i]["name"], chat_text(text))

    def react(self, r: Room, i: int, kind: object) -> None:
        require(_running(r) and isinstance(kind, str) and kind in REACTIONS, "目前无法发送此回应")
        self.updates.react(r["code"], COLORS[i], kind)

    def snapshot(self, r: Room, i: int, since: int = -1, known: str = "") -> Room:
        code = r["code"]
        with self.lock:
            present = [
                bool(
                    s
                    and (
                        s["kind"] == "bot"
                        or ((code, s["uid"]) in self.presence and self.online(r, s) < 22)
                    )
                )
                for s in r["seats"]
            ]
            away = [
                bool(s and s["kind"] == "human" and self.online(r, s) >= 60) for s in r["seats"]
            ]
            result: Room = dict(
                code=code,
                revision=r["rev"],
                online=present,
                away=away,
                chat=[
                    dict(m, i=COLORS.index(m["color"]), time=m["id"])
                    for m in self.updates.chat_since(code, 0)
                ],
                reactions=self.updates.bubbles(code),
                error=code in self.errors,
            )
        self.schedule(r)
        if since == r["rev"]:
            result["unchanged"] = True
            return result
        result.update(
            me=i,
            capacity=len(r["seats"]),
            think_seconds=r.get("think_seconds", 0),
            clock=thinking.view(
                r.get("think_seconds", 0),
                r.get("deadline", 0),
                bool(((r.get("game") or {}).get("last") or {}).get("timed_out")),
            ),
            mode=r["mode"],
            scene=r["scene"],
            size=r.get("size", "medium"),
            chart_key=r.get("chart_key"),
            show=r["show"],
            fast=r["fast"],
            match=r["match"],
            round=r["round"],
            seats=public_seats(r["seats"]),
            state=None,
        )
        g = r["game"]
        if g:
            b = self.store.chart(r["match"])
            if known != r["match"]:
                result["board"] = b
            values = r["odds"] if r["show"] or g["winner"] is not None else None
            result["state"] = game_view(b, g, i, values, can_act=not _controlled(r)[i])
            result["events"] = self.store.events(r["match"], g["seq"], i)
        if not _running(r):
            result["history"] = self.store.history(code, r["seats"][i]["uid"])
        return result

    def replay(self, r: Room, i: int, match: str, seq: int | None) -> Room:
        viewer, players = self.store.replay_member(r["code"], match, r["seats"][i]["uid"])
        if seq is None:
            return dict(
                match=match,
                seats=public_seats(players),
                me=viewer,
                board=self.store.chart(match),
                timeline=self.store.timeline(match),
            )
        g, values = self.store.frame(match, seq)
        return dict(
            match=match,
            state=game_view(self.store.chart(match), g, viewer, values, can_act=False),
            events=self.store.events(match, seq, viewer),
        )

    def fork(self, r: Room, i: int, match: str, seq: int) -> tuple[str, str]:
        require(r["mode"] == "solo" and i == 0)
        self.store.replay_member(r["code"], match, r["seats"][0]["uid"])
        g, _ = self.store.frame(match, seq)
        require(g["winner"] is None, "终局无法继续")
        count = len(g["players"])
        g.update(seq=0, secret=secrets.randbits(128), last=None, private=[None] * count)
        secrets.SystemRandom().shuffle(g["deck"])
        code = "".join(secrets.choice(CODE_CHARS) for _ in range(8))
        token = secrets.token_urlsafe(32)
        seats = [person(r["seats"][0]["name"], token)] + [
            bot(j, r["seats"][j]["level"] if r["seats"][j] else "sailor") for j in range(1, count)
        ]
        alt = dict(
            code=code,
            rev=0,
            think_seconds=r.get("think_seconds", 0),
            scene=g["scene"],
            size=g.get("size", "medium"),
            chart_key=g.get("chart_key"),
            mode="solo",
            seats=seats,
            game=None,
            match=None,
            odds=None,
            show=True,
            fast=r["fast"],
            round=0,
        )
        self.store.create(alt)
        self._start(alt, board=self.store.chart(match), game=g)
        return code, token

    def hint(self, r: Room, i: int, rev: object) -> Room:
        self.guard(r, rev)
        require(_running(r) and r["mode"] == "solo" and r["show"] and not _controlled(r)[i])
        b = self.store.chart(r["match"])
        require(legal(b, r["game"], i), "请等到可以操作时再请求提示")
        return dict(revision=r["rev"], action=choose(b, r["game"], i, "captain"))

    def schedule(self, r: Room) -> None:
        if (
            not self.automatic
            or self.stop.is_set()
            or not _running(r)
            or next_bot(r["game"], _controlled(r)) is None
        ):
            return
        code = r["code"]
        with self.lock:
            if code in self.jobs or code in self.errors:
                return
            self.jobs.add(code)
            self.pool.submit(self._run, code)

    def tick(self, code: str) -> bool:
        r = self.store.read(code)
        if not _running(r):
            return False
        i = next_bot(r["game"], _controlled(r))
        if i is None:
            return False
        action = choose(self.store.chart(r["match"]), r["game"], i, r["seats"][i]["level"])
        self._play(r, i, action)
        return True

    def _run(self, code: str) -> None:
        try:
            while not self.stop.is_set():
                r = self.store.read(code)
                if (
                    not _running(r)
                    or next_bot(r["game"], _controlled(r)) is None
                    or not any(s["kind"] == "human" and self.online(r, s) < 45 for s in r["seats"])
                ):
                    break
                last = (r["game"].get("last") or {}).get("kind")
                hold = 1.15
                if last in (
                    "end",
                    "roll",
                    "robber",
                    "pirate",
                    "knight",
                    "paths",
                    "monopoly",
                    "plenty",
                ):
                    hold = 1.7
                if self.stop.wait(0.12 if r["fast"] else hold):
                    break
                try:
                    if not self.tick(code):
                        break
                except Problem as exc:
                    if exc.status != 409:
                        raise
        except Problem as exc:
            if exc.status != 404:
                logging.exception("Table no longer available")
        except Exception:
            with self.lock:
                self.errors.add(code)
            logging.exception("Maritime bot paused")
        finally:
            with self.lock:
                self.jobs.discard(code)
            # A client poll also restarts work after a race or process restart.
