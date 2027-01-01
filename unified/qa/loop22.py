"""Run the actual host and guest listeners on two loopback addresses only."""

import subprocess
import sys
import tempfile
import threading
from pathlib import Path
from unittest.mock import patch

root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root / "build/app"))

from host import sharing
from host.main import MAX_BYTES, Studio

original = sharing.serve


def local_server(app, bind, port, threads, limit=8192):
    assert bind == "0.0.0.0"
    return original(app, "127.0.0.2", port, threads, limit)


with (
    tempfile.TemporaryDirectory(dir=root / "build/qa") as folder,
    patch.object(sharing, "local_addresses", return_value=["127.0.0.2"]),
    patch.object(sharing, "serve", local_server),
):
    s = Studio(Path(folder), root, 0)
    http = original(s, "127.0.0.1", 0, 16, MAX_BYTES)
    thread = threading.Thread(target=http.run, daemon=True)
    thread.start()
    try:
        subprocess.run(
            ["node", "qa/network.cjs", str(http.effective_port), "guests23", *sys.argv[1:]],
            check=True,
            cwd=root,
            timeout=110,
        )
    finally:
        sharing.stop_server(http, thread)
        s.shutdown()
