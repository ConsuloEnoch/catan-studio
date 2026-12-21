"""Opt-in room-only listener for a local HTTPS reverse proxy or Quick Tunnel."""

from __future__ import annotations

import hashlib
import os
import queue
import re
import secrets
import shutil
import subprocess
import threading
import webbrowser
from collections.abc import Iterator
from contextlib import contextmanager, nullcontext
from pathlib import Path
from urllib.parse import urlsplit
from urllib.request import urlopen

from catanatron.web.models import db
from catanatron.web.players import register_web_players
from flask import Flask, Response, redirect, send_from_directory
from flask.typing import ResponseReturnValue
from waitress import create_server

from catan_coach.engine.bot_registry import register_coach_bots
from catan_coach.engine.model_registry import ModelRegistry
from catan_coach.engine.room_review import RoomReviews
from catan_coach.engine.rooms import install_rooms
from catan_coach.engine.trades import install_trade_replies

_RELEASE = "2026.12.2"
_SHA256 = "6957105acaf646bd45a85f651057bde93738a7124dc41d6324f8abfe530a7264"
_TUNNEL_URL = re.compile(r"https://[a-z0-9-]+\.trycloudflare\.com\b")


def public_origin(value: str) -> str:
    try:
        parsed = urlsplit(value)
        port = parsed.port
    except ValueError as exc:
        raise RuntimeError("Invalid public URL") from exc
    if (
        not re.fullmatch(r"https://[A-Za-z0-9.-]+(?::[0-9]{1,5})?/?", value)
        or not parsed.hostname
        or port == 0
    ):
        raise RuntimeError("Provide an HTTPS origin, e.g. https://play.example.org")
    return f"https://{parsed.hostname}" + (f":{port}" if port and port != 443 else "")


def create_public_app(
    *,
    database_path: Path,
    web_root: Path,
    model_path: Path,
    local_url: str,
    public_url: str,
    host_key: str,
    policy_path: Path | None = None,
) -> Flask:
    # This app never registers the original API, even if the proxy rewrites
    # Host and every visitor appears to connect from loopback.
    install_trade_replies()
    register_web_players()
    register_coach_bots(model_path)
    app = Flask(__name__, static_folder=None)
    database_path.parent.mkdir(parents=True, exist_ok=True)
    app.config.update(
        SQLALCHEMY_DATABASE_URI=f"sqlite:///{database_path}",
        ROOMS_SHARED=True,
        ROOM_PUBLIC_URL=public_origin(public_url),
        ROOM_LOCAL_URL=local_url,
        ROOM_HOST_KEY=host_key,
    )
    db.init_app(app)
    with app.app_context():
        db.create_all()
    install_rooms(app)
    app.extensions["studio_models"] = ModelRegistry(
        database_path.parent / "versions",
        model_path,
        policy_path or model_path.with_name("policy.npz"),
    )
    app.extensions["room_reviews"] = RoomReviews(
        database_path.parent / "room-reviews", app.extensions["studio_models"]
    )

    @app.after_request
    def public_headers(response: Response) -> Response:
        response.headers.update(
            {
                "X-Content-Type-Options": "nosniff",
                "Referrer-Policy": "no-referrer",
                "Content-Security-Policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; "
                "img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
            }
        )
        return response

    @app.get("/")
    @app.get("/rooms")
    @app.get("/rooms/<code>")
    @app.get("/assets/<path:asset>")
    @app.get("/<any(favicon.ico,manifest.json,logo192.png,logo512.png):asset>")
    def serve_browser(code: str = "", asset: str = "") -> ResponseReturnValue:
        from flask import request

        if request.path == "/":
            return redirect("/rooms")
        if request.path.startswith("/assets/"):
            return send_from_directory(web_root / "assets", asset, max_age=31536000)
        return send_from_directory(web_root, asset or "index.html")

    return app


