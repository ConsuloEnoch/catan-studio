"""Export only the explicitly indexed maritime assets, with no QA profiles or saves."""

import hashlib
import json
import struct
import zipfile
from pathlib import Path

root = Path(__file__).resolve().parents[1]
kit = root / "build/art-kit-23"
art = Path("client/sea/art/naval-23")
entries = {}


def add(file, name):
    assert not file.is_symlink() and file.is_file()
    assert ".." not in Path(name).parts and not Path(name).is_absolute()
    assert name not in entries
    entries[name] = file.read_bytes()


for name in ["artwork/README.md", "artwork/prompts.json", "tools/pack-nautical.cjs", "NOTICE.md"]:
    add(root / name, name)
add(root.parent / "LICENSE", "LICENSE")
add(kit / "index.json", "index.json")
catalog = "航海素材图鉴.html"
page = (root / "artwork" / catalog).read_text(encoding="utf-8")
assert 'data-raw="source/"' in page and 'data-atlas="../client/' in page
entries[catalog] = (
    page.replace('data-raw="source/"', 'data-raw="artwork/source/"')
    .replace('data-atlas="../client/', 'data-atlas="client/')
    .encode("utf-8")
)
for stem in json.loads(entries["artwork/prompts.json"]):
    name = f"artwork/source/{stem}.png"
    add(root / name, name)
slots = json.loads(entries["index.json"])
assert len(slots) == 96
sheets = {}
for row in slots:
    sheet, name, slot = row["sheet"], row["file"], row["slot"]
    assert name.startswith("individual/") and name.endswith(".png")
    target = kit / name
    add(target, name)
    # Only materialize new exports. Never overwrite a hand-edited local PNG.
    local = root / "artwork" / name
    if not local.exists():
        local.parent.mkdir(parents=True, exist_ok=True)
        with local.open("xb") as output:
            output.write(entries[name])
    if local.read_bytes() != entries[name]:
        raise ValueError("Local PNG differs from the new export: " + name)
    assert entries[name][:8] == b"\x89PNG\r\n\x1a\n"
    w, h = struct.unpack(">II", entries[name][16:24])
    kind = Path(sheet).stem
    if kind in {"fleet", "cargo"}:
        assert entries[name][25] == 6, "expected an alpha channel"
    assert (w, h) == {
        "waters": (1536, 1024),
        "fleet": (210, 210),
        "cargo": (210, 210),
        "scenarios": (480, 320),
        "exploration": (336, 336),
        "outposts": (480, 320),
    }[kind]
    sheets.setdefault(sheet, []).append(slot)
assert len(sheets) == 14
for name, indexes in sheets.items():
    file = art / name
    assert sorted(indexes) == list(range(len(indexes)))
    assert (kit / file).read_bytes() == (root / file).read_bytes(), name
    add(root / file, file.as_posix())
assert sum(k.startswith("artwork/source/") for k in entries) == 12
assert set(sheets) == {p.relative_to(root / art).as_posix() for p in (root / art).rglob("*.webp")}
print(
    len(slots),
    "individual PNGs;",
    len(sheets),
    "WebP atlases, total bytes:",
    sum(len(v) for k, v in entries.items() if k.endswith(".webp")),
)
entries["SHA256SUMS.txt"] = "".join(
    hashlib.sha256(v).hexdigest() + "  " + k + "\n" for k, v in sorted(entries.items())
).encode("utf-8")
dest = root / "build/candidate/CatanStudio-Art-2.3.0.zip"
dest.parent.mkdir(exist_ok=True)
with zipfile.ZipFile(dest, "w") as z:
    for name, data in sorted(entries.items()):
        info = zipfile.ZipInfo(name)
        info.compress_type = (
            zipfile.ZIP_STORED if name.endswith((".webp", ".png")) else zipfile.ZIP_DEFLATED
        )
        z.writestr(info, data)
with zipfile.ZipFile(dest) as z:
    assert not z.testzip() and len(z.namelist()) == len(entries)
    for line in z.read("SHA256SUMS.txt").decode().splitlines():
        digest, name = line.split("  ")
        assert hashlib.sha256(z.read(name)).hexdigest() == digest
print(
    "Verified",
    len(entries),
    "files",
    dest.stat().st_size,
    hashlib.sha256(dest.read_bytes()).hexdigest(),
)
