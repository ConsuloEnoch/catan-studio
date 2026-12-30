"""Opt-in end-to-end public transport test. Always uses an empty temporary database."""

from __future__ import annotations

import argparse
import json
import secrets
import sys
import tempfile
import threading
import time
from pathlib import Path
from typing import Any
from urllib.error import HTTPError
from urllib.request import ProxyHandler, Request, build_opener, urlopen

from waitress import create_server

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from voyage.tunnel import quick_tunnel, relay, tunnel_binary  # noqa: E402
from voyage.web import create_app  # noqa: E402


def request(
    url: str,
    route: str,
    headers: dict[str, str] | None = None,
    payload: dict[str, Any] | None = None,
    expected: int = 200,
) -> Any:
    data = None if payload is None else json.dumps(payload).encode()
    req = Request(
        url + route,
        data,
        {
            "Content-Type": "application/json",
            "Origin": url,
            "User-Agent": "Studio-Sea-Integration/1",
            **(headers or {}),
        },
    )
    # Keep local host capabilities on the loopback connection even when
    # the computer has a system HTTP proxy for external sites.
    loopback = url.startswith("http://127.0.0.1:")
    assert "X-Table-Owner" not in (headers or {}) or loopback
    client = build_opener(ProxyHandler({})).open if loopback else urlopen
    retryable = data is None or bool(payload and payload.get("claim")) or expected == 403
    for attempt in range(4):
        try:
            with client(req, timeout=13) as res:
                raw = res.read()
                code = res.status
        except HTTPError as e:
            raw = e.read()
            code = e.code
        except OSError as exc:
            pre_send = "handshake operation timed out" in str(exc)
            if attempt == 3 or (not retryable and not pre_send):
                raise
            time.sleep(1)
            continue
        if not retryable or code not in (502, 503, 504):
            break
        time.sleep(1)
    if code != expected:
        raise RuntimeError(
            f"HTTP {code} on {'local' if loopback else 'remote'} {req.get_method()} "
            f"{route.split('/')[2] if route.startswith('/api/') else 'web'}"
        )
    if route.startswith("/api"):
        try:
            return json.loads(raw)
        except ValueError:
            from html.parser import HTMLParser

            class Title(HTMLParser):
                active = False
                label = ""

                def handle_starttag(self, tag: str, attrs: Any) -> None:
                    self.active = tag == "title"

                def handle_endtag(self, tag: str) -> None:
                    self.active = False

                def handle_data(self, data: str) -> None:
                    if self.active:
                        self.label += data[:100]

            page = Title()
            page.feed(raw.decode("utf-8", errors="replace"))
            raise RuntimeError("Gateway HTML: " + page.label[:100]) from None
    return raw


def exercise(local: str, remote: str, key: str) -> None:
    for attempt in range(7):
        try:
            info = request(remote, "/api/info")
            break
        except Exception as exc:
            print(
                "Waiting for remote service",
                attempt + 1,
                type(exc).__name__,
                str(exc)[:120] if type(exc) is RuntimeError else "",
                flush=True,
            )
            if attempt == 6:
                raise
            time.sleep(2)
    assert info["network"] == "public" and not info["can_create"] and info["model"]
    assert b"/assets/app.js" in request(remote, "/")
    request(remote, "/api/rooms", payload={"name": "Denied"}, expected=403)
    request(remote, "/model/sea.txt", expected=404)
    print("Remote client and access restrictions verified", flush=True)
    first = request(
        local,
        "/api/rooms",
        {"X-Table-Owner": key},
        {"name": "Port", "mode": "friends", "scene": "SC_4ISL", "show": True},
    )
    path = "/api/rooms/" + first["code"]
    assert key not in json.dumps(first)
    assert b"mark.svg" in request(remote, "/join/" + first["code"])
    seats = [{"Authorization": "Bearer " + first["token"]}]
    for nickname in ("Reef", "Bay"):
        obj = request(
            remote, path + "/join", payload={"name": nickname, "claim": secrets.token_urlsafe(32)}
        )
        assert obj["me"] == len(seats)
        seats.append({"Authorization": "Bearer " + obj["token"]})
    del first
    before = request(local, path, seats[0])
    assert before["revision"] == 2
    request(remote, path + "/command", seats[1], {"revision": 2, "command": "start"}, 403)
    state = request(local, path + "/command", seats[0], {"command": "start", "revision": 2})
    assert state["seats"][3]["kind"] == "bot"
    print("Two remote seats and one AI joined the host", flush=True)
    posted = 0
    for _ in range(12):
        state = request(local, path, seats[0])
        s = state["state"]
        who = s["actor"]
        if who == 3:
            time.sleep(0.8)
            continue
        base = local if who == 0 else remote
        doc = request(base, path, seats[who])
        for j, seat in enumerate(doc["state"]["players"]):
            assert ("hand" in seat) == (j == who)
            assert ("cards" in seat) == (j == who)
        actions = doc["state"]["legal"]
        kind = next(k for k in ("town", "ship", "road") if k in actions)
        response = request(
            base,
            path + "/command",
            seats[who],
            {
                "revision": doc["revision"],
                "command": "act",
                "action": {"kind": kind, "at": actions[kind][0]},
            },
        )
        assert response["state"]["seq"] == s["seq"] + 1
        posted += int(who != 0)
        if posted >= 2:
            break
    assert posted >= 2
    check = request(remote, path, seats[2])
    assert check["state"]["seq"] >= 2 and check["state"]["houses"].count(0) < len(
        check["board"]["nodes"]
    )
    assert "credential" not in json.dumps(check)
    print("Verified authenticated actions, private hands and synchronized state", flush=True)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--temporary-public-test", action="store_true", required=True)
    parser.add_argument("--alternate", action="store_true")
    args = parser.parse_args()
    secret = secrets.token_urlsafe(32)
    root = ROOT / "data" / "qa"
    root.mkdir(exist_ok=True, parents=True)
    with tempfile.TemporaryDirectory(dir=root) as folder:
        target: list[Any] = []

        def proxy(env: Any, start: Any) -> Any:
            if not target:
                start("503 Service Unavailable", [("Content-Type", "text/plain")])
                return [b"Preparing"]
            return target[0](env, start)

        server = create_server(
            proxy, host="127.0.0.1", port=0, threads=8, max_request_body_size=8192
        )
        thread = threading.Thread(target=server.run, daemon=True)
        thread.start()
        local = f"http://127.0.0.1:{server.effective_port}"
        try:
            tunnel = (
                relay(local)
                if args.alternate
                else quick_tunnel(tunnel_binary(ROOT / "runtime"), local)
            )
            with tunnel as remote:
                app = create_app(
                    Path(folder) / "test.sqlite",
                    network="public",
                    owner_key=secret,
                    public_url=remote,
                )
                target.append(app)
                print("Temporary tunnel assigned", flush=True)
                try:
                    exercise(local, remote, secret)
                finally:
                    target.clear()
                    app.extensions["tables"].shutdown()
        finally:
            server.close()
            thread.join(timeout=2)
            print("Test server stopped", flush=True)
    print("PASS temporary remote test", flush=True)


if __name__ == "__main__":
    main()
