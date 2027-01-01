"""Build Catan Studio from a single source checkout and an external Windows CPython."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import zipfile
from pathlib import Path

BASE = Path(__file__).resolve().parents[1]
CLASSIC = BASE.parent
SEA = CLASSIC / "sea"
WORK = BASE / "build"
APP = WORK / "app"
SITE = Path("Lib/site-packages")
PY = APP / "py"
MODEL = BASE / "models/gnn-s.npz"
VERSION = "2.3.0"


def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def copy(src: Path, dst: Path) -> None:
    if not src.is_file() or src.is_symlink() or not dst.resolve().is_relative_to(APP):
        raise ValueError(f"invalid input {src.name}")
    dst.parent.mkdir(parents=True, exist_ok=True)
    if not dst.is_file() or src.stat().st_size != dst.stat().st_size or digest(src) != digest(dst):
        shutil.copyfile(src, dst)


def collect(src: Path, dst: Path, allowed: set[str] | None = None) -> None:
    if not src.is_dir():
        raise FileNotFoundError(src)
    for p in src.rglob("*"):
        rel = p.relative_to(src)
        if (
            not p.is_file()
            or p.is_symlink()
            or any(k.startswith(".") for k in rel.parts)
            or {
                "__pycache__",
                "tests",
                ".git",
                "test",
                ".pytest_cache",
                "site-packages",
                "ensurepip",
                "idlelib",
                "turtledemo",
                "venv",
            }.intersection(rel.parts)
        ):
            continue
        if p.name in {"direct_url.json", "uv_build.json", "RECORD", "REQUESTED", "INSTALLER"}:
            continue
        if p.suffix.lower() in {
            ".pyc",
            ".pdb",
            ".pth",
            ".db",
            ".sqlite3",
            ".sqlite",
            ".zip",
            ".whl",
            ".log",
        }:
            continue
        if (
            allowed is not None
            and p.suffix.lower() not in allowed
            and not p.name.upper().startswith(("LICENSE", "COPYING", "NOTICE"))
        ):
            continue
        copy(p, dst / rel)


def portable_python() -> None:
    """Copy only CPython itself from a managed install, never its user packages."""
    value = os.environ.get("CATAN_PYTHON_RUNTIME")
    if not value:
        raise ValueError("Set CATAN_PYTHON_RUNTIME to a uv-managed x64 CPython 3.11 installation")
    runtime = Path(value).resolve(strict=True)
    if runtime.is_file() and runtime.name.lower() == "python.exe":
        runtime = runtime.parent
    if not (runtime / "python311.dll").is_file() or (runtime / "pyvenv.cfg").exists():
        raise ValueError(
            "Use the base Windows CPython 3.11 installation, not a virtual environment"
        )
    exe = runtime / "python.exe"
    version = subprocess.check_output(
        [
            str(exe),
            "-I",
            "-B",
            "-S",
            "-c",
            "import sys,sysconfig; print(sys.implementation.name,sys.version_info[:2],sysconfig.get_platform())",
        ],
        text=True,
    ).strip()
    if version != "cpython (3, 11) win-amd64":
        raise ValueError(f"Expected CPython 3.11 win-amd64, got {version}")
    for name in ("python.exe", "python311.dll", "python3.dll", "LICENSE.txt"):
        copy(runtime / name, PY / name)
    for name in ("vcruntime140.dll", "vcruntime140_1.dll"):
        if (runtime / name).is_file():
            copy(runtime / name, PY / name)
    collect(runtime / "DLLs", PY / "DLLs", {".dll", ".pyd"})
    collect(runtime / "Lib", PY / "Lib", {".py", ".txt", ".css"})


def sea_files() -> list[Path]:
    files = []
    checks = (SEA / "SHA256SUMS.txt").read_text(encoding="utf-8").splitlines()
    for row in checks:
        h, name = row[:64], row[66:]
        file = SEA / name
        if (
            row[64:66] != "  "
            or not name.startswith(("voyage/", "model/", "sea_odds/"))
            or file.is_symlink()
            or not file.resolve().is_relative_to(SEA)
            or digest(file) != h
        ):
            raise ValueError(f"changed sea source: {name}")
        files.append(file)
    return files


def prepare() -> None:
    for file in sea_files():
        rel = file.relative_to(SEA)
        if "tests" not in rel.parts:
            copy(file, APP / rel)
    portable_python()
    # The project lock resolves these runtime wheels for win-amd64/cp311.
    # Exclude training tools, editable installers and the .venv configuration.
    lib = CLASSIC / ".venv" / SITE
    for name in (
        "blinker",
        "catanatron",
        "click",
        "colorama",
        "flask",
        "flask_cors",
        "flask_sqlalchemy",
        "itsdangerous",
        "jinja2",
        "lightgbm",
        "markupsafe",
        "narwhals",
        "networkx",
        "numpy",
        "scipy",
        "sqlalchemy",
        "packaging",
        "typing_extensions",
        "waitress",
        "werkzeug",
    ):
        package = lib / name
        if package.is_dir():
            collect(package, PY / SITE / name, {".py", ".pyd", ".dll", ".txt", ".npz"})
        else:
            copy(package.with_suffix(".py"), PY / SITE / (name + ".py"))
        (info,) = list(lib.glob(name + "-*.dist-info"))
        collect(info, PY / SITE / info.name)
    for libs in ("numpy.libs", "scipy.libs"):
        collect(lib / libs, PY / SITE / libs, {".dll"})
    collect(CLASSIC / "src/catan_coach", APP / "catan_coach", {".py"})
    for f in ("model.txt", "model.calibration.json"):
        copy(CLASSIC / f, APP / "classic" / f)
    # Classic's existing opt-in preview, never the maritime estimator.
    if MODEL.is_file():
        copy(MODEL, APP / "classic/gnn-s.npz")
    for source, target in [
        (CLASSIC / "LICENSE", "classic-LICENSE"),
        (SEA / "LICENSE", "voyage-LICENSE"),
        (SEA / "THIRD_PARTY.md", "voyage-credits.md"),
    ]:
        copy(source, APP / "licenses" / target)
    print("Prepared Classic and Sea with a shared CPython 3.11 runtime.", flush=True)


def application() -> None:
    # Game changes are part of this project. Stage after the verified upstreams
    # so an incremental build and a clean build run the same code.
    for package in ("catan_coach", "voyage"):
        collect(BASE / "rules" / package, APP / package, {".py"})
    collect(BASE / "host", APP / "host", {".py"})
    collect(
        BASE / "shared", APP / "shared", {".js", ".css", ".svg", ".ico", ".html", ".webp", ".txt"}
    )
    copy(BASE / "NOTICE.md", APP / "licenses" / "NOTICE.md")
    (APP / "shared/ui.css").write_bytes(
        (BASE / "shared/ui.css").read_bytes()
        + b"\n"
        + (BASE / "tools/mobile/touch.css").read_bytes()
    )


def licenses() -> None:
    # Retain licenses for the React client and its transitive dependencies.
    node = CLASSIC / "web/node_modules"
    for f in node.glob("**/LICENSE*"):
        if (
            not f.is_file()
            or f.suffix.lower() not in ("", ".txt", ".md", ".rst")
            or not (f.parent / "package.json").is_file()
        ):
            continue
        if f.name.lower() not in ("license", "license.md", "license.txt", "license.rst"):
            continue
        package = json.loads((f.parent / "package.json").read_bytes())
        name = package["name"].replace("/", "_") + "-" + package["version"]
        copy(f, APP / "licenses/web-licenses" / name / f.name)
    # Recreate the checkout layout, not the developer's absolute directory layout.
    # Deliberately avoid git metadata, npm configuration and all mutable state.
    with zipfile.ZipFile(APP / "licenses/studio-source.zip", "w", zipfile.ZIP_DEFLATED) as z:

        def source(file: Path) -> None:
            relative = file.relative_to(CLASSIC)
            if file.is_symlink() or not file.resolve().is_relative_to(CLASSIC):
                raise ValueError(f"invalid source file {relative}")
            z.write(file, relative.as_posix())

        for filename in (
            "LICENSE",
            "README.md",
            "pyproject.toml",
            "uv.lock",
            "model.txt",
            "model.calibration.json",
            "web/index.html",
            "web/package-lock.json",
            "web/package.json",
            "web/tsconfig.json",
            "web/vite.config.ts",
            "web/public/favicon.ico",
            "web/public/logo192.png",
            "web/public/logo512.png",
            "web/public/manifest.json",
            "web/public/robots.txt",
            "sea/SHA256SUMS.txt",
            "sea/LICENSE",
            "sea/THIRD_PARTY.md",
            "unified/README.md",
            "unified/NOTICE.md",
            "unified/pyproject.toml",
            "unified/artwork/README.md",
            "unified/artwork/prompts.json",
            "unified/artwork/航海素材图鉴.html",
        ):
            source(CLASSIC / filename)
        if MODEL.is_file():
            source(MODEL)
        for item in sea_files():
            source(item)
        sources = {
            "web/src": {".ts", ".tsx", ".js", ".jsx", ".css", ".scss", ".svg", ".json", ".webp"},
            "src/catan_coach": {".py"},
            "unified/host": {".py"},
            "unified/shared": {".html", ".css", ".svg", ".js"},
            "unified/launcher": {".cs", ".manifest"},
            "unified/tools": {".py", ".cs", ".mjs", ".cjs", ".tsx", ".js", ".css"},
            "unified/qa": {".py", ".cs", ".cjs", ".mjs"},
            "unified/client": {".css", ".scss", ".tsx", ".ts", ".js", ".html", ".webp"},
            "unified/rules": {".py"},
        }
        for directory, extensions in sources.items():
            for file in sorted((CLASSIC / directory).rglob("*")):
                if any(
                    k.startswith(".") or k == "node_modules"
                    for k in file.relative_to(CLASSIC).parts
                ):
                    continue
                if file.is_file() and file.suffix.lower() in extensions:
                    source(file)


def inventory() -> dict[str, Path]:
    selected = {}
    manifest = json.loads((APP / "classic/web/.vite/manifest.json").read_bytes())
    web = {"index.html", "logo192.png", "logo512.png", "favicon.ico", "robots.txt", "manifest.json"}
    for row in manifest.values():
        web.add(row["file"])
        web.update(row.get("css", []))
        web.update(row.get("assets", []))
    # The older maritime distribution includes a second copy of the
    # original twelve atlases. Drop it only after a byte-for-byte check.
    aliases = {}
    for skin in ("mucha", "futurism", "minimal"):
        for sheet in ("cards", "pieces", "terrain", "sea"):
            asset = f"art/{skin}/{sheet}.webp"
            linked = manifest["src/assets/" + asset]["file"]
            counterpart = APP / "classic/web" / linked
            if not linked.startswith("assets/") or digest(counterpart) != digest(
                APP / "voyage/static" / asset
            ):
                raise ValueError("Original theme assets differ: " + asset)
            aliases[asset] = linked
    (APP / "host/shared-art.json").write_text(json.dumps(aliases, sort_keys=True), encoding="utf8")
    for f in APP.rglob("*"):
        rel = f.relative_to(APP)
        if not f.is_file() or f.is_symlink() or not f.resolve().is_relative_to(APP):
            continue
        if (
            rel.parts[:2] == ("voyage", "static")
            and rel.relative_to("voyage/static").as_posix() in aliases
        ):
            continue
        if any(k.startswith(".") for k in rel.parts):
            continue
        if rel.as_posix() == "classic/gnn-s.npz" and not MODEL.is_file():
            continue
        if rel.parts[0] not in {
            "catan_coach",
            "voyage",
            "py",
            "sea_odds",
            "model",
            "classic",
            "host",
            "shared",
            "licenses",
        }:
            raise ValueError("unexpected resource " + str(rel))
        if {"__pycache__", "tests", "test", "venv", ".git", ".venv", "saves"}.intersection(
            rel.parts
        ):
            continue
        if (
            rel.parts[:2] == ("classic", "web")
            and rel.relative_to("classic/web").as_posix() not in web
        ):
            continue
        if f.suffix.lower() in (".pyc", ".pyo", ".bat", ".ps1", ".cmd", ".sh", ".pth", ".pdb"):
            continue
        if f.suffix.lower() == ".exe" and rel.as_posix() != "py/python.exe":
            continue
        if f.suffix.lower() in (
            ".sqlite",
            ".sqlite3",
            ".db",
            ".log",
            ".pem",
            ".key",
            ".part",
            ".tmp",
            ".csv",
            ".env",
        ):
            raise ValueError(f"invalid embedded file {rel}")
        selected[rel.as_posix()] = f
    return dict(sorted(selected.items()))


def native_runtime() -> None:
    """Supply the x64 app-local CRT and OpenMP imports required by LightGBM."""
    system = Path(os.environ["WINDIR"]) / "System32"
    names = ("msvcp140.dll", "vcomp140.dll", "vcruntime140.dll", "vcruntime140_1.dll")
    verify = r"""
