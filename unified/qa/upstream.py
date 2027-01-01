"""Run upstream tests against the staged application, never the upstream Python code."""

import sys
from pathlib import Path

base = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(base / "build/app"))
sys.path.append(str(base.parent / ".venv/Lib/site-packages"))
import pytest

raise SystemExit(
    pytest.main(
        [
            "--import-mode=importlib",
            "-p",
            "no:cacheprovider",
            "-c",
            str(base / "pyproject.toml"),
            "-q",
            *sys.argv[1:],
        ]
    )
)
