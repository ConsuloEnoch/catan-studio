"""Private LAN tables. Only a seat holder may read or advance a room.

Keep room documents out of StoredGame: local archives, branching, and coach
routes assume a single trusted viewer and must never resolve a room id.
"""

from __future__ import annotations

import gzip
import hashlib
import json
import logging
import secrets
import socket
import threading
import time
import unicodedata
from collections import OrderedDict, deque
from dataclasses import dataclass, field
from ipaddress import IPv4Address, IPv4Network
from typing import Any, TypedDict
from urllib.parse import urlsplit

from catanatron.game import Game
from catanatron.models.player import Color
from catanatron.registry import REGISTRY
from catanatron.serialization import state_from_json, state_to_json
from catanatron.state_functions import (
    get_actual_victory_points,
    player_key,
    player_num_dev_cards,
    player_num_resource_cards,
)
from catanatron.web.models import db, metadata
from flask import Blueprint, Flask, Response, abort, current_app, jsonify, request
from sqlalchemy import (
    JSON,
    Column,
    Integer,
    String,
    Table,
    Text,
    case,
    delete,
    insert,
    select,
    update,
)
from werkzeug.exceptions import HTTPException

from catan_coach.engine.bot_registry import play_bot_tick
from catan_coach.engine.browser_play import execute_human_action, player_view
from catan_coach.engine.model_registry import VersionUnavailable
from catan_coach.engine.road_rules import install_road_rules, restore_roads
from catan_coach.engine.room_bots import (
    QUICK_BOTS,
    BotSpec,
    bot_options,
    lineups,
    pin_model,
    registry,
    validate_spec,
)
from catan_coach.engine.room_odds import RoomOdds, display, save_display

_CODES = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
_COLORS = tuple(color.value for color in Color)
_HOST = _COLORS[0]
_ONLINE_SECONDS = 30
_REACTIONS = {
    "nice",
    "wow",
    "thanks",
    "wait",
    "trade",
    "deal",
    "WOOD",
    "BRICK",
    "SHEEP",
    "WHEAT",
    "ORE",
}
_REACTION_SECONDS = 4.5
_REACTION_COOLDOWN = 1.5
_CHAT_HISTORY = 80
_CHAT_ROOMS = 128

_rooms = Table(
    "studio_rooms",
    metadata,
    Column("code", String(8), primary_key=True),
    Column("revision", Integer, nullable=False),
    Column("capacity", Integer, nullable=False),
    Column("vps", Integer, nullable=False),
    Column("members", JSON, nullable=False),
    Column("document", Text),
)
bp = Blueprint("rooms", __name__, url_prefix="/api/rooms")


def local_browser() -> bool:
    # Never trust forwarding headers for access to the host's local workspace.
    return request.remote_addr in ("127.0.0.1", "::1") and urlsplit(request.host_url).hostname in (
        "localhost",
        "127.0.0.1",
        "::1",
    )


def lan_addresses(host: str) -> list[str]:
    if host in ("localhost", "127.0.0.1", "::1"):
        return []
    if host != "0.0.0.0":
        return [host]
    try:
        entries = socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET)
    except OSError:
        return []
    addresses = [IPv4Address(str(item[4][0])) for item in entries]
    return list(
        dict.fromkeys(
            str(ip)
            for ip in addresses
            if not ip.is_loopback
            and not ip.is_unspecified
            and not ip.is_link_local
            and (ip.is_private or ip in IPv4Network("100.64.0.0/10"))
        )
    )


class ChatLine(TypedDict):
    id: int
    color: str
    name: str
    text: str


