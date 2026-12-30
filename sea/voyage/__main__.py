"""Run the independent sea table. Public sharing always requires explicit opt-in."""

from __future__ import annotations

import argparse
import os
import secrets
import threading
import webbrowser
from contextlib import nullcontext
from pathlib import Path
from typing import Any

from waitress import create_server

from .tunnel import public_origin, quick_tunnel, relay, tunnel_binary
from .web import create_app, local_addresses

ROOT = Path(__file__).resolve().parents[1]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    flags = parser.add_mutually_exclusive_group()
    flags.add_argument("--lan", action="store_true")
    flags.add_argument("--quick-tunnel", action="store_true")
    flags.add_argument("--relay", action="store_true", help="temporary invite via localhost.run")
    flags.add_argument("--public-url")
    parser.add_argument("--port", type=int)
    parser.add_argument("--database", type=Path)
    parser.add_argument("--no-browser", action="store_true")
    args = parser.parse_args()
    public = args.quick_tunnel or args.relay or args.public_url is not None
    network = "public" if public else "lan" if args.lan else "local"
    port = args.port if args.port is not None else (5029 if public else 5019)
    if not 1 <= port <= 65535:
        parser.error("port must be 1..65535")
    db = args.database or ROOT / "saves" / ("remote.sqlite3" if public else "voyage.sqlite3")
    db = db.resolve()
    key = secrets.token_urlsafe(32) if public else ""
    origin = f"http://127.0.0.1:{port}"
    if public:
        print("远程邀请模式。请勿转发房主专用地址。", flush=True)
    # Reserve the socket first. A busy port must never cause us to forward an
    # unrelated service, and our listener shuts down even if provisioning fails.
    app = None

    def listener(environ: Any, start_response: Any) -> Any:
        if app is None:
            start_response("503 Service Unavailable", [("Content-Type", "text/plain")])
            return [b"Starting"]
        return app(environ, start_response)

    server = create_server(
        listener,
        host="0.0.0.0" if args.lan else "127.0.0.1",
        port=port,
        threads=12,
        connection_limit=150,
        max_request_body_size=8192,
        channel_timeout=45,
    )
    try:
        if args.quick_tunnel:
            tunnel = quick_tunnel(tunnel_binary(ROOT / "runtime"), origin)
        elif args.relay:
            tunnel = relay(origin)
        else:
            tunnel = nullcontext(public_origin(args.public_url) if public else "")
        with tunnel as remote:
            app = create_app(db, port=port, network=network, public_url=remote, owner_key=key)
            host = origin + ("/#owner=" + key if public else "/")
            print(f"航海版 · 房主入口  {host}", flush=True)
            if args.lan:
                for ip in local_addresses():
                    print(f"同一网络入口  http://{ip}:{port}", flush=True)
            if remote:
                print(f"远程入口  {remote}", flush=True)
            print(f"战局存档  {db}\n开局后在房间中复制邀请。使用 Ctrl+C 结束服务。", flush=True)
            if not args.no_browser:
                threading.Timer(0.6, webbrowser.open, args=(host,)).start()
            server.run()
    except KeyboardInterrupt:
        pass
    finally:
        if app is not None:
            app.extensions["tables"].shutdown()
        server.close()


if __name__ == "__main__":
    os.environ.setdefault("OMP_NUM_THREADS", "1")
    os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")
    try:
        main()
    except (OSError, RuntimeError) as exc:
        raise SystemExit(f"启动失败 · {exc}") from exc
