"""Compare identical seats and charts using the previous and current Windows builds."""

import contextlib
import json
import os
import socket
import subprocess
import sys
import tempfile
import time
import zipfile
from pathlib import Path

root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root / "qa"))
from api import Agent
from art23 import QA, make_tables


@contextlib.contextmanager
def server(exe, version, profile):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    process = subprocess.Popen(
        [str(exe), "--headless", "--port", str(port), "--profile", profile],
        creationflags=subprocess.CREATE_NO_WINDOW,
        cwd=root,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
    )
    host = None
    try:
        start = time.monotonic()
        while time.monotonic() - start < 110:
            if process.poll() is not None:
                raise RuntimeError(process.stdout.read()[-320:])
            try:
                test = Agent(port)
                assert test.get("/studio/state")["version"] == version
                host = test
                break
            except OSError:
                time.sleep(0.2)
        if not host:
            raise TimeoutError(version)
        print("Ready", version, port, flush=True)
        yield host
    finally:
        if host:
            host.control("stop")
        elif process.poll() is None:
            process.terminate()
        assert process.wait(timeout=28) == 0


def check_assets(host):
    web = root / "client/sea/art/naval-23"
    basic = root.parent / "web/src/assets"
    count = 0
    with zipfile.ZipFile(root / "build/studio.zip") as payload:
        aliases = json.loads(payload.read("host/shared-art.json"))
        assert len(aliases) == 12
        for name, target in aliases.items():
            assert "voyage/static/" + name not in payload.namelist()
            original = (basic / name).read_bytes()
            assert original == host.get("/sea/assets/" + name) == host.get("/" + target)
            assert payload.read("classic/web/" + target) == original
        for f in web.rglob("*.webp"):
            name = "art/naval-23/" + f.relative_to(web).as_posix()
            assert (
                f.read_bytes()
                == host.get("/sea/assets/" + name)
                == payload.read("voyage/static/" + name)
            )
            count += 1
        assert count == 14
        assert not any(
            k.endswith((".sqlite3", ".db", ".sqlite", ".pem", ".log", ".key"))
            for k in payload.namelist()
        )
        assert not any("art-rooms" in k or "/artwork/source" in k for k in payload.namelist())
        assert not any("art/naval-23" in k and not k.endswith(".webp") for k in payload.namelist())
        print(
            "OK",
            len(aliases),
            "shared art pairs,",
            count,
            "new WebPs served from the packaged EXE",
            flush=True,
        )


def get_positions(host):
    rows = json.loads(Path(os.environ["ART_FIXTURES"]).read_bytes())
    positions = {}
    for scene, v in rows.items():
        r = host.get(
            "/sea/api/rooms/" + v["code"], headers={"Authorization": "Bearer " + v["token"]}
        )
        s = r["state"]
        assert v["seq"] == s["seq"] and r["me"] == s["actor"]
        positions[scene] = (
            r["board"],
            [
                s[k]
                for k in ("links", "houses", "seq", "robber", "pirate", "quest", "dice", "actor")
            ],
        )
    assert len(positions) == 9
    return positions


def run(host, script, dest, *args, webkit=False):
    print("Running", script, dest, *args, flush=True)
    subprocess.run(
        ["node", "qa/" + script + ".cjs", str(host.port), dest, *args],
        check=True,
        cwd=root,
        timeout=290,
        env={**os.environ, "TEST_WEBKIT": "1" if webkit else "0"},
    )


if __name__ == "__main__":
    QA.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=QA) as profile:
        index = Path(profile) / "art-rooms.json"
        make_tables(Path(profile) / "saves", index)
        os.environ["ART_FIXTURES"] = str(index)
        short = "--compare-only" in sys.argv
        expanded = "--expanded-only" in sys.argv
        compare = not expanded and "--tests-only" not in sys.argv
        if compare:
            with server(QA / "baseline/2.2.0.exe", "2.2.0", profile) as old:
                before = get_positions(old)
                run(old, "compare23", "plates23", "before")
        with server(root / "build/candidate/CatanStudio.exe", "2.3.0", profile) as host:
            check_assets(host)
            if compare:
                assert before == get_positions(host)
                print("PASS 9 identical live positions in both versions", flush=True)
                run(host, "compare23", "plates23", "after")
            if not short and not expanded:
                run(host, "atlas23", "final23-matrix")
                run(host, "art23", "final23")
                run(host, "art23", "final23-webkit", "quick", webkit=True)
            if not short:
                for name in ("games.sqlite", "voyage.sqlite3"):
                    assert len(host.load(QA / "legacy" / name)) == 4
                run(host, "expand23", "expanded23")
                run(host, "expand23", "expanded23-webkit", webkit=True)
                run(host, "mobile-replay", "mobile-replay23")
