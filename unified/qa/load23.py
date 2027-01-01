"""Check actual image requests with an empty disk cache for each build."""

import subprocess
import sys
import tempfile
from pathlib import Path

root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root / "qa"))
from art_release23 import QA, server

if __name__ == "__main__":
    first = QA / "baseline/art-first23.exe"
    old = QA / "baseline/2.2.0.exe"
    variants = [("release", root / "build/candidate/CatanStudio.exe")]
    if first.exists():
        variants.insert(0, ("draft", first))
    if old.exists():
        variants.insert(0, ("previous", old))
    for name, exe in variants:
        if len(sys.argv) > 1 and name not in sys.argv[1:]:
            continue
        with (
            tempfile.TemporaryDirectory(dir=QA) as path,
            server(exe, "2.2.0" if name == "previous" else "2.3.0", path) as app,
        ):
            subprocess.run(
                ["node", "qa/load23.cjs", str(app.port), "transfer23", name],
                cwd=root,
                check=True,
                timeout=75,
            )