class RoomUpdates:
    """Bound waiting requests so the WSGI server has capacity for writes."""

    def __init__(self) -> None:
        self.condition = threading.Condition()
        self.sequence = 0
        self.slots = threading.BoundedSemaphore(6)
        self.reactions: dict[tuple[str, str], tuple[float, str, str]] = {}
        self.chats: OrderedDict[str, deque[ChatLine]] = OrderedDict()

    def post_chat(self, code: str, color: str, name: str, text: str) -> ChatLine:
        # Keep chat out of game documents, action logs and replay exports.
        with self.condition:
            lines = self.chats.setdefault(code, deque(maxlen=_CHAT_HISTORY))
            self.chats.move_to_end(code)
            if len(self.chats) > _CHAT_ROOMS:
                self.chats.popitem(last=False)
            # The millisecond timestamp also serves as a per-room cursor. Two
            # people hitting send at once must still have distinct IDs.
            now = int(time.time() * 1000)
            stamp = max(now, lines[-1]["id"] + 1) if lines else now
            if sum(m["color"] == color and m["id"] > stamp - 3000 for m in lines) >= 5:
                abort(429, "chat_cooldown")
            message = ChatLine(id=stamp, color=color, name=name, text=text)
            lines.append(message)
            self.notify()
            return message

    def chat_since(self, code: str, after: int | None) -> list[ChatLine]:
        if after is None:
            return []
        with self.condition:
            return [m for m in self.chats.get(code, ()) if m["id"] > after]

    def close_chat(self, code: str) -> None:
        with self.condition:
            self.chats.pop(code, None)

    def react(self, code: str, viewer: str, kind: str) -> str:
        # Only the newest bubble per seat is live. Never touch the game's revision.
        with self.condition:
            now = time.monotonic()
            self.reactions = {
                key: entry
                for key, entry in self.reactions.items()
                if now - entry[0] < _REACTION_SECONDS
            }
            previous = self.reactions.get((code, viewer))
            if previous and now - previous[0] < _REACTION_COOLDOWN:
                abort(429, "reaction_cooldown")
            key = secrets.token_hex(8)
            self.reactions[code, viewer] = (now, key, kind)
            self.notify()
            return key

    def bubbles(self, code: str) -> list[dict[str, Any]]:
        with self.condition:
            now = time.monotonic()
            return [
                {"id": key, "color": seat, "kind": kind, "ms": int(remaining * 1000)}
                for (room, seat), (sent, key, kind) in self.reactions.items()
                if room == code and (remaining := sent + _REACTION_SECONDS - now) > 0
            ]

    def notify(self) -> None:
        with self.condition:
            self.sequence += 1
            self.condition.notify_all()

    def wait(self, observed: int) -> bool:
        if not self.slots.acquire(blocking=False):
            return False
        try:
            # Do not retain a SQLite read transaction or a connection while idle.
            db.session.remove()
            with self.condition:
                self.condition.wait_for(lambda: self.sequence != observed, timeout=4.0)
            return True
        finally:
            self.slots.release()


def install_rooms(app: Flask) -> None:
    install_road_rules()
    app.register_blueprint(bp)
    app.extensions["room_presence"] = {}
    app.extensions["room_updates"] = RoomUpdates()
    app.extensions["room_odds"] = RoomOdds()
    app.extensions["room_workers"] = BotTurns(app)

    @app.before_request
    def limit_network_access() -> None:
        if request.endpoint in ("static", "serve_browser"):
            return
        origin = request.headers.get("Origin")
        public = app.config.get("ROOM_PUBLIC_URL")
        if public:
            if origin and origin not in (public, app.config["ROOM_LOCAL_URL"]):
                abort(403)
            if request.endpoint == "rooms.create":
                key = request.headers.get("X-Room-Host", "")
                if (
                    not key.isascii()
                    or not key
                    or not secrets.compare_digest(key, app.config["ROOM_HOST_KEY"])
                ):
                    abort(403, "host_only")
            return
        if origin and origin != request.host_url.rstrip("/"):
            abort(403)
        if request.blueprint != bp.name and not local_browser():
            abort(403)


@bp.before_request
def limit_body() -> None:
    request.max_content_length = 4096


@bp.after_request
def no_cache(response: Response) -> Response:
    response.cache_control.no_store = True
    if (
        response.is_json
        and (response.content_length or 0) > 2048
        and request.accept_encodings["gzip"] > 0
    ):
        response.set_data(gzip.compress(response.get_data(), compresslevel=2))
        response.headers["Content-Encoding"] = "gzip"
        response.vary.add("Accept-Encoding")
    return response


