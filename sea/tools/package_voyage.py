"""Build source and optionally portable Windows distributions of the maritime game.

The allowlist intentionally excludes archives, local state, test sessions, tools
for file transfer, all user configurations, and every training corpus.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
APP = "Catan-Studio-Sea-V2"
SCRIPTS = [
    "start_sea.cmd",
    "start_multiplayer.cmd",
    "start_public.cmd",
    "start_relay.cmd",
    "setup_sea.cmd",
]
TOOLS = [
    "__init__.py",
    "play_sea.py",
    "verify_transfer.py",
    "verify_link.py",
    "verify_online.py",
    "voyage_ui.cjs",
    "voyage_solo.cjs",
    "voyage_actions.cjs",
    "expedition_ui.cjs",
    "action_checks.py",
    "crew_checks.py",
    "package_voyage.py",
]
DOCS = [
    "剧本选择.png",
    "航海版操作指南.md",
    "航海版验收.md",
    "V2实机复核.json",
    "V2联机复核.json",
    "航海版模型.md",
    "云端验收.json",
]


def app_files() -> list[Path]:
    files = [
        ROOT / x
        for x in [*SCRIPTS, "LICENSE", "requirements-play.txt", "开局说明.txt", "THIRD_PARTY.md"]
    ]
    files.extend(ROOT / "tools" / x for x in TOOLS)
    files.extend(ROOT / "docs" / x for x in DOCS)
    files.extend(
        ROOT / "model" / (model + suffix)
        for model in ("sea", "voyage")
        for suffix in (".txt", ".calibration.json")
    )
    files.extend(ROOT / "sea_odds" / x for x in ("__init__.py", "model.py", "features.py"))
    files.extend((ROOT / "voyage").glob("*.py"))
    files.extend((ROOT / "voyage/tests").glob("*.py"))
    files.extend(
        f
        for f in (ROOT / "voyage/static").rglob("*")
        if f.is_file() and f.suffix in (".css", ".js", ".html", ".svg", ".webp", ".txt")
    )
    return sorted(files)


def runtime_files(base: Path) -> list[Path]:
    if not (base / "python.exe").is_file() or not (base / "Lib/site-packages/lightgbm").is_dir():
        raise ValueError(
            "provide the exact portable CPython tree with the play dependencies installed"
        )
    result = []
    for path in base.rglob("*"):
        if not path.is_file():
            continue
        rel = path.relative_to(base)
        if rel.parts[0] not in (
            "DLLs",
            "Lib",
            "python.exe",
            "python3.dll",
            "python311.dll",
            "pythonw.exe",
            "vcruntime140.dll",
            "vcruntime140_1.dll",
            "LICENSE.txt",
            "BUILD",
        ):
            continue
        if any(
            p in ("__pycache__", "tests", "test", "idlelib", "ensurepip", "turtledemo")
            for p in rel.parts
        ):
            continue
        if path.suffix.lower() in (".pyc", ".whl", ".pdb", ".pth") or path.name in (
            ".lock",
            "direct_url.json",
        ):
            continue
        if rel.parts[:2] == ("Lib", "site-packages") and rel.parts[2].startswith(
            ("pip", "setuptools", "pkg_resources", "_distutils", "bin")
        ):
            continue
        if path.is_symlink():
            raise ValueError(f"unexpected runtime link {path.name}")
        result.append(path)
    return sorted(result)


def build(out: Path, runtime: Path | None) -> None:
    out.mkdir(parents=True, exist_ok=True)
    release = out / f"{APP}-{'Win64' if runtime else 'Source'}.zip"
    source = {p.relative_to(ROOT).as_posix(): p for p in app_files()}
    if runtime:
        source.update(
            {
                "runtime/python/" + p.relative_to(runtime).as_posix(): p
                for p in runtime_files(runtime)
            }
        )
    for model in ("sea", "voyage"):
        tree = json.loads((ROOT / "model" / (model + ".calibration.json")).read_bytes())
        if (
            hashlib.sha256((ROOT / "model" / (model + ".txt")).read_bytes()).hexdigest()
            != tree["sha256"]
        ):
            raise ValueError("weights changed")
    audited = json.loads((ROOT / "docs" / "云端验收.json").read_bytes())
    if (
        audited["weights"] != tree["sha256"]
        or audited["accepted"] != tree["accepted"]
        or set(audited["accepted"]) & set(audited["retained"])
        or len(set(audited["accepted"] + audited["retained"] + audited["unsupported"])) != 27
    ):
        raise ValueError("model coverage and audit do not match")
    if not runtime:
        source["Sea-Expedition-Colab.ipynb"] = ROOT / "Sea-Expedition-Colab.ipynb"
    manifest = {}
    tmp = release.with_suffix(".writing")
    with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED, compresslevel=5) as z:
        for name, path in source.items():
            if not path.is_file() or path.is_symlink() or ".." in Path(name).parts:
                raise ValueError(f"unexpected release path {name}")
            data = path.read_bytes()
            if name.endswith(".cmd"):
                data = data.replace(b"\r\n", b"\n").replace(b"\n", b"\r\n")
            if name == "开局说明.txt" and not data.startswith(b"\xef\xbb\xbf"):
                data = b"\xef\xbb\xbf" + data
            manifest[name] = hashlib.sha256(data).hexdigest()
            z.writestr(f"{APP}/{name}", data)
        z.writestr(
            f"{APP}/SHA256SUMS.txt", "".join(f"{h}  {k}\n" for k, h in sorted(manifest.items()))
        )
    with zipfile.ZipFile(tmp) as z:
        for key, expected in manifest.items():
            if hashlib.sha256(z.read(f"{APP}/{key}")).hexdigest() != expected:
                raise ValueError("packaged file mismatch")
        if len(z.infolist()) != len(manifest) + 1:
            raise ValueError("duplicate entry")
    os.replace(tmp, release)
    checksum = hashlib.sha256(release.read_bytes()).hexdigest()
    release.with_suffix(".sha256").write_text(f"{checksum}  {release.name}\n", encoding="ascii")
    print(
        release.name, len(manifest), "verified files", release.stat().st_size, checksum, flush=True
    )


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--runtime", type=Path)
    p.add_argument("--out", type=Path, default=ROOT / "release")
    args = p.parse_args()
    build(args.out, None)
    if args.runtime:
        build(args.out, args.runtime.resolve())
