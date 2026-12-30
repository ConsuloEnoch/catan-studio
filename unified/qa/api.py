from __future__ import annotations

import http.client
import json
import sys


def access(
    route: str, data=None, port=15470, headers=None, expect=200, host="127.0.0.1", http_method=None
):
    conn = http.client.HTTPConnection(host, port, timeout=40)
    head = {
        "Content-Type": "application/json",
        "Origin": f"http://{host}:{port}",
        **(headers or {}),
    }
    body = (
        (data if isinstance(data, bytes) else json.dumps(data).encode())
        if data is not None
        else None
    )
    conn.request(http_method or ("POST" if data is not None else "GET"), route, body, head)
    r = conn.getresponse()
    raw = r.read()
    conn.close()
    assert r.status == expect, (route, r.status, raw[:180])
    return json.loads(raw) if "application/json" in r.headers.get("Content-Type", "") else raw


class Agent:
    def __init__(self, port=15470):
        self.port = int(port)
        self.header = {"X-Studio-Control": self.get("/studio/state")["control"]}

    def get(self, path, **kw):
        return access(path, port=self.port, **kw)

    def post(self, path, data, **kw):
        return access(path, data, port=self.port, **kw)

    def control(self, path, data=None, **kw):
        return self.post(
            "/studio/" + path, data if data is not None else {}, headers=self.header, **kw
        )

    def inspect(self, path, **kw):
        return self.post(
            "/studio/preview",
            path.read_bytes(),
            headers={**self.header, "Content-Type": "application/octet-stream"},
            **kw,
        )

    def load(self, path):
        info = self.inspect(path)
        selected = [r["key"] for r in info["entries"] if not r["duplicate"] and r["compatible"]]
        if not selected:
            self.control("discard", {"id": info["id"]})
            return []
        return self.control("import", {"id": info["id"], "selected": selected})["added"]


if __name__ == "__main__":
    a = Agent(sys.argv[1] if len(sys.argv) > 1 else 15470)
    print("app", a.get("/studio/state")["version"])
    print("classic", a.get("/api/coach"))
    print("rooms", a.get("/api/rooms/info"))
    print("odds", len(a.get("/sea/api/info")["forecasts"]))
    print("classic db", len(a.get("/api/games")))
    print("library", len(a.control("list")["entries"]))
