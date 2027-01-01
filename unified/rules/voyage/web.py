"""The sea table HTTP boundary. No access to the Studio archive or training files."""

from __future__ import annotations

import gzip
import ipaddress
import logging
import re
import secrets
import socket
import threading
import time
from collections import defaultdict, deque
from pathlib import Path
from urllib.parse import urlsplit

from flask import Flask, Request, Response, jsonify, request, send_from_directory
from flask.json.provider import DefaultJSONProvider
from werkzeug.exceptions import HTTPException

from . import VERSION
from .atlas import BASE, SIZES
from .board import SCENES
from .engine import COSTS, RuleError, fresh
from .forecast import estimator
from .quests import ARM_COST, DELIVERY_COST, FINAL_ROUND, LOOM_COST, PROJECTS
from .rooms import Tables
from .store import Problem, Room

STATIC = Path(__file__).resolve().parent / "static"


def local_addresses() -> list[str]:
    try:
        addresses = {
            str(a[4][0]) for a in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET)
        }
    except OSError:
        return []
    private = tuple(
        ipaddress.ip_network(block)
        for block in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "100.64.0.0/10")
    )
    return sorted(
        (v for v in addresses if any(ipaddress.ip_address(v) in group for group in private)),
        key=lambda v: (not v.startswith("192.168."), not v.startswith("10."), v),
    )


def body(req: Request) -> Room:
    data = req.get_json(silent=True)
    if not isinstance(data, dict):
        raise Problem(400, "请求格式不正确")
    return data


def _num(raw: str | None, default: int = -1) -> int:
    if raw is None:
        return default
    if not re.fullmatch(r"[0-9]{1,9}", raw):
        raise Problem(400, "步号无效")
    return int(raw)