def tunnel_binary(directory: Path) -> str:
    binary = shutil.which("cloudflared")
    if binary:
        return binary
    if os.name != "nt":
        raise RuntimeError("Install cloudflared or use --public-url with a reverse proxy")
    directory.mkdir(parents=True, exist_ok=True)
    target = directory / f"cloudflared-{_RELEASE}.exe"
    if target.is_file():
        with target.open("rb") as existing:
            if hashlib.file_digest(existing, "sha256").hexdigest() == _SHA256:
                return str(target)
    url = f"https://github.com/cloudflare/cloudflared/releases/download/{_RELEASE}/cloudflared-windows-amd64.exe"
    print(f"Downloading official cloudflared {_RELEASE} for Windows x64 ...")
    temp = target.with_suffix(f".{secrets.token_hex(6)}.part")
    try:
        with urlopen(url, timeout=45) as source, temp.open("xb") as out:
            shutil.copyfileobj(source, out)
        with temp.open("rb") as file:
            if hashlib.file_digest(file, "sha256").hexdigest() != _SHA256:
                raise RuntimeError("cloudflared checksum mismatch. Download rejected.")
        temp.replace(target)
    except OSError as exc:
        raise RuntimeError(
            "Download failed. Install cloudflared on PATH or use --public-url."
        ) from exc
    finally:
        temp.unlink(missing_ok=True)
    return str(target)


@contextmanager
def quick_tunnel(binary: str, local_url: str) -> Iterator[str]:
    ready: queue.Queue[str] = queue.Queue()
    child = subprocess.Popen(
        [binary, "tunnel", "--url", local_url],
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        encoding="utf-8",
        errors="replace",
    )

    def follow() -> None:
        assert child.stdout is not None
        for line in child.stdout:
            match = _TUNNEL_URL.search(line)
            if match:
                ready.put(match.group())
            if " ERR " in line:
                print(line.rstrip())
        ready.put("")
        print("Public tunnel closed.")

    threading.Thread(target=follow, daemon=True).start()
    try:
        try:
            origin = ready.get(timeout=50)
        except queue.Empty as exc:
            raise RuntimeError("Timed out waiting for a Quick Tunnel URL") from exc
        if not origin:
            raise RuntimeError("Could not open the tunnel. Check cloudflared and your network.")
        yield origin
    finally:
        if child.poll() is None:
            child.terminate()
            try:
                child.wait(timeout=5)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()
        if child.stdout:
            child.stdout.close()


def run_public_server(*, port: int, public_url: str | None, open_browser: bool) -> None:
    from catan_coach.engine.web import (
        _DEFAULT_DATABASE_PATH,
        _DEFAULT_MODEL_PATH,
        _DEFAULT_WEB_ROOT,
        _PROJECT_ROOT,
        _build_browser_assets,
    )

    fixed = public_origin(public_url) if public_url else None
    if not 1 <= port <= 65535:
        raise RuntimeError("Invalid port")
    _build_browser_assets()
    local_url = f"http://127.0.0.1:{port}"
    key = secrets.token_urlsafe(32)
    selected = os.environ.get("CATAN_STUDIO_POLICY")
    app = create_public_app(
        database_path=_DEFAULT_DATABASE_PATH.parent / "public" / "rooms.sqlite",
        web_root=_DEFAULT_WEB_ROOT,
        model_path=_DEFAULT_MODEL_PATH,
        local_url=local_url,
        public_url=fixed or "https://pending.invalid",
        host_key=key,
        policy_path=Path(selected) if selected else None,
    )
    # Bind before opening the tunnel. An occupied port must never proxy some
    # other process (in particular, the single-player Studio server).
    server = create_server(
        app,
        host="127.0.0.1",
        port=port,
        threads=12,
        max_request_body_size=4096,
        max_request_header_size=16384,
    )
    try:
        tunnel = (
            nullcontext(fixed)
            if fixed
            else quick_tunnel(tunnel_binary(_PROJECT_ROOT / "data" / "tools"), local_url)
        )
        with tunnel as origin:
            app.config["ROOM_PUBLIC_URL"] = public_origin(origin)
            print(f"Guest address: {origin}/rooms")
            private_url = f"{local_url}/rooms#host={key}"
            print(f"Private host link (do not share): {private_url}")
            if open_browser:
                threading.Timer(0.5, webbrowser.open, args=(private_url,)).start()
            server.run()
    finally:
        server.close()
        server.task_dispatcher.shutdown()
        app.extensions["room_reviews"].close()
