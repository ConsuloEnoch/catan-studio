"""Immutable local Studio bundles. Old games do not follow a mutable model path."""

from __future__ import annotations

import hashlib
import json
import re
import threading
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from uuid import uuid4

from catanatron.game import Game

from catan_coach.engine.analysis_cache import write_cache
from catan_coach.engine.features import uses_standard_layout
from catan_coach.engine.graph_policy import GraphPolicy
from catan_coach.engine.search import RootPolicy
from catan_coach.models.gbdt import calibration_sidecar

# Increment for incompatible search, feature, action or rule changes. Never
# silently substitute current code into a report from an incompatible runtime.
RUNTIME = "studio-v2.0.0-1"
_VERSION = re.compile(r"[0-9a-f]{64}")


class VersionUnavailable(ValueError):
    pass


@dataclass(frozen=True)
class Bundle:
    version: str
    model: Path
    policy: RootPolicy | None


def _sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _id(files: dict[str, str]) -> str:
    return _sha(json.dumps([RUNTIME, files], sort_keys=True).encode())


def _stamp(path: Path) -> tuple[int, ...]:
    try:
        s = path.stat()
    except FileNotFoundError:
        return ()
    return s.st_mtime_ns, s.st_ctime_ns, s.st_size, s.st_ino


@lru_cache(maxsize=24)
def _fingerprint(path: Path, stamp: tuple[int, ...]) -> str:
    return _sha(path.read_bytes())


@lru_cache(maxsize=4)
def _load_policy(path: Path, checksum: str) -> GraphPolicy:
    raw = path.read_bytes()
    if _sha(raw) != checksum:
        raise VersionUnavailable("policy changed while loading")
    return GraphPolicy.from_bytes(raw)


class ModelRegistry:
    def __init__(self, directory: Path, model: Path, policy: Path):
        self.directory = directory
        self.model = model
        self.policy = policy
        self.lock = threading.RLock()

    def installed(self) -> Bundle | None:
        """Archive on first use. A broken optional policy cannot break stable play."""
        with self.lock:
            if not self.model.is_file():
                return None
            files = {"model.txt": self.model}
            calibration = calibration_sidecar(self.model)
            if calibration.is_file():
                files["model.calibration.json"] = calibration
            if self.policy.is_file() and calibration.is_file():
                try:
                    _load_policy(self.policy, _fingerprint(self.policy, _stamp(self.policy)))
                except Exception:
                    # Explicit availability in /api/coach, never a silent fallback for bound jobs.
                    pass
                else:
                    files["policy.npz"] = self.policy
            hashes = {k: _fingerprint(path, _stamp(path)) for k, path in files.items()}
            version = _id(hashes)
            folder = self.directory / version
            meta = folder / "bundle.json"
            if not meta.exists():
                folder.mkdir(parents=True, exist_ok=True)
                for name, source in files.items():
                    raw = source.read_bytes()
                    if _sha(raw) != hashes[name]:
                        raise VersionUnavailable("model changed during snapshot")
                    temp = folder / (uuid4().hex + ".tmp")
                    temp.write_bytes(raw)
                    temp.replace(folder / name)
                write_cache(meta, {"runtime": RUNTIME, "hashes": hashes})
            try:
                return self.resolve(version)
            except VersionUnavailable:
                # Recover lost archive files only from an exact byte-for-byte
                # match. Never remap a historic game to a different version.
                for name, source in files.items():
                    raw = source.read_bytes()
                    if _sha(raw) != hashes[name]:
                        raise VersionUnavailable("model changed during recovery") from None
                    temp = folder / (uuid4().hex + ".tmp")
                    temp.write_bytes(raw)
                    temp.replace(folder / name)
                write_cache(meta, {"runtime": RUNTIME, "hashes": hashes})
                return self.resolve(version)

    def resolve(self, version: str, *, require_policy: bool = False) -> Bundle:
        if not _VERSION.fullmatch(version):
            raise VersionUnavailable("invalid model version")
        folder = self.directory / version
        try:
            data = json.loads((folder / "bundle.json").read_text(encoding="utf-8"))
            hashes = data["hashes"]
            if (
                data["runtime"] != RUNTIME
                or _id(hashes) != version
                or "model.txt" not in hashes
                or set(hashes) - {"model.txt", "model.calibration.json", "policy.npz"}
            ):
                raise VersionUnavailable("incompatible model bundle")
            for name in ("model.txt", "model.calibration.json", "policy.npz"):
                path = folder / name
                if name not in hashes:
                    if path.exists():
                        raise VersionUnavailable("undeclared file in bundle")
                elif _fingerprint(path, _stamp(path)) != hashes[name]:
                    raise VersionUnavailable("model bundle mismatch")
            graph = None
            if "policy.npz" in hashes:
                graph = _load_policy(folder / "policy.npz", hashes["policy.npz"])
            if require_policy and graph is None:
                raise VersionUnavailable("no graph policy in this bundle")
            return Bundle(version, folder / "model.txt", graph)
        except VersionUnavailable:
            raise
        except Exception as exc:
            raise VersionUnavailable("model bundle unavailable") from exc

    def available(self, version: str | None, *, require_policy: bool = False) -> bool:
        if version is None:
            return True
        try:
            self.resolve(version, require_policy=require_policy)
        except VersionUnavailable:
            return False
        return True


def supported(game: Game) -> bool:
    return (
        len(game.state.colors) == 4
        and uses_standard_layout(game)
        and getattr(game, "studio_map", "BASE") == "BASE"
        and int(game.vps_to_win) == 10
        and int(game.state.discard_limit) == 7
        and not game.state.friendly_robber
    )
