"""Smoke test the distributed EXE alone. No external browser or relay is opened."""

from __future__ import annotations

import os
import shutil
import socket
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from api import Agent
from checks import local_tests

root = Path(__file__).resolve().parent.parent
qa = root / "build/qa"
tmp = qa / sys.argv[1]
single = tmp / "只有一个 文件"
profile = tmp / "独立存档"
single.mkdir(parents=True, exist_ok=False)
exe = single / "卡坦岛工作台.exe"
folder = root / "build/candidate" if "--candidate" in sys.argv else root / "release"
shutil.copyfile(folder / "CatanStudio.exe", exe)
assert list(single.iterdir()) == [exe]
env = os.environ.copy()
for var in ("PYTHONPATH", "VIRTUAL_ENV", "PYTHONHOME", "NODE_PATH", "CATAN_STUDIO_POLICY"):
    env.pop(var, None)
env["PATH"] = os.environ["SYSTEMROOT"] + r"\System32"
port = 15643
cmd = [str(exe), "--headless", "--port", str(port), "--profile", str(profile)]


def run():
    return subprocess.Popen(
        cmd,
        env=env,
        cwd=single,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        creationflags=subprocess.CREATE_NO_WINDOW,
    )


def start():
    t = time.monotonic()
    child = run()
    while time.monotonic() - t < 120:
        if child.poll() is not None:
            raise RuntimeError(
                "EXE not running " + child.stdout.read().decode("utf-8", "replace")[-250:]
            )
        try:
            a = Agent(port)
            assert a.get("/studio/state")["version"] == "2.3.0"
            print("Started", round(time.monotonic() - t, 2), "seconds", flush=True)
            return child, a
        except OSError:
            time.sleep(0.12)
    raise TimeoutError("startup")


def stop(child, a):
    a.control("stop")
    assert child.wait(timeout=24) == 0
    with socket.socket() as sock:
        sock.settimeout(0.5)
        assert sock.connect_ex(("127.0.0.1", port)) != 0


def count():
    return sorted(f.name for f in (profile / "runtime").iterdir())


def table(a):
    return sorted((g["game_id"], g["state_index"]) for g in a.get("/api/games"))


def create(a):
    for layout in ("BASE", "TOURNAMENT", "MINI"):
        players = ["HUMAN", "F", "R"] + ([] if layout == "MINI" else ["COACH_MODEL"])
        x = a.post("/api/games", dict(players=players, map_template=layout))["game_id"]
        url = "/api/games/" + x
        snap = a.get(url + "/states/latest")
        for state in range(21):
            bot = snap["current_color"] in snap["bot_colors"]
            chosen = b"" if bot else snap["current_playable_actions"][0]
            snap = a.post(url + "/actions?state_index=" + str(state), chosen)
        assert snap["state_index"] == 21
        stats = a.get(url + "/win-probabilities")
        assert stats["fallback"] == (layout == "MINI")
        assert abs(sum(stats["win_probabilities"].values()) - 1) < 1e-6
        print("Classic", layout, "21 actions, scoring OK", flush=True)
    state = a.post(
        "/sea/api/rooms",
        dict(
            name="领航者",
            scene="SC_PIRI",
            size="large",
            mode="solo",
            show=True,
            fast=True,
            bots=["cadet", "sailor", "captain"],
        ),
    )
    code = state["code"]
    h = {"Authorization": "Bearer " + state["token"]}
    url = "/sea/api/rooms/" + code
    for _ in range(5):
        r = a.get(url, headers=h)
        try:
            a.post(
                url + "/command",
                dict(command="auto", revision=r["revision"], match=r["match"], enabled=True),
                headers=h,
            )
            break
        except AssertionError:
            time.sleep(0.2)
    start = time.monotonic()
    while time.monotonic() - start < 135:
        view = a.get(url + "?known=" + state["match"], headers=h)
        assert not view["error"]
        if view["state"]["winner"] is not None:
            break
        time.sleep(0.48)
    assert view["state"]["winner"] is not None
    assert view["state"]["players"][view["state"]["winner"]]["fort"] == 0
    print("Voyages fortress round complete", view["state"]["seq"], "actions", flush=True)
    return code, h, state["match"], view["state"]["seq"]


assert not (profile / "saves").exists()
child, a = start()
try:
    local_tests(a, qa / "legacy", True)
    assert run().wait(timeout=5) == 0 and child.poll() is None
    code, h, match, seq = create(a)
    tables = table(a)
    previous = count()
    assert len(previous) == 1
finally:
    stop(child, a)
child, a = start()
try:
    assert count() == previous, "warm launch did not use the verified runtime"
    assert table(a) == tables
    result = a.get("/sea/api/rooms/" + code + "/matches/" + match, headers=h)
    assert len(result["timeline"]) == seq + 1
    assert len(a.control("list")["entries"]) == 12
    assert len(list(single.iterdir())) == 1
    assert a.get("/studio/state")["mode"] == "local"
    print(
        "PASS one file in new folder, no system Python/Node, no pre-existing saves, cold/warm launch, second-instance, save resume and replay",
        flush=True,
    )
finally:
    stop(child, a)
