"""Finish a full 27-chart tournament through Waitress and the regular HTTP interface.

The service is ephemeral. Its simulated HTTPS address is a loopback proxy to
a temporary database. No tunnel, persistent saves, or external requests.
"""

from __future__ import annotations

import argparse
import contextlib
import http.client
import json
import secrets
import sys
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

from waitress import create_server

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from tools.verify_link import reverse  # noqa: E402
from voyage.atlas import SCENES, SIZES  # noqa:E402
from voyage.web import create_app  # noqa:E402


def play(endpoint: tuple[int, int, str], scene: str, scale: str, players: int) -> dict[str, Any]:
    origin, proxy, owner = endpoint
    tokens: list[str] = []

    def call(path: str, seat: int = 0, payload: dict | None = None) -> dict:
        addr = origin if seat == 0 else proxy
        hdr = {
            "Content-Type": "application/json",
            "Origin": f"http://127.0.0.1:{origin}" if seat == 0 else "https://play.example.test",
        }
        if seat == 0:
            hdr["X-Table-Owner"] = owner
        if seat < len(tokens):
            hdr["Authorization"] = "Bearer " + tokens[seat]
        with contextlib.closing(http.client.HTTPConnection("127.0.0.1", addr, timeout=15)) as c:
            c.request(
                "POST" if payload is not None else "GET",
                path,
                json.dumps(payload).encode() if payload is not None else None,
                hdr,
            )
            res = c.getresponse()
            body = json.loads(res.read())
            assert res.status == 200, (scene, scale, res.status, body.get("error"))
            return body

    begin = call(
        "/api/rooms",
        payload=dict(name="First", scene=scene, size=scale, mode="friends", show=True, fast=True),
    )
    tokens.append(begin["token"])
    room = "/api/rooms/" + begin["code"]
    joined = begin
    for i in range(1, players):
        joined = call(room + "/join", i, dict(name=f"Crew{i}", claim=secrets.token_urlsafe(32)))
        assert joined["me"] == i
        tokens.append(joined["token"])
    if players == 2:
        joined = call(
            room + "/command",
            0,
            dict(command="bot", revision=joined["revision"], seat=2, level="captain"),
        )
    start = call(room + "/command", 0, dict(command="start", revision=joined["revision"]))
    assert [s["kind"] for s in start["seats"]] == ["human"] * players + ["bot"] * (4 - players)
    match = start["match"]
    assert "hidden" not in json.dumps(start)
    cmd = room + "/command?known=" + match
    current = start
    for i in range(players):
        current = call(
            cmd, i, dict(command="auto", enabled=True, revision=current["revision"], match=match)
        )
    start_time = time.monotonic()
    poll = 0
    last = -1
    received = 0
    while current["state"]["winner"] is None:
        assert time.monotonic() - start_time < 240, (scene, scale, "timeout", last)
        assert not current["error"] and current["match"] == match
        assert current["state"]["seq"] >= last
        if current["state"]["odds"] is not None:
            assert abs(sum(current["state"]["odds"]) - 1) < 1e-8
            received += 1
        last = current["state"]["seq"]
        time.sleep(0.35)
        poll += 1
        current = call(room + "?known=" + match, poll % players)
        assert "board" not in current and "hidden" not in json.dumps(current)
        assert [k for k, s in enumerate(current["state"]["players"]) if "hand" in s] == [
            poll % players
        ]
    winner = current["state"]["winner"]
    replay = room + "/matches/" + match
    reviews = [call(replay, i) for i in range(players)]
    timeline = reviews[0]["timeline"]
    assert all(r["timeline"] == timeline and r["me"] == i for i, r in enumerate(reviews))
    assert len(timeline) == current["state"]["seq"] + 1
    assert timeline[-1]["odds"][winner] == 1
    assert not timeline[-1]["event"].get("final_round")
    assert all("private" not in json.dumps(t) for t in timeline)
    valid = [j for j, x in enumerate(timeline[:-1]) if x["odds"] is not None]
    if scene + "/" + scale in call("/api/info")["forecasts"]:
        assert len(valid) >= 10
        n = valid[len(valid) // 2]
        for i in range(players):
            frame = call(replay + "?seq=" + str(n), i)["state"]
            assert frame["odds"] == timeline[n]["odds"] and frame["legal"] == {}
            assert [k for k, s in enumerate(frame["players"]) if "hand" in s] == [i]
    if scene == "SC_FOG":
        found = next(
            (j for j, x in enumerate(timeline) if (x.get("event") or {}).get("explored")), None
        )
        before = call(replay + "?seq=0", 1)
        assert not before["state"]["quest"]["revealed"]
        if found is not None:
            after = call(replay + "?seq=" + str(found), 1)
            assert after["state"]["quest"]["revealed"]
            assert all(
                tile["kind"] == "fog" for tile in reviews[0]["board"]["tiles"] if tile.get("fog")
            )
    lobby = call(cmd, 0, dict(command="rematch", revision=current["revision"]))
    assert lobby["state"] is None and lobby["size"] == scale and lobby["scene"] == scene
    assert lobby["chart_key"] == begin["chart_key"]
    row = dict(
        scene=scene,
        size=scale,
        clients=players,
        bots=4 - players,
        turns=current["state"]["turn"],
        actions=len(timeline) - 1,
        winner=winner,
        predicted_frames=len(valid),
        public_polls=received,
        seconds=round(time.monotonic() - start_time, 2),
    )
    print(json.dumps(row), flush=True)
    return row


def run() -> list[dict]:
    with tempfile.TemporaryDirectory() as home:
        key = secrets.token_urlsafe(32)
        app = create_app(
            Path(home) / "tournament.sqlite",
            network="public",
            public_url="https://play.example.test",
            owner_key=key,
        )
        server = create_server(app, host="127.0.0.1", port=0, threads=12)
        port = int(server.effective_port)
        worker = threading.Thread(target=server.run, daemon=True)
        worker.start()
        try:
            with reverse(port) as proxy, ThreadPoolExecutor(max_workers=4) as pool:
                jobs = [
                    pool.submit(play, (port, proxy, key), scene, scale, 2 + (i + j) % 3)
                    for i, scene in enumerate(SCENES)
                    for j, scale in enumerate(SIZES)
                ]
                return [job.result() for job in jobs]
        finally:
            server.close()
            worker.join(timeout=3)
            app.extensions["tables"].shutdown()


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--out", type=Path)
    args = cli.parse_args()
    result = run()
    assert len(result) == 27
    if args.out:
        args.out.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    print("PASS", len(result), "full matches", "actions", sum(r["actions"] for r in result))
