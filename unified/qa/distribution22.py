"""UI and deadline checks against exactly the candidate Windows binary."""

import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path

root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root / "qa"))
from api import Agent
from seed22 import make

demo = "--demo" in sys.argv
exe = root / ("release/CatanStudio.exe" if demo else "build/candidate/CatanStudio.exe")
folder = root / "build/qa"
with tempfile.TemporaryDirectory(dir=folder) as profile:
    make(Path(profile) / "saves")
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    proc = subprocess.Popen(
        [str(exe), "--headless", "--port", str(port), "--profile", profile],
        creationflags=subprocess.CREATE_NO_WINDOW,
        cwd=root,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
    )
    server = None
    try:
        start = time.monotonic()
        while time.monotonic() - start < 90:
            if proc.poll() is not None:
                raise RuntimeError(proc.stdout.read()[-320:])
            try:
                test = Agent(port)
                assert test.get("/studio/state")["version"] == "2.3.0"
                server = test
                break
            except OSError:
                time.sleep(0.25)
        assert server
        print("Candidate ready", port, flush=True)
        for script in ("clip22",) if demo else ("desk22", "screens22", "clock22"):
            subprocess.run(
                ["node", "qa/" + script + ".cjs", str(port), "distribution23"],
                check=True,
                cwd=root,
                timeout=220,
            )
    finally:
        if server is not None:
            server.control("stop")
        if proc.poll() is None and server is None:
            proc.terminate()
        proc.wait(timeout=24)
