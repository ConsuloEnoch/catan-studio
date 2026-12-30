"""Independent guest listener. Only room pages and room APIs cross this boundary."""

from __future__ import annotations

import logging
import re
import socket
import threading
from contextlib import ExitStack
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from voyage.tunnel import quick_tunnel, relay, tunnel_binary
from voyage.web import local_addresses
from waitress import create_server, wasyncore
from werkzeug.wrappers import Response


def refuse(environ: dict, start: Any, code: int = 403) -> Any:
    return Response(
        '{"error":"此操作仅限房主本机"}',
        status=code,
        mimetype="application/json",
        headers={"Cache-Control": "no-store"},
    )(environ, start)


def serve(app: Any, bind: str, port: int, threads: int, limit: int = 8192) -> Any:
    # Reserve a specific socket before creating the worker pool. If the port is
    # busy a failed bind must not leave a pool or take over a different service.
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        sock.bind((bind, port))
        return create_server(
            app,
            sockets=[sock],
            threads=threads,
            connection_limit=200,
            max_request_body_size=limit,
            channel_timeout=100,
            asyncore_loop_timeout=0.25,
            clear_untrusted_proxy_headers=True,
        )
    except BaseException:
        sock.close()
        raise


def stop_server(server: Any, worker: threading.Thread | None) -> None:
    # A single-socket Waitress server's close() only closes its acceptor.
    # Drain the dispatch queue and release connected channels as well.
    if worker and worker.is_alive():
        server.trigger.pull_trigger(lambda: wasyncore.close_all(server._map, ignore_all=True))
        worker.join(timeout=1)
    if server._map:
        wasyncore.close_all(server._map, ignore_all=True)
    server.task_dispatcher.shutdown(timeout=5)


class Sharing:
    def __init__(self, game: Any, data: Path, port: int) -> None:
        self.game = game
        self.data = data
        self.preferred = port
        self.lock = threading.Lock()
        self.active: Guest | None = None
        self.closed = False

    def info(self) -> dict:
        active = self.active
        if not active or not active.ready:
            return dict(mode="local", urls=[], port=None, public=None)
        return dict(mode=active.mode, urls=active.urls, port=active.port, public=active.public)

    def switch(self, mode: str) -> dict:
        if mode not in ("local", "lan", "relay", "cloudflare"):
            raise ValueError("不支持的联机方式")
        if not self.lock.acquire(blocking=False):
            raise ValueError("正在切换联机方式，请稍候")
        try:
            if self.closed:
                raise ValueError("程序正在关闭")
            if mode == self.info()["mode"]:
                return self.info()
            new = None
            if mode != "local":
                new = Guest(self, mode)
                try:
                    new.start()
                except Exception:
                    new.close()
                    raise
            previous, self.active = self.active, new
            if previous:
                previous.close()
            return self.info()
        finally:
            self.lock.release()

    def shutdown(self) -> None:
        with self.lock:
            self.closed = True
            old, self.active = self.active, None
            if old:
                old.close()


class Guest:
    def __init__(self, owner: Sharing, mode: str) -> None:
        self.owner = owner
        self.mode = mode
        self.port = 0
        self.urls: list[str] = []
        self.public: str | None = None
        self.stack = ExitStack()
        self.ready = False
        self.server: Any = None
        self.thread: threading.Thread | None = None

    def start(self) -> None:
        lan = self.mode == "lan"
        ip = "0.0.0.0" if lan else "127.0.0.1"
        if lan:
            addresses = local_addresses()
            if not addresses:
                raise ValueError("没有可用的局域网地址，请先连接 Wi-Fi 或有线网络")
        try:
            self.server = serve(self, ip, self.owner.preferred if lan else 0, 20)
        except OSError:
            self.server = serve(self, ip, 0, 20)
        self.port = int(self.server.effective_port)
        self.thread = threading.Thread(target=self.server.run, name="friends", daemon=True)
        self.thread.start()
        if lan:
            self.urls = [f"http://{address}:{self.port}" for address in addresses]
        else:
            addr = f"http://127.0.0.1:{self.port}"
            if self.mode == "relay":
                tunnel = relay(addr)
            else:
                tunnel = quick_tunnel(tunnel_binary(self.owner.data / "tools"), addr)
            self.public = self.stack.enter_context(tunnel)
            self.urls = [self.public]
        self.ready = True

    def close(self) -> None:
        self.ready = False
        try:
            self.stack.close()
        except Exception:
            logging.exception("Tunnel shutdown")
        if self.server:
            stop_server(self.server, self.thread)

    def __call__(self, env: dict, start: Any) -> Any:
        if self.owner.active is not self or not self.ready:
            return refuse(env, start, 503)
        path = env.get("PATH_INFO", "")
        method = env["REQUEST_METHOD"]
        if self.public:
            env["HTTP_HOST"] = urlsplit(self.public).netloc
            env["wsgi.url_scheme"] = "https"
        base = env["wsgi.url_scheme"] + "://" + env.get("HTTP_HOST", "")
        if base not in self.urls or env.get("HTTP_ORIGIN", base) != base:
            return refuse(env, start)
        if any(k in path for k in ("\\", "..", "//", "\0")):
            return refuse(env, start, 404)
        if method == "GET" and path == "/":
            return Response("", status=302, headers={"Location": "/rooms"})(env, start)
        static = path in {
            "/favicon.ico",
            "/manifest.json",
            "/logo192.png",
            "/logo512.png",
            "/studio/ui.js",
            "/studio/ui.css",
            "/studio/recover",
            "/studio/state",
            "/studio/mark.svg",
        } or path.startswith(("/assets/", "/sea/assets/"))
        page = bool(
            re.fullmatch(r"/rooms(?:/[A-Z0-9]{8})?|/sea/?|/sea/(?:room|join)/[A-Za-z0-9]{8}", path)
        )
        info = path in ("/api/rooms/info", "/sea/api/info") or bool(
            re.fullmatch(r"/sea/api/charts/SC_[A-Z0-9]+", path)
        )
        room = re.fullmatch(r"(/sea)?/api/rooms/([A-Z0-9]{8})(?:/[\w-]+)*", path)
        if (method in ("GET", "HEAD") and (static or page or info)) or (
            method == "POST" and path == "/studio/redeem"
        ):
            pass
        elif room and method in ("GET", "POST", "DELETE") and not path.endswith(("/fork", "/hint")):
            if room[1] and not self.owner.game.maritime_room(room[2]):
                return refuse(env, start, 404)
        else:
            return refuse(env, start)
        env["studio.guest"] = True
        return self.owner.game.dispatch(env, start)
