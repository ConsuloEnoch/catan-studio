"""Verify the extracted runtime against the SHA-256 list and the preceding version."""

import hashlib
import io
import sys
import zipfile
from pathlib import Path

root = Path(__file__).resolve().parents[1]
work = root / "build"
qa = work / "qa"


def sha(data):
    return hashlib.sha256(data).hexdigest()


candidate = work / "candidate/CatanStudio.exe"
runtime = qa / sys.argv[1] / "独立存档" / "runtime"
upgrade = qa / sys.argv[2] / "runtime"
(current,) = list(runtime.iterdir())
(old,) = [p for p in upgrade.iterdir() if p.is_dir() and p.name != current.name]
assert (upgrade / current.name).is_dir()
assert sha(candidate.read_bytes()) == sha(
    (runtime.parent.parent / "只有一个 文件/卡坦岛工作台.exe").read_bytes()
)
manifest = {}
for row in (work / "studio.sha256").read_text(encoding="utf-8").splitlines():
    digest, name = row.split("  ", 1)
    assert name not in manifest and name and ".." not in Path(name).parts
    manifest[name] = digest
same = 0
with zipfile.ZipFile(work / "studio.zip") as z:
    assert set(z.namelist()) == set(manifest) and len(manifest) == len(z.namelist())
    assert not z.testzip()
    for name, digest in manifest.items():
        data = z.read(name)
        assert sha(data) == digest == sha((current / name).read_bytes()), name
        if name.startswith(
            ("classic/gnn-s", "classic/model", "catan_coach/", "sea_odds/", "model/", "voyage/")
        ) and not name.startswith("voyage/static/"):
            # A public 2.1.1 upgrade also changes the rule adapters added in 2.2.
            # Compare those to their source and check all other files against 2.1.1.
            adapter = root / "rules" / name
            if adapter.is_file():
                assert adapter.read_bytes() == data, name
                continue
            previous = (old / name).read_bytes()
            if name.endswith(".py"):
                assert previous.replace(b"\r\n", b"\n") == data.replace(b"\r\n", b"\n"), name
            else:
                assert previous == data, name
            same += 1
    with zipfile.ZipFile(io.BytesIO(z.read("licenses/studio-source.zip"))) as src:
        assert not src.testzip()
        assert not any(
            k.endswith((".db", ".sqlite3", ".env", ".key", ".log")) for k in src.namelist()
        )
        for f in (
            "tools/pack-nautical.cjs",
            "tools/stage-sea.mjs",
            "artwork/prompts.json",
            "artwork/README.md",
            "client/sea/nautical.js",
            "client/sea/marine.css",
            "client/sea/chart.js",
            "client/table/SeatStats.tsx",
            "client/table/Commerce.tsx",
            "client/table/Voyage.tsx",
            "host/main.py",
            "tools/mobile/viewport.js",
            "README.md",
            "NOTICE.md",
        ):
            assert src.read("unified/" + f) == (root / f).read_bytes(), f
        print("Source", len(src.namelist()), "entries, no runtime profiles")
print(
    len(manifest),
    "embedded files, all match the actual unpacked EXE;",
    same,
    "unchanged rules, models and supporting files",
)
print(candidate.stat().st_size, sha(candidate.read_bytes()))
