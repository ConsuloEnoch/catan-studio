"""Local host for the two rule engines, with an opt-in, separate guest listener."""

from __future__ import annotations

import argparse
import json
import logging
import re
import secrets
import sqlite3
import sys
import threading
from pathlib import Path
from typing import Any

APP = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(APP))

from catan_coach.engine.model_registry import ModelRegistry
from catan_coach.engine.web import create_local_app, db
from flask import Flask, jsonify, request, send_from_directory
from voyage.store import Problem
from voyage.web import create_app as create_voyage
from werkzeug.middleware.dispatcher import DispatcherMiddleware

from host.library import MAX_BYTES, Library
from host.sharing import Sharing, refuse, serve, stop_server

VERSION = "2.3.0"
LOCAL = {"127.0.0.1", "::1"}
CONTROL = APP / "shared"


class Studio:
    def __init__(self, data: Path, exe: Path, friend_port: int = 5031):
        self.data = data
        self.stop = threading.Event()
        self.nonce = secrets.token_urlsafe(32)
        self.sharing = Sharing(self, data, friend_port)
        classic = data / "classic" / "games.sqlite"
        sea = data / "voyage" / "voyage.sqlite3"
        classic.parent.mkdir(exist_ok=True, parents=True)
        sea.parent.mkdir(exist_ok=True, parents=True)
        classic_folder = APP / "classic"
        model = classic_folder / "model.txt"
        # Keep both existing version identities resolvable for pre-merge saves.
        ModelRegistry(classic.parent / "versions", model, classic_folder / "policy.npz").installed()
        self.classic = create_local_app(
            database_path=classic,
            web_root=classic_folder / "web",
            model_path=model,
            policy_path=classic_folder / "gnn-s.npz",
        )
        registry = self.classic.extensions["studio_models"]
        registry.installed()
        self.sea = create_voyage(sea, network="local")
        # Keep the original static URLs so cached pages and guest links
        # continue to work. Both game modes read the very same original bytes.
        atlas_index = APP / "host" / "shared-art.json"
        if atlas_index.is_file():
            aliases = json.loads(atlas_index.read_bytes())
            original = self.sea.view_functions["static_file"]

            def art_file(asset: str):
                if asset in aliases:
                    return send_from_directory(classic_folder / "web", aliases[asset])
                return original(asset)

            self.sea.view_functions["static_file"] = art_file
        self.library = Library(classic, sea, registry, exe)
        self.admin = Flask("studio", static_folder=None)
        self.admin.config["MAX_CONTENT_LENGTH"] = MAX_BYTES
        self.install()
        self.dispatch = DispatcherMiddleware(
            self.classic, {"/sea": self.sea, "/studio": self.admin}
        )

    def maritime_room(self, code: str) -> bool:
        try:
            return self.sea.extensions["tables"].store.read(code)["mode"] == "friends"
        except Problem:
            return False

    def __call__(self, env: dict, start: Any) -> Any:
        # The local controller never accepts a forwarded origin or a non-loopback client.
        host = env.get("HTTP_HOST", "")
        if (
            env.get("REMOTE_ADDR") not in LOCAL
            or not re.fullmatch(r"(?:127\.0\.0\.1|localhost)(?::[0-9]{1,5})?", host)
            or env.get("HTTP_ORIGIN", "http://" + host) != "http://" + host
            or (
                env.get("HTTP_SEC_FETCH_SITE") == "cross-site"
                and (
                    env.get("REQUEST_METHOD") != "GET"
                    or env.get("PATH_INFO", "").startswith(("/api/", "/studio/", "/sea/api/"))
                )
            )
        ):
            return refuse(env, start)
        if env.get("PATH_INFO") == "/sea":
            from werkzeug.utils import redirect

            return redirect("/sea/")(env, start)
        return self.dispatch(env, start)

    def install(self) -> None:
        admin = self.admin
        net = self.sharing
        sea_info = self.sea.view_functions["info"]

        def host() -> bool:
            return not request.environ.get("studio.guest", False)

        def metadata() -> Any:
            info = net.info()
            shared = info["mode"] != "local"
            urls = info["urls"]
            addresses = (
                [url.split("://", 1)[-1].split(":", 1)[0] for url in urls]
                if host() and info["mode"] == "lan"
                else []
            )
            return jsonify(
                local=host(),
                shared=shared,
                addresses=addresses,
                public_url=info["public"],
                share_port=info["port"] if addresses else None,
            )

        def maritime() -> Any:
            info = net.info()
            data = sea_info().get_json()
            mode = info["mode"]
            data.update(
                network=mode if mode in ("local", "lan") else "public",
                can_create=host(),
                urls=info["urls"] if host() or info["public"] else [],
            )
            return jsonify(data)

        self.classic.view_functions["rooms.info"] = metadata
        self.sea.view_functions["info"] = maritime

        @admin.before_request
        def restrict() -> Any:
            if request.method in ("GET", "HEAD") and request.path in (
                "/ui.js",
                "/ui.css",
                "/state",
                "/recover",
                "/mark.svg",
            ):
                return None
            if request.method == "POST" and request.path == "/redeem":
                return None
            if not host():
                return jsonify(error="仅房主本机可用"), 403
            if request.method != "POST" or not secrets.compare_digest(
                request.headers.get("X-Studio-Control", "").encode(), self.nonce.encode()
            ):
                return jsonify(error="请刷新大厅后再试"), 403
            return None

        @admin.after_request
        def secure(response: Any) -> Any:
            response.headers.update(
                {
                    "Cache-Control": "no-store",
                    "X-Content-Type-Options": "nosniff",
                    "Referrer-Policy": "no-referrer",
                    "X-Frame-Options": "DENY",
                    "Content-Security-Policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
                }
            )
            return response

        @admin.errorhandler(413)
        def large(err: Exception) -> Any:
            return jsonify(error="存档大小上限是 512 MB"), 413

        @admin.errorhandler(Exception)
        def failed(err: Exception) -> Any:
            from werkzeug.exceptions import HTTPException

            if isinstance(err, HTTPException):
                return jsonify(error="此操作不可用"), err.code
            if isinstance(err, ValueError) and any("\u4e00" <= c <= "\u9fff" for c in str(err)):
                return jsonify(error=str(err)[:145]), 422
            if isinstance(err, sqlite3.IntegrityError):
                return jsonify(error="本机已有相同记录，本次未修改存档"), 409
            if isinstance(err, sqlite3.OperationalError) and "locked" in str(err):
                return jsonify(error="存档正在使用，请稍后再试"), 409
            logging.warning("Operation %s did not complete (%s)", request.path, type(err).__name__)
            if request.path in ("/preview", "/import"):
                return jsonify(
                    error="存档损坏、缺少历史记录或版本不兼容。本次未导入任何对局。"
                ), 422
            return jsonify(error="操作未完成，请重试"), 400

        def field(key: str) -> str:
            body = request.get_json(silent=True)
            value = body.get(key, "") if isinstance(body, dict) else ""
            if not isinstance(value, str) or len(value) > 160:
                raise ValueError("请求字段不正确")
            return value

        @admin.get("/<any(ui.js,ui.css,mark.svg):asset>")
        def files(asset: str) -> Any:
            return send_from_directory(CONTROL, asset)

        @admin.get("/recover")
        def recovery() -> Any:
            return send_from_directory(CONTROL, "recover.html")

        @admin.get("/state")
        def state() -> Any:
            if not host():
                return jsonify(host=False, version=VERSION)
            return jsonify(host=True, control=self.nonce, version=VERSION, **net.info())

        @admin.post("/share")
        def share() -> Any:
            try:
                return jsonify(net.switch(field("mode")))
            except (OSError, RuntimeError, sqlite3.Error) as e:
                logging.warning("Failed to open sharing (%s)", type(e).__name__)
                reason = str(e)
                if "429" in reason:
                    reason = "Cloudflare 暂时限流，请改用另一条线路或稍后再试"
                elif "OpenSSH" in reason:
                    reason = "未找到 Windows OpenSSH 客户端，请改用 Cloudflare 或局域网"
                else:
                    reason = "联机入口启动失败。请检查网络，或改用另一条线路"
                return jsonify(error=reason), 503

        @admin.post("/list")
        def listed() -> Any:
            return jsonify(entries=self.library.list_games())

        @admin.post("/find")
        def discover() -> Any:
            return jsonify(
                files=[dict(id=k, name=str(p)) for k, p in self.library.discover().items()]
            )

        @admin.post("/preview")
        def preview() -> Any:
            known = field("known") if request.is_json else ""
            return jsonify(self.library.stage(request.stream, known))

        @admin.post("/import")
        def commit() -> Any:
            return jsonify(
                added=self.library.commit(field("id"), request.get_json().get("selected"))
            )

        @admin.post("/discard")
        def discard() -> Any:
            self.library.cancel(field("id"))
            return jsonify(done=True)

        @admin.post("/return")
        def resume() -> Any:
            return jsonify(self.library.host(field("type"), field("code"), field("existing")))

        @admin.post("/invite")
        def ticket() -> Any:
            info = net.info()
            if not info["urls"]:
                raise ValueError("请先开启联机")
            token = self.library.invite(field("type"), field("code"), field("seat"))
            return jsonify(links=[addr + "/studio/recover#" + token for addr in info["urls"]])

        @admin.post("/redeem")
        def receive() -> Any:
            return jsonify(self.library.redeem(field("ticket")))

        @admin.post("/stop")
        def finish() -> Any:
            threading.Timer(0.35, self.stop.set).start()
            return jsonify(done=True)

    def shutdown(self) -> None:
        self.stop.set()
        self.sharing.shutdown()
        self.library.cleanup(all_files=True)
        self.sea.extensions["tables"].shutdown()
        for key in ("search_hub", "room_reviews", "deep_reviews"):
            self.classic.extensions[key].close()
        with self.classic.app_context():
            db.session.remove()
            db.engine.dispose()


