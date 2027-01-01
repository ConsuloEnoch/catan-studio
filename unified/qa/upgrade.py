"""Check an in-place update against synthetic seats created by the preceding EXE."""

import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from api import Agent

here = Path(__file__).resolve().parents[1]
port = 15548


def run(exe, version, profile):
    child = subprocess.Popen(
        [str(exe), "--headless", "--port", str(port), "--profile", str(profile)],
        creationflags=subprocess.CREATE_NO_WINDOW,
        cwd=here,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
    )
    before = time.monotonic()
    while time.monotonic() - before < 110:
        if child.poll() is not None:
            raise RuntimeError(child.stdout.read().decode("utf-8", "replace")[-300:])
        try:
            app = Agent(port)
            assert app.get("/studio/state")["version"] == version
            return child, app
        except OSError:
            time.sleep(0.16)
    raise TimeoutError()


def close(proc, client):
    client.control("stop")
    assert proc.wait(20) == 0


def create(base):
    classic = base.post("/api/games", dict(players=["HUMAN", "R", "F", "VP"], map_template="BASE"))
    url = "/api/games/" + classic["game_id"]
    for n in range(14):
        s = base.get(url + "/states/latest")
        assert s["state_index"] == n
        bot = s["current_color"] in s["bot_colors"]
        base.post(
            url + "/actions?state_index=" + str(n), b"" if bot else s["current_playable_actions"][0]
        )
    v = base.post(
        "/sea/api/rooms",
        dict(
            scene="SC_NEW",
            mode="friends",
            size="large",
            name="升级测试",
            chart_key=56789876,
            show=True,
        ),
    )
    code = "/sea/api/rooms/" + v["code"]
    seats = [v] + [base.post(code + "/join", dict(name=name)) for name in ("乙", "丙", "丁")]
    headers = [{"Authorization": "Bearer " + k["token"]} for k in seats]
    base.post(code + "/command", dict(command="start", revision=3), headers=headers[0])
    for _ in range(8):
        s = base.get(code, headers=headers[0])
        i = s["state"]["actor"]
        acts = base.get(code, headers=headers[i])["state"]["legal"]
        k = next(k for k in ("town", "ship", "road") if k in acts)
        base.post(
            code + "/command",
            dict(command="act", revision=s["revision"], action=dict(kind=k, at=acts[k][0])),
            headers=headers[i],
        )
    return url, code, headers


def check(profile):
    profile.mkdir(parents=True, exist_ok=False)
    version = "2.2.0" if "--from-22" in sys.argv else "2.1.1"
    prev, client = run(here / "build/qa/baseline" / (version + ".exe"), version, profile)
    try:
        game, room, auth = create(client)
        classic = client.get(game + "/states/latest")
        old = client.get(room, headers=auth[0])
    finally:
        close(prev, client)
    candidate = here / (
        "release/CatanStudio.exe" if "--release" in sys.argv else "build/candidate/CatanStudio.exe"
    )
    now, api = run(
        candidate if candidate.is_file() else here / "release/CatanStudio.exe", "2.3.0", profile
    )
    try:
        assert len([d for d in (profile / "runtime").iterdir() if d.is_dir()]) == 2
        assert api.get("/sea/assets/marine.css") == (here / "client/sea/marine.css").read_bytes()
        current = api.get(game + "/states/latest")
        assert current == classic
        assert classic["version_available"]
        assert api.get(game + "/states/7")["state_index"] == 7
        bot = classic["current_color"] in classic["bot_colors"]
        played = api.post(
            game + "/actions?state_index=14", b"" if bot else classic["current_playable_actions"][0]
        )
        assert played["state_index"] == 15
        for j, h in enumerate(auth):
            row = api.get(room, headers=h)
            assert row["me"] == j and row["board"] == old["board"] and row["state"]["seq"] == 8
            assert row["chart_key"] == 56789876
        seat = old["state"]["actor"]
        moves = api.get(room, headers=auth[seat])["state"]["legal"]
        act = "town"
        if "gold" in moves:
            action = dict(kind="gold", cards=[moves["gold"], 0, 0, 0, 0])
        else:
            action = dict(kind=act, at=moves[act][0])
        assert (
            api.post(
                room + "/command",
                dict(command="act", revision=old["revision"], action=action),
                headers=auth[seat],
            )["state"]["seq"]
            == 9
        )
        print(
            "PASS previous EXE to current EXE: same profile, 4 seats, chart key, history, both continue."
        )
    finally:
        close(now, api)


if __name__ == "__main__":
    check(here / "build/qa" / sys.argv[1])