$ErrorActionPreference='Stop'
$versions=foreach($name in $args) {
    $file=Get-Item -LiteralPath (Join-Path "$env:WINDIR\System32" $name)
    $sig=Get-AuthenticodeSignature -FilePath $file.FullName
    if($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notmatch 'O=Microsoft Corporation,') {
        throw "Expected a Microsoft-signed runtime"
    }
    $file.VersionInfo.FileVersion
    (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash
}
$versions
"""
    verified = subprocess.check_output(
        [
            str(system / "WindowsPowerShell/v1.0/powershell.exe"),
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "& {" + verify + "}",
            *names,
        ],
        text=True,
        env={**os.environ, "PSModulePath": str(system / "WindowsPowerShell/v1.0/Modules")},
    ).splitlines()
    if len(verified) != len(names) * 2 or len(set(verified[::2])) != 1:
        raise ValueError("A matching x64 runtime set is required")
    for name, expected in zip(names, verified[1::2], strict=True):
        copy(system / name, PY / name)
        if digest(PY / name) != expected.strip().lower():
            raise ValueError("Runtime changed after signature verification")
    print("Verified x64 Visual C++ runtime", verified[0], flush=True)


def bundle(*, candidate: bool = False) -> None:
    native_runtime()
    licenses()
    for folder, name in [("classic", "model"), ("model", "sea"), ("model", "voyage")]:
        info = json.loads((APP / folder / (name + ".calibration.json")).read_bytes())
        if "sha256" in info and digest(APP / folder / (name + ".txt")) != info["sha256"]:
            raise ValueError("estimator hash mismatch")
    payload = WORK / "studio.zip"
    inventory_path = WORK / "studio.sha256"
    files = inventory()
    required = {
        "py/python.exe",
        "py/python311.dll",
        "host/main.py",
        "host/chat.py",
        "host/thinking.py",
        "host/shared-art.json",
        "classic/web/index.html",
        "voyage/static/app.js",
        "catan_coach/engine/rooms.py",
        "voyage/rooms.py",
        "voyage/static/index.html",
        "voyage/static/viewport.js",
        "voyage/static/camera.js",
        "shared/ui.js",
        "shared/ui.css",
        "classic/model.txt",
        "model/sea.txt",
        "model/voyage.txt",
    }
    naval = Path("voyage/static/art/naval-23")
    for asset in (
        "cargo.webp",
        "scenarios.webp",
        *(
            f"{skin}/{part}.webp"
            for skin in ("mucha", "minimal", "futurism")
            for part in ("fleet", "waters", "exploration", "outposts")
        ),
    ):
        source = BASE / "client/sea/art/naval-23" / asset
        rel = (naval / asset).as_posix()
        if rel not in files or digest(source) != digest(files[rel]):
            raise ValueError(f"Missing or stale maritime art: {asset}")
    required.update({"voyage/static/nautical.js", "voyage/static/marine.css"})
    if required - files.keys():
        raise ValueError("missing files " + str(required - files.keys()))
    # A client rebuilt before an upstream prepare() may otherwise leave the
    # unlinked standalone scripts in a package with the right filenames.
    manifest = json.loads((APP / "classic/web/.vite/manifest.json").read_bytes())
    entry = next(
        item for item in manifest.values() if item.get("name") == "voyage" and item.get("isEntry")
    )
    if "classic/web/" + entry["file"] not in files or ("/" + entry["file"]) not in files[
        "voyage/static/app.js"
    ].read_text(encoding="utf-8"):
        raise ValueError("Rebuild the shared table clients before bundling")
    for src in (BASE / "rules").rglob("*.py"):
        key = src.relative_to(BASE / "rules").as_posix()
        if key not in files or digest(src) != digest(files[key]):
            raise ValueError(f"Unstaged rule adapter: {key}")
    with (
        zipfile.ZipFile(payload, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as z,
        inventory_path.open("w", encoding="utf-8", newline="\n") as listfile,
    ):
        for name, path in files.items():
            raw = path.read_bytes()
            listfile.write(hashlib.sha256(raw).hexdigest() + "  " + name + "\n")
            z.writestr(name, raw)
    with zipfile.ZipFile(payload) as z:
        if z.testzip() or len(z.namelist()) != len(files):
            raise ValueError("bad payload")
    print("Verified", len(files), "embedded files", payload.stat().st_size, flush=True)
    csc = Path(os.environ["WINDIR"]) / "Microsoft.NET/Framework64/v4.0.30319/csc.exe"
    flags = [
        str(csc),
        "/nologo",
        "/codepage:65001",
        "/optimize+",
        "/platform:x64",
        "/reference:System.Drawing.dll",
    ]
    subprocess.run([*flags, r"/out:build\icon-writer.exe", r"tools\Icon.cs"], check=True, cwd=BASE)
    subprocess.run([str(WORK / "icon-writer.exe"), str(WORK / "studio.ico")], check=True, cwd=BASE)
    subprocess.run(
        [
            *flags,
            "/target:winexe",
            r"/out:build\CatanStudio.exe",
            "/reference:System.IO.Compression.dll",
            "/reference:System.Windows.Forms.dll",
            r"/win32manifest:launcher\Studio.manifest",
            r"/win32icon:build\studio.ico",
            r"/resource:build\studio.zip,studio.payload",
            r"/resource:build\studio.sha256,studio.manifest",
            r"launcher\Studio.cs",
        ],
        check=True,
        cwd=BASE,
    )
    target = (WORK / "candidate" if candidate else BASE / "release") / "CatanStudio.exe"
    target.parent.mkdir(parents=True, exist_ok=True)
    os.replace(WORK / "CatanStudio.exe", target)
    print(target.name, target.stat().st_size, digest(target), flush=True)


def main() -> None:
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("step", choices=("prepare", "client", "app", "bundle", "all"))
    cli.add_argument(
        "--candidate",
        action="store_true",
        help="verify a new build without replacing the current EXE",
    )
    a = cli.parse_args()
    if a.step in ("prepare", "all"):
        prepare()
    if a.step in ("client", "all"):
        subprocess.run(["node", str(BASE / "tools/clients.mjs")], check=True, cwd=BASE)
    if a.step in ("app", "all"):
        application()
    if a.step in ("bundle", "all"):
        bundle(candidate=a.candidate)


if __name__ == "__main__":
    main()