def create_app(
    database: Path,
    *,
    port: int = 5019,
    network: str = "local",
    public_url: str = "",
    owner_key: str = "",
    automatic: bool = True,
) -> Flask:
    if network not in ("local", "lan", "public") or (network == "public" and not owner_key):
        raise ValueError("invalid listener configuration")
    app = Flask(__name__, static_folder=None)
    app.config["MAX_CONTENT_LENGTH"] = 8192
    if isinstance(app.json, DefaultJSONProvider):
        app.json.ensure_ascii = False
    tables = Tables(database, automatic=automatic)
    app.extensions["tables"] = tables
    forecasts = {s + "/medium": "V1" for s in BASE} if estimator() is not None else {}
    try:
        from .voyage_model import current_model

        predictor = current_model()
        if predictor:
            forecasts.update(dict.fromkeys(predictor.settings["accepted"], "V2"))
    except (ValueError, OSError, ImportError, KeyError, RuntimeError, TypeError):
        logging.exception("Could not initialize voyage estimates")
    lan = local_addresses() if network == "lan" else []
    urls = [f"http://{addr}:{port}" for addr in lan] if network != "public" else [public_url]
    local_hosts = {"127.0.0.1", "localhost", "::1"}
    limits: dict[str, deque[float]] = defaultdict(deque)
    lock = threading.Lock()

    def host() -> bool:
        if network == "public":
            return secrets.compare_digest(
                request.headers.get("X-Table-Owner", "").encode(), owner_key.encode()
            )
        return (
            request.remote_addr in local_hosts
            and urlsplit(request.host_url).hostname in local_hosts
        )

    def session(code: str) -> tuple[Room, int]:
        if not re.fullmatch("[A-Z0-9]{8}", code):
            raise Problem(404, "未知房间")
        auth = request.headers.get("Authorization", "")
        if not auth.startswith("Bearer ") or len(auth) > 180:
            raise Problem(403, "需要席位凭证")
        return tables.enter(code, auth[7:])

    @app.before_request
    def origin() -> None:
        if request.method == "OPTIONS" or (
            request.headers.get("Sec-Fetch-Site") == "cross-site"
            and request.path.startswith("/api/")
        ):
            raise Problem(403, "不接受跨站操作")
        if request.method == "POST":
            incoming = request.headers.get("Origin")
            if incoming and incoming not in {request.host_url.rstrip("/"), public_url}:
                raise Problem(403, "来源与当前服务不符")
            if not request.is_json:
                raise Problem(415, "请使用 JSON 请求")
            if request.path.endswith("/join"):
                # A public proxy need not forward a trustworthy peer address.
                key = request.remote_addr or "?"
                now = time.monotonic()
                with lock:
                    recent = limits[key]
                    while recent and now - recent[0] > 60:
                        recent.popleft()
                    if len(recent) > 100:
                        raise Problem(429, "尝试过于频繁")
                    recent.append(now)

    @app.after_request
    def headers(resp: Response) -> Response:
        resp.headers["Cache-Control"] = (
            "no-store" if request.path.startswith("/api/") else "no-cache"
        )
        if request.path.startswith("/assets/art/") and resp.status_code == 200:
            resp.headers["Cache-Control"] = "public,max-age=86400"
        # Large static charts and per-seat play states dominate a slow link.
        # Never compress a response that hands out a seat credential.
        compressible = (request.method == "GET" and request.path.startswith("/api/")) or (
            request.path.endswith((".js", ".css")) and not request.headers.get("Range")
        )
        if compressible and resp.status_code == 200 and "Content-Encoding" not in resp.headers:
            resp.vary.add("Accept-Encoding")
            if request.accept_encodings["gzip"] > 0 and (resp.content_length or 0) > 950:
                resp.direct_passthrough = False
                resp.set_data(gzip.compress(resp.get_data(), compresslevel=3, mtime=0))
                resp.headers["Content-Encoding"] = "gzip"
                resp.headers.pop("ETag", None)
        resp.headers["Referrer-Policy"] = "no-referrer"
        resp.headers["X-Content-Type-Options"] = "nosniff"
        resp.headers["X-Frame-Options"] = "DENY"
        resp.headers["Content-Security-Policy"] = (
            "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; "
            "connect-src 'self'; media-src 'self' blob:; base-uri 'none'; object-src 'none'; frame-ancestors 'none'"
        )
        return resp

    @app.errorhandler(Problem)
    def problem(error: Problem) -> tuple[Response, int]:
        return jsonify(error=str(error)), error.status

    @app.errorhandler(RuleError)
    def illegal(error: RuleError) -> tuple[Response, int]:
        return jsonify(error=str(error)), 422

    @app.errorhandler(HTTPException)
    def http(error: HTTPException) -> tuple[Response, int]:
        return jsonify(error="请求过大" if error.code == 413 else "未找到此操作"), error.code or 500

    @app.get("/")
    @app.get("/join/<code>")
    @app.get("/room/<code>")
    def index(code: str = "") -> Response:
        return send_from_directory(STATIC, "index.html")

    @app.get("/assets/<path:asset>")
    def static_file(asset: str) -> Response:
        return send_from_directory(STATIC, asset)

    @app.get("/api/info")
    def info() -> Response:
        can_open = host()
        return jsonify(
            version=VERSION,
            network=network,
            can_create=can_open,
            urls=urls if can_open or network == "public" else [],
            scenes=SCENES,
            sizes=SIZES,
            final_round=FINAL_ROUND,
            projects=PROJECTS,
            special_costs=dict(arm=ARM_COST, weave=LOOM_COST, deliver=DELIVERY_COST),
            costs=COSTS,
            model=bool(forecasts),
            forecasts=forecasts,
        )

    @app.get("/api/charts/<scene>")
    def preview(scene: str) -> Response:
        if scene not in SCENES:
            raise Problem(404, "未找到海图")
        size = request.args.get("size", "medium")
        if size not in SIZES:
            raise Problem(400, "海图规模无效")
        key = _num(request.args.get("chart_key"), 814)
        if scene != "SC_NEW" and "chart_key" in request.args:
            raise Problem(400, "此剧本不能指定编号")
        count = _num(request.args.get("capacity"), 4)
        preview_map, example = fresh(
            scene, count, seed=7619, size=size, chart_key=key if scene == "SC_NEW" else None
        )
        preview_map["markers"] = example["quest"]
        return jsonify(preview_map)

    def enter_response(code: str, token: str) -> Response:
        r, i = tables.enter(code, token)
        return jsonify(**tables.snapshot(r, i), token=token)

    @app.post("/api/rooms")
    def create() -> Response:
        if not host():
            raise Problem(403, "请通过房主端创建")
        return enter_response(*tables.create(body(request)))

    @app.post("/api/rooms/<code>/join")
    def join(code: str) -> Response:
        if not re.fullmatch("[A-Z0-9]{8}", code):
            raise Problem(404, "房间号无效")
        data = body(request)
        for attempt in range(4):
            try:
                token = tables.join(code, data.get("name"), data.get("claim"))
                return enter_response(code, token)
            except Problem as exc:
                if exc.status != 409 or attempt == 3:
                    raise
        raise Problem(409, "请重新入座")

    @app.get("/api/rooms/<code>")
    def read(code: str) -> Response:
        r, i = session(code)
        since = _num(request.args.get("since"))
        data = tables.snapshot(r, i, since, request.args.get("known", ""))
        if data.get("unchanged") and "chat_since" in request.args:
            last = data["chat"][-1]["time"] if data["chat"] else 0
            if str(last) == request.args.get("chat_since"):
                data.pop("chat")
        return jsonify(data)

    @app.get("/api/rooms/<code>/brief")
    def brief(code: str) -> Response:
        # A guest opening an invite sees the chosen chart before taking a seat.
        if not re.fullmatch("[A-Z0-9]{8}", code):
            raise Problem(404, "房间号无效")
        r = tables.store.read(code)
        if r["mode"] != "friends":
            raise Problem(404, "非联机房间")
        return jsonify(
            scene=r["scene"],
            size=r.get("size", "medium"),
            chart_key=r.get("chart_key"),
            started=r["game"] is not None,
            capacity=len(r["seats"]),
            think_seconds=r.get("think_seconds", 0),
        )

    @app.post("/api/rooms/<code>/command")
    def command(code: str) -> Response:
        r, i = session(code)
        payload = body(request)
        # Control changes can follow a fast bot within the same match. A move,
        # trade response or lobby mutation must always match the exact revision.
        independent = (
            r["game"] is not None
            and payload.get("match") == r["match"]
            and (
                payload.get("command") == "auto"
                or (
                    payload.get("command") == "settings"
                    and not {"scene", "size", "chart_key"}.intersection(payload)
                )
            )
        )
        for attempt in range(3):
            try:
                if independent and payload.get("match") == r["match"]:
                    payload["revision"] = r["rev"]
                if not tables.change(r, i, payload):
                    return jsonify(left=True)
                break
            except Problem as exc:
                if not independent or exc.status != 409 or attempt == 2:
                    raise
                r, i = session(code)
                if r["match"] != payload.get("match"):
                    raise
        return jsonify(tables.snapshot(r, i, known=request.args.get("known", "")))

    @app.post("/api/rooms/<code>/chat")
    def message(code: str) -> Response:
        r, i = session(code)
        tables.chat(r, i, body(request).get("text"))
        return jsonify(tables.snapshot(r, i, r["rev"]))

    @app.post("/api/rooms/<code>/reactions")
    def react(code: str) -> Response:
        r, i = session(code)
        tables.react(r, i, body(request).get("kind"))
        return jsonify(reactions=tables.updates.bubbles(code))

    @app.post("/api/rooms/<code>/hint")
    def hint(code: str) -> Response:
        r, i = session(code)
        return jsonify(tables.hint(r, i, body(request).get("revision")))

    @app.get("/api/rooms/<code>/matches/<match>")
    def replay(code: str, match: str) -> Response:
        r, i = session(code)
        seq = request.args.get("seq")
        return jsonify(tables.replay(r, i, match, _num(seq) if seq is not None else None))

    @app.post("/api/rooms/<code>/matches/<match>/fork")
    def fork(code: str, match: str) -> Response:
        if not host():
            raise Problem(403, "请在房主端继续")
        r, i = session(code)
        seq = body(request).get("seq")
        if type(seq) is not int or not 0 <= seq < 10**9:
            raise Problem(400, "步号无效")
        return enter_response(*tables.fork(r, i, match, seq))

    return app