@bp.errorhandler(HTTPException)
def room_error(error: HTTPException) -> tuple[Response, int]:
    return jsonify(error=error.description), error.code or 400


@bp.errorhandler(VersionUnavailable)
def missing_room_model(error: VersionUnavailable) -> tuple[Response, int]:
    return jsonify(error="room_model_unavailable"), 409


@bp.get("/info")
def info() -> Response:
    if public := current_app.config.get("ROOM_PUBLIC_URL"):
        return jsonify(local=False, shared=True, addresses=[], public_url=public)
    return jsonify(
        local=local_browser(),
        shared=current_app.config.get("ROOMS_SHARED", False),
        addresses=current_app.config.get("ROOM_ADDRESSES", []) if local_browser() else [],
    )


def _body() -> dict[str, Any]:
    body = request.get_json(silent=True)
    if not isinstance(body, dict):
        abort(400, "invalid_request")
    return body


def _name(body: dict[str, Any]) -> str:
    name = body.get("name")
    if not isinstance(name, str) or not name.isprintable() or not 1 <= len(name.strip()) <= 16:
        abort(400, "invalid_name")
    return name.strip()


def _digest(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def _bot_frame(game: Game) -> dict[str, Any]:
    """Small, server-private snapshot between two moves in the same commit."""
    state = game.state
    players = dict(state.player_state)
    for color in state.colors:
        key = player_key(state, color)
        players[f"{key}_NUM_RESOURCES_IN_HAND"] = player_num_resource_cards(state, color)
        players[f"{key}_NUM_DEVELOPMENT_CARDS_IN_HAND"] = player_num_dev_cards(state, color)
    return {
        "state_index": len(state.action_records),
        "current_color": state.current_color().value,
        "current_prompt": state.current_prompt.value,
        "current_turn_index": state.current_turn_index,
        "is_initial_build_phase": state.is_initial_build_phase,
        "is_road_building": state.is_road_building,
        "player_state": players,
    }


@dataclass
class Room:
    code: str
    revision: int
    capacity: int
    vps: int
    members: dict[str, dict[str, str]]
    document: str | None = None
    bots: dict[str, BotSpec] = field(default_factory=dict)
    show_win_rates: bool = False
    win_rate_version: int = 0

    @property
    def colors(self) -> tuple[str, ...]:
        return _COLORS[: self.capacity]

    def authenticate(self) -> str:
        header = request.headers.get("Authorization", "")
        if header.startswith("Bearer "):
            digest = _digest(header[7:])
            for color, member in self.members.items():
                if secrets.compare_digest(member["digest"], digest):
                    return color
        abort(403, "invalid_seat")

    def seat(self, name: str) -> tuple[str, str]:
        if self.document:
            abort(409, "already_started")
        if len(self.members) + len(self.bots) >= self.capacity:
            abort(409, "room_full")
        if any(m["name"].casefold() == name.casefold() for m in self.members.values()):
            abort(409, "name_taken")
        color = next(c for c in self.colors if c not in self.members and c not in self.bots)
        token = secrets.token_urlsafe(32)
        self.members[color] = {"name": name, "digest": _digest(token)}
        return color, token

    def game(self, document: dict[str, Any] | None = None) -> Game:
        # The engine shuffles turn order, but player identities stay bound to colors.
        players = REGISTRY.build_all(
            ["HUMAN" if c in self.members else self.bots.get(c, "F") for c in self.colors]
        )
        if self.document:
            data = document or json.loads(self.document)
            game = state_from_json(data, players)
            restore_roads(game)
            game.studio_version = data.get("_room_model")
        else:
            game = Game(players=players, vps_to_win=self.vps)
            game.studio_version = pin_model(game)
        return game

    def save(
        self, game: Game | None = None, *, lineup_changed: bool = False, worker: bool = False
    ) -> None:
        if game is not None:
            # Commit the human move before expensive searches. A worker advances
            # the same saved position, without holding an HTTP request open.
            defer = not worker and any(bot["key"] not in QUICK_BOTS for bot in self.bots.values())
            frames = []
            while not defer and game.winning_color() is None and game.state.current_player().is_bot:
                # Include the worker's starting ply: a poll can straddle both commits.
                if game.state.action_records:
                    frames.append(_bot_frame(game))
                play_bot_tick(game, registry())
            # Keep only this burst. Older rooms have no intermediate frames.
            self.document = json.dumps(
                {**state_to_json(game), "_room_frames": frames, "_room_model": game.studio_version}
            )
        revision = self.revision
        self.revision += 1
        fields = {column.name: getattr(self, column.name) for column in _rooms.c}
        if revision == 0:
            db.session.execute(insert(_rooms).values(**fields))
        else:
            # Compare-and-swap also protects the last open seat and concurrent starts.
            condition = (_rooms.c.code == self.code) & (_rooms.c.revision == revision)
            if self.members:
                result = db.session.execute(update(_rooms).where(condition).values(**fields))
            else:
                result = db.session.execute(delete(_rooms).where(condition))
            if result.rowcount != 1:
                db.session.rollback()
                abort(409, "room_changed")
        if lineup_changed or not self.members:
            db.session.execute(delete(lineups).where(lineups.c.code == self.code))
            if self.members and self.bots:
                db.session.execute(insert(lineups).values(code=self.code, specs=self.bots))
        if not self.members:
            db.session.execute(delete(display).where(display.c.code == self.code))
        db.session.commit()
        current_app.extensions["room_updates"].notify()

    def presence(self, viewer: str) -> list[str]:
        # Presence is ephemeral. A timeout never transfers ownership of a seat.
        last_seen: dict[str, float] = current_app.extensions["room_presence"]
        now = time.monotonic()
        last_seen[self.members[viewer]["digest"]] = now
        return [
            color
            for color, member in self.members.items()
            if now - last_seen.get(member["digest"], -_ONLINE_SECONDS) < _ONLINE_SECONDS
        ]

    def response(
        self,
        viewer: str,
        *,
        token: str | None = None,
        game: Game | None = None,
        reactions: list[dict[str, Any]] | None = None,
        chat: list[ChatLine] | None = None,
    ) -> Response:
        view = None
        frames = []
        specs = self.bots
        options = None
        if not self.document and viewer == _HOST:
            options = bot_options(self.capacity, self.vps)
        if self.document:
            document = json.loads(self.document)
            game = game or self.game(document)
            specs = {p.color.value: REGISTRY.spec_of(p) for p in game.state.players if p.is_bot}
            view = player_view(game, viewer)
            if game.state.current_player().is_bot and not view["winning_color"]:
                if failure := document.get("_bot_error"):
                    view["bot_error"] = failure
                else:
                    current_app.extensions["room_workers"].start(self.code, self.revision)
            # Use the same visibility boundary as the live board. In particular, only
            # totals for other seats, never their card types or hidden points.
            for frame in document.get("_room_frames", []):
                players = frame.pop("player_state")
                frame["player_state"] = {key: players[key] for key in view["player_state"]}
                frames.append(frame)
            for redundant in ("map", "board", "buildings_by_color"):
                view.pop(redundant, None)
            view["viewer_color"] = viewer
            view["player_names"] = {c: m["name"] for c, m in self.members.items()}
            # Bank differences between two discards reveal the private card.
            view["resource_freqdeck"] = []
            if viewer != view["current_color"] or view["winning_color"]:
                view["current_playable_actions"] = []
            if view["winning_color"]:
                view["final_scores"] = {
                    c.value: int(get_actual_victory_points(game.state, c))
                    for c in game.state.colors
                }
        return jsonify(
            code=self.code,
            revision=self.revision,
            capacity=self.capacity,
            vps=self.vps,
            show_win_rates=self.show_win_rates,
            win_rate_version=self.win_rate_version,
            players={c: m["name"] for c, m in self.members.items()},
            bots=specs,
            bot_options=options,
            viewer=viewer,
            online=self.presence(viewer),
            state=view,
            frames=frames,
            reactions=reactions or [],
            chat=chat or [],
            **({"token": token} if token else {}),
        )


def _load(code: str, since: int | None = None) -> Room:
    columns = _rooms.c
    # Heartbeats read only membership and revision when the board hasn't changed.
    document = (
        case((columns.revision == since, None), else_=columns.document)
        if since is not None and 0 <= since < 2**63
        else columns.document
    )
    row = db.session.execute(
        select(
            columns.code,
            columns.revision,
            columns.capacity,
            columns.vps,
            columns.members,
            document.label("document"),
            lineups.c.specs,
            display.c.enabled,
            display.c.version,
        )
        .outerjoin(lineups, lineups.c.code == columns.code)
        .outerjoin(display, display.c.code == columns.code)
        .where(columns.code == code)
    ).first()
    if row is None:
        abort(404, "room_not_found")
    return Room(
        row.code,
        row.revision,
        row.capacity,
        row.vps,
        row.members,
        row.document,
        row.specs or {},
        bool(row.enabled),
        row.version or 0,
    )


class BotTurns:
    """One worker per pending room revision, resumed on read after a restart."""

    def __init__(self, app: Flask) -> None:
        self.app = app
        self.lock = threading.Lock()
        self.slots = threading.BoundedSemaphore(2)
        self.active: set[tuple[str, int]] = set()

    def start(self, code: str, revision: int) -> None:
        with self.lock:
            if (code, revision) in self.active:
                return
            self.active.add((code, revision))
        threading.Thread(target=self._run, args=(code, revision), daemon=True).start()

    def _run(self, code: str, revision: int) -> None:
        try:
            with self.slots, self.app.app_context():
                room = _load(code)
                db.session.remove()
                if room.revision != revision or not room.document:
                    return
                try:
                    room.save(room.game(), worker=True)
                except HTTPException:
                    # A newer revision already owns this turn.
                    return
                except Exception as error:
                    logging.exception("Room bot could not finish its turn")
                    db.session.rollback()
                    saved = _load(code)
                    if saved.revision == revision and saved.document:
                        reason = (
                            "room_model_unavailable"
                            if isinstance(error, VersionUnavailable)
                            else "bot_failed"
                        )
                        saved.document = json.dumps(
                            {**json.loads(saved.document), "_bot_error": reason}
                        )
                        saved.save()
        finally:
            with self.lock:
                self.active.discard((code, revision))


@bp.post("")
def create() -> Response:
    body = _body()
    capacity, vps = body.get("capacity", 4), body.get("vps", 10)
    if (
        type(capacity) is not int
        or capacity not in (3, 4)
        or type(vps) is not int
        or not 3 <= vps <= 20
    ):
        abort(400, "invalid_settings")
    code = "".join(secrets.choice(_CODES) for _ in range(8))
    room = Room(code, 0, capacity, vps, {})
    viewer, token = room.seat(_name(body))
    room.save()
    return room.response(viewer, token=token)


@bp.post("/<code>/join")
def join(code: str) -> Response:
    room = _load(code)
    viewer, token = room.seat(_name(_body()))
    room.save()
    return room.response(viewer, token=token)


@bp.get("/<code>")
def read(code: str) -> Response:
    updates: RoomUpdates = current_app.extensions["room_updates"]
    observed = updates.sequence
    since = request.args.get("since", type=int)
    room = _load(code, since)
    viewer = room.authenticate()
    after = request.headers.get("X-Room-Chat", type=int)
    chat = updates.chat_since(code, after)
    # After a restart the browser may still be polling the pending bot revision.
    # A full read schedules its worker again even if no tab has been refreshed.
    if (
        since == room.revision
        and room.members[viewer]["digest"] not in current_app.extensions["room_presence"]
    ):
        room = _load(code)
        return room.response(room.authenticate(), reactions=updates.bubbles(code), chat=chat)
    waited = False
    # A bubble may arrive in the gap between long polls. Compare live IDs before
    # sleeping. Old clients that did not opt in retain their normal wait cycle.
    seen = request.headers.get("X-Room-Reactions")
    bubbles = updates.bubbles(code)
    unread = seen is not None and any(b["id"] not in seen.split(",") for b in bubbles)
    if (
        since == room.revision
        and request.headers.get("X-Room-Display", room.win_rate_version, type=int)
        == room.win_rate_version
        and not chat
        and not unread
        and request.headers.get("Prefer") == "wait=4"
    ):
        room.presence(viewer)
        waited = updates.wait(observed)
        if waited:
            room = _load(code, since)
            viewer = room.authenticate()
            bubbles = updates.bubbles(code)
            chat = updates.chat_since(code, after)
    if since == room.revision:
        return jsonify(
            revision=since,
            show_win_rates=room.show_win_rates,
            win_rate_version=room.win_rate_version,
            online=room.presence(viewer),
            waited=waited,
            reactions=bubbles,
            chat=chat,
        )
    return room.response(viewer, reactions=bubbles, chat=chat)


@bp.post("/<code>/win-rates")
def toggle_win_rates(code: str) -> Response:
    room = _load(code)
    if room.authenticate() != _HOST:
        abort(403, "host_only")
    body = _body()
    enabled = body.get("enabled")
    version = body.get("version")
    if type(enabled) is not bool or type(version) is not int:
        abort(400, "invalid_request")
    if version != room.win_rate_version or (
        room.document and room.game().winning_color() is not None
    ):
        abort(409, "room_changed")
    save_display(code, enabled, version)
    current_app.extensions["room_updates"].notify()
    return jsonify(show_win_rates=enabled, win_rate_version=version + 1)


@bp.get("/<code>/win-probabilities")
def room_win_probabilities(code: str) -> Response:
    room = _load(code)
    room.authenticate()
    if not room.show_win_rates:
        abort(403, "win_rates_hidden")
    if not room.document:
        abort(409, "not_started")
    game = room.game()
    if game.winning_color() is not None or request.args.get("state_index") != str(
        len(game.state.action_records)
    ):
        abort(409, "room_changed")
    db.session.remove()
    return jsonify(current_app.extensions["room_odds"].read(game))


@bp.post("/<code>/chat")
def post_chat(code: str) -> Response:
    room = _load(code)
    viewer = room.authenticate()
    text = _body().get("text")
    if not isinstance(text, str):
        abort(400, "invalid_chat")
    text = text.replace("\r\n", "\n").strip()
    # Permit ordinary Unicode and emoji sequences, but not control characters
    # or directional overrides that could disguise the sender.
    if (
        not 1 <= len(text) <= 240
        or not text.strip("\u200d \n")
        or any(unicodedata.category(c) in ("Cc", "Cf", "Cs") and c not in "\n\u200d" for c in text)
    ):
        abort(400, "invalid_chat")
    updates: RoomUpdates = current_app.extensions["room_updates"]
    return jsonify(updates.post_chat(code, viewer, room.members[viewer]["name"], text))


@bp.post("/<code>/reactions")
def react(code: str) -> Response:
    room = _load(code)
    viewer = room.authenticate()
    kind = _body().get("kind")
    if not isinstance(kind, str) or kind not in _REACTIONS:
        abort(400, "invalid_reaction")
    if not room.document or room.game().winning_color() is not None:
        abort(409, "room_changed")
    updates: RoomUpdates = current_app.extensions["room_updates"]
    key = updates.react(code, viewer, kind)
    return jsonify(id=key, color=viewer, kind=kind, ms=int(_REACTION_SECONDS * 1000))


@bp.post("/<code>/leave")
def leave(code: str) -> Response:
    room = _load(code)
    viewer = room.authenticate()
    if room.document:
        abort(409, "already_started")
    body = _body()
    target = body.get("color", viewer)
    if target != viewer and viewer != _HOST:
        abort(403, "host_only")
    if (
        body.get("revision") != room.revision
        or target not in room.colors
        or target not in room.members
    ):
        abort(409, "room_changed")
    if target == _HOST:
        room.members.clear()
    else:
        del room.members[target]
    room.save()
    if not room.members:
        current_app.extensions["room_updates"].close_chat(code)
    return jsonify(left=True) if target == viewer else room.response(viewer)


@bp.post("/<code>/bots")
def configure_bot(code: str) -> Response:
    room = _load(code)
    viewer = room.authenticate()
    if viewer != _HOST:
        abort(403, "host_only")
    body = _body()
    if room.document or body.get("revision") != room.revision:
        abort(409, "room_changed")
    color = body.get("color")
    if color not in room.colors or color in room.members or "spec" not in body:
        abort(400, "invalid_bot_seat")
    if body["spec"] is None:
        room.bots.pop(color, None)
    else:
        if color not in room.bots and len(room.bots) >= room.capacity - 2:
            abort(409, "reserve_human")
        room.bots[color] = validate_spec(body["spec"], color, room.capacity, room.vps)
    room.save(lineup_changed=True)
    return room.response(viewer)


@bp.post("/<code>/bots/retry")
def retry_bot(code: str) -> Response:
    room = _load(code)
    viewer = room.authenticate()
    if viewer != _HOST:
        abort(403, "host_only")
    if not room.document or _body().get("revision") != room.revision:
        abort(409, "room_changed")
    saved = json.loads(room.document)
    if not saved.pop("_bot_error", None):
        abort(409, "room_changed")
    room.document = json.dumps(saved)
    room.save()
    return room.response(viewer)


@bp.post("/<code>/start")
def start(code: str) -> Response:
    room = _load(code)
    viewer = room.authenticate()
    if viewer != _HOST:
        abort(403, "host_only")
    if room.document or _body().get("revision") != room.revision:
        abort(409, "room_changed")
    if len(room.members) < 2:
        abort(409, "need_players")
    game = room.game()
    room.bots = {p.color.value: REGISTRY.spec_of(p) for p in game.state.players if p.is_bot}
    room.save(game, lineup_changed=True)
    return room.response(viewer, game=game)


@bp.post("/<code>/actions")
def act(code: str) -> Response:
    room = _load(code)
    viewer = room.authenticate()
    if not room.document:
        abort(409, "not_started")
    game = room.game()
    body = _body()
    index = body.get("state_index")
    if type(index) is not int:
        abort(400, "invalid_index")
    if index != len(game.state.action_records) or game.winning_color() is not None:
        abort(409, "room_changed")
    if game.state.current_color().value != viewer:
        abort(403, "wrong_turn")
    execute_human_action(game, body.get("action"))
    room.save(game)
    return room.response(viewer, game=game)


@bp.post("/<code>/review")
@bp.post("/<code>/review/select", defaults={"selecting": True})
def review(code: str, selecting: bool = False) -> Response:
    room = _load(code)
    viewer = room.authenticate()
    if not room.document:
        abort(409, "not_finished")
    game = room.game()
    if game.winning_color() is None:
        abort(409, "not_finished")
    retry = request.args.get("retry") == "1"
    if (selecting or retry) and viewer != _HOST:
        abort(403, "host_only")
    choice = None
    if selecting:
        choice = _body()
        if set(choice) == {"report_id"}:
            if not isinstance(choice["report_id"], str):
                abort(400, "invalid_review")
        else:
            strategy = choice.get("strategy")
            if strategy not in ("immediate", "search", "gnn") or choice.keys() - {
                "strategy",
                "simulations",
            }:
                abort(400, "invalid_review")
            immediate = strategy == "immediate"
            count = choice.setdefault("simulations", 0 if immediate else 24)
            if type(count) is not int or (count != 0 if immediate else not 1 <= count <= 128):
                abort(400, "invalid_review")
    elif request.data and request.get_json(silent=True) != {}:
        abort(400, "invalid_review")
    try:
        result = current_app.extensions["room_reviews"].read(
            game,
            choice=choice,
            retry=retry,
            known=request.args.get("known", ""),
            progress=not selecting and request.args.get("progress") == "1",
            watch=not selecting and request.args.get("watch") == "1",
        )
    except VersionUnavailable:
        abort(409, "review_unavailable")
    except KeyError:
        abort(404, "report_not_found")
    return jsonify(result)