def main() -> None:
    cli = argparse.ArgumentParser()
    cli.add_argument("--port", type=int, default=5030)
    cli.add_argument("--data", type=Path, required=True)
    cli.add_argument("--exe-dir", type=Path, required=True)
    cli.add_argument("--pipe", action="store_true")
    a = cli.parse_args()
    if not 0 <= a.port <= 65535:
        cli.error("invalid port")
    studio = Studio(a.data.resolve(), a.exe_dir.resolve(), a.port + 1 if 0 < a.port < 65535 else 0)
    try:
        server = serve(studio, "127.0.0.1", a.port, 16, MAX_BYTES)
    except OSError:
        server = serve(studio, "127.0.0.1", 0, 16, MAX_BYTES)

    def owner() -> None:
        try:
            for line in sys.stdin:
                if line.strip() == "stop":
                    break
        finally:
            studio.stop.set()

    if a.pipe:
        threading.Thread(target=owner, daemon=True).start()
    worker = threading.Thread(target=server.run, daemon=True)
    worker.start()
    print("STUDIO-READY " + str(server.effective_port), flush=True)
    try:
        while not studio.stop.wait(15):
            studio.library.cleanup()
            if not worker.is_alive():
                break
    except KeyboardInterrupt:
        pass
    finally:
        stop_server(server, worker)
        studio.shutdown()


if __name__ == "__main__":
    main()
