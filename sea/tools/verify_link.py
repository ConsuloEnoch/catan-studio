"""Check real sockets on this computer, including an origin-preserving proxy."""

from __future__ import annotations

import argparse
import contextlib
import http.client
import json
import secrets
import sys
import tempfile
import threading
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

from waitress import create_server

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from voyage.atlas import SCENES, SIZES  # noqa: E402
from voyage.web import create_app, local_addresses  # noqa: E402


@contextlib.contextmanager
def reverse(origin: int) -> Iterator[int]:
    class Forward(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:
            pass

        def do_GET(self) -> None:
            source = http.client.HTTPConnection("127.0.0.1", origin, timeout=15)
            request_body = self.rfile.read(int(self.headers.get("Content-Length", "0")))
            forward = {
                name: self.headers[name]
                for name in ("Origin", "Authorization", "Content-Type")
                if name in self.headers
            }
            forward["Host"] = "play.example.test"
            try:
                source.request(self.command, self.path, request_body, headers=forward)
                res = source.getresponse()
                reply = res.read()
                self.send_response(res.status)
                self.send_header("Content-Type", res.headers["Content-Type"])
                self.send_header("Content-Length", str(len(reply)))
                self.end_headers()
                self.wfile.write(reply)
            finally:
                source.close()

        do_POST = do_GET

    with ThreadingHTTPServer(("127.0.0.1", 0), Forward) as proxy:
        thread = threading.Thread(target=proxy.serve_forever, daemon=True)
        thread.start()
        try:
            yield proxy.server_port
        finally:
            proxy.shutdown()
            thread.join(timeout=2)


def run(path: Path, addr: str | None, scene: str, scale: str) -> None:
    public = not addr
    key = secrets.token_urlsafe(32)
    listening = "0.0.0.0" if addr else "127.0.0.1"
    target: list[Any] = []

    def service(env: Any, start: Any) -> Any:
        return target[0](env, start)

    server = create_server(service, host=listening, port=0, threads=6)
    port = int(server.effective_port)
    app = create_app(
        path,
        network="public" if public else "lan",
        public_url="https://play.example.test" if public else "",
        port=port,
        owner_key=key,
    )
    target.append(app)
    th = threading.Thread(target=server.run, daemon=True)
    th.start()
    try:
        with reverse(port) if public else contextlib.nullcontext(port) as guest_port:

            def call(route: str, seat: int = 0, data: dict | None = None, status: int = 200) -> Any:
                host = seat == 0
                address = "127.0.0.1" if host else (addr or "127.0.0.1")
                at = port if host else guest_port
                conn = http.client.HTTPConnection(address, at, timeout=15)
                headers = {
                    "Origin": f"http://{address}:{at}"
                    if host or addr
                    else "https://play.example.test",
                    "Content-Type": "application/json",
                }
                if host:
                    headers["X-Table-Owner"] = key
                if seat < len(tokens):
                    headers["Authorization"] = "Bearer " + tokens[seat]
                try:
                    conn.request(
                        "POST" if data is not None else "GET",
                        route,
                        json.dumps(data).encode() if data is not None else None,
                        headers,
                    )
                    r = conn.getresponse()
                    result = r.read()
                    assert r.status == status, (r.status, status)
                    return json.loads(result) if route.startswith("/api") else result
                finally:
                    conn.close()

            tokens: list[str] = []
            assert call("/api/info")["can_create"]
            assert not call("/api/info", 1)["can_create"]
            call("/api/rooms", 1, dict(name="Fail"), 403)
            opts = dict(scene=scene, size=scale, chart_key=154966 if scene == "SC_NEW" else None)
            host = call("/api/rooms", 0, dict(name="Port", mode="friends", show=True, **opts))
            tokens.append(host["token"])
            url = "/api/rooms/" + host["code"]
            assert b"/assets/app.js" in call("/join/" + host["code"], 1)
            for i in (1, 2, 3):
                claim = secrets.token_urlsafe(32)
                joined = call(url + "/join", i, dict(name=f"Guest{i}", claim=claim))
                assert joined["token"] == claim and joined["me"] == i
                assert all(joined[k] == v for k, v in opts.items())
                tokens.append(joined["token"])
                repeat = call(url + "/join", i, dict(name=f"Guest{i}", claim=claim))
                assert repeat["me"] == i and repeat["revision"] == i
            call(url + "/command", 2, dict(command="start", revision=3), 403)
            doc = call(url + "/command", 0, dict(command="start", revision=3))
            assert all(doc["board"][k] == v for k, v in opts.items())
            assert "hidden" not in json.dumps(doc)
            for _ in range(20):
                if doc["state"]["turn"]:
                    break
                i = doc["state"]["actor"]
                mine = call(url, i)
                actions = mine["state"]["legal"]
                if "gold" in actions:
                    remaining = actions["gold"]
                    cards = []
                    for stock in mine["state"]["bank"]:
                        cards.append(min(remaining, stock))
                        remaining -= cards[-1]
                    assert remaining == 0
                    action = {"kind": "gold", "cards": cards}
                else:
                    kind = next(k for k in ("town", "ship", "road") if k in actions)
                    action = {"kind": kind, "at": actions[kind][0]}
                doc = call(
                    url + "/command",
                    i,
                    dict(
                        command="act",
                        revision=mine["revision"],
                        action=action,
                    ),
                )
            states = [call(url, j)["state"] for j in range(4)]
            for j, s in enumerate(states):
                assert s["phase"] == "roll" and 16 <= s["seq"] <= 20
                assert s["seq"] == states[0]["seq"] and len([h for h in s["houses"] if h]) == 8
                assert s["odds"] == states[0]["odds"] and abs(sum(s["odds"]) - 1) < 1e-8
                assert all(("hand" in p) == (j == who) for who, p in enumerate(s["players"]))
            print(
                "PASS",
                "reverse proxy" if public else "LAN address",
                scene,
                scale,
                "4 seats / reconnect / actions / model",
                flush=True,
            )
    finally:
        server.close()
        th.join(timeout=2)
        app.extensions["tables"].shutdown()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--include-lan", action="store_true")
    parser.add_argument("--all-charts", action="store_true")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as d:
        combinations = (
            [(s, k) for s in SCENES for k in SIZES] if args.all_charts else [("SC_4ISL", "medium")]
        )
        for scene, scale in combinations:
            run(Path(d) / "public.db", None, scene, scale)
            if args.include_lan:
                run(Path(d) / "local.db", local_addresses()[0], scene, scale)
