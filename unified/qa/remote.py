"""Exercise the guest gateway on loopback with a local stand-in for a relay."""

from __future__ import annotations

import contextlib
import http.client
import json
import sys
import tempfile
from pathlib import Path
from urllib.parse import urlsplit

base = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(base / "build/app"))
from host import sharing
from host.main import Studio


@contextlib.contextmanager
def offline(local):
    assert urlsplit(local).hostname == "127.0.0.1"
    yield "https://studio.example.test"


def exercise(s):
    info = s.sharing.switch("relay")
    assert info["public"] == "https://studio.example.test"

    def call(route, data=None, host=False, expected=200, token="", origin=None):
        port = info["port"]
        headers = {"Content-Type": "application/json"}
        if token:
            headers["Authorization"] = "Bearer " + token
        if host:
            from werkzeug.test import Client

            resp = Client(s).open(
                route,
                method="POST" if data is not None else "GET",
                headers=headers,
                json=data,
                base_url="http://127.0.0.1:15694",
                environ_overrides={"REMOTE_ADDR": "127.0.0.1"},
            )
            code = resp.status_code
            body = resp.data
        else:
            headers["Origin"] = origin or info["public"]
            conn = http.client.HTTPConnection("127.0.0.1", port, timeout=8)
            conn.request(
                "POST" if data is not None else "GET",
                route,
                json.dumps(data).encode() if data is not None else None,
                headers,
            )
            res = conn.getresponse()
            code = res.status
            body = res.read()
            conn.close()
        assert code == expected, (route, code, body[:90])
        return (
            json.loads(body)
            if code == 200 and ("/api/" in route or route == "/studio/state")
            else body
        )

    assert call("/api/rooms/info")["local"] is False
    assert call("/api/rooms/info", host=True)["local"] is True
    assert call("/api/rooms/info", host=True)["public_url"] == info["public"]
    assert not call("/sea/api/info")["can_create"]
    assert call("/sea/api/info", host=True)["can_create"]
    assert call("/studio/state")["host"] is False
    for route in (
        "/api/games",
        "/api/players",
        "/api/coach",
        "/studio/find",
        "/studio/return",
        "/studio/preview",
        "/studio/list",
        "/studio/import",
        "/studio/stop",
        "/studio/share",
    ):
        call(route, expected=403)
    call("/api/rooms/info", origin="https://other.example.test", expected=403)
    for prefix in ("", "/sea"):
        root = prefix + "/api/rooms"
        call(root, {"name": "nobody"}, expected=403)
        first = call(
            root,
            dict(name="Home", scene="SC_FOG", size="small", mode="friends", show=True),
            host=True,
        )
        url = root + "/" + first["code"]
        check = call(("/sea/join/" if prefix else "/rooms/") + first["code"])
        assert b"/studio/ui.js" in check
        guest = call(url + "/join", dict(name="Other"))
        if prefix:
            call(
                url + "/command",
                dict(command="start", revision=guest["revision"]),
                token=first["token"],
                host=True,
            )
        else:
            call(url + "/start", dict(revision=guest["revision"]), token=first["token"], host=True)
        two = call(url, token=guest["token"])
        assert two["state"] and "secret" not in str(two) and "hidden" not in str(two)
        print("PASS local HTTPS proxy simulation", prefix or "/classic")
    s.sharing.switch("local")


sharing.relay = offline
(base / "build/qa").mkdir(parents=True, exist_ok=True)
with tempfile.TemporaryDirectory(dir=base / "build/qa") as folder:
    studio = Studio(Path(folder), Path(folder), 0)
    try:
        exercise(studio)
    finally:
        studio.shutdown()
