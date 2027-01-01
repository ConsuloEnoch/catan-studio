// Optional authoring step. The game and the normal build only read the packed
// WebP files. This step keeps each source PNG intact and puts every sprite
// into a standard cell, with padding around the nontransparent silhouette.
const fs = require("node:fs");
const path = require("node:path");
const sharp = require("sharp");
const assert = require("node:assert/strict");
const root = path.resolve(__dirname, "..");
const source = (name) => path.join(root, "artwork", "source", name + ".png");
const exportKit = process.argv.includes("--individual");
const kit = path.join(root, "build", "art-kit-23");
const out = path.join(exportKit ? kit : root, "client/sea/art/naval-23");
const manifest = [];
const fleet = [
  "red",
  "blue",
  "orange",
  "white",
  "pirate",
  "anchor",
  "fort",
  "weaver",
  "gold",
  "cloth",
  "chest",
  "oasis",
];
const cargo = [
  "wood",
  "clay",
  "wool",
  "grain",
  "ore",
  "medal",
  "frigate",
  "lighthouse",
  "aqueduct",
  "bridge",
  "academy",
  "shipyard",
];
const scenarios = [
  "SC_NSHO",
  "SC_4ISL",
  "SC_FOG",
  "SC_TTD",
  "SC_FTRI",
  "SC_CLVI",
  "SC_PIRI",
  "SC_WOND",
  "SC_NEW",
];
function individual(name, filename, slot, buffer) {
  if (!exportKit) return;
  const file = "individual/" + name + "/" + filename + ".png";
  const dest = path.join(kit, file);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, buffer);
  manifest.push({ file, sheet: name + ".webp", slot });
}
const themes = ["mucha", "futurism", "minimal"];
const alpha = { r: 0, g: 0, b: 0, alpha: 0 };
async function write(pipe, name, quality) {
  const target = path.join(out, name + ".webp");
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const meta = await pipe
    .webp({ quality, alphaQuality: 100, effort: 6, smartSubsample: true })
    .toFile(target);
  console.log(name, meta.width, meta.height, meta.size);
}
async function sprites(file, name) {
  const input = source(file);
  const { data, info } = await sharp(input).raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([info.width, info.height, info.channels], [1448, 1086, 4], file);
  const cell = 224,
    padding = 7;
  const layers = [];
  for (let row = 0; row < 3; row++) {
    // The shipyard's crane and lower slip protrude into the nominal margin
    // of cell 10. Cut at the actual transparent gutter.
    const cuts = [0, 362, 724, file === "cargo-wonders" && row === 2 ? 1070 : 1086, 1448];
    for (let col = 0; col < 4; col++) {
      let x0 = 1448,
        x1 = 0,
        y0 = 1086,
        y1 = 0;
      for (let y = row * 362; y < (row + 1) * 362; y++)
        for (let x = cuts[col]; x < cuts[col + 1]; x++) {
          if (data[4 * (1448 * y + x) + 3] < 16) continue;
          x0 = Math.min(x0, x);
          y0 = Math.min(y0, y);
          x1 = Math.max(x1, x);
          y1 = Math.max(y1, y);
        }
      assert.ok(
        x0 > cuts[col] && x1 < cuts[col + 1] - 1 && y0 > row * 362 && y1 < (row + 1) * 362 - 1,
        file + " cell " + (row * 4 + col) + " touches an edge",
      );
      assert.ok(x1 - x0 > 190 && y1 - y0 > 180);
      const packed = await sharp(input)
        .extract({ left: x0 - 1, top: y0 - 1, width: x1 - x0 + 3, height: y1 - y0 + 3 })
        .resize(cell - 2 * padding, cell - 2 * padding, { fit: "contain", background: alpha })
        .png()
        .toBuffer();
      const slot = row * 4 + col;
      individual(name, (name === "cargo" ? cargo : fleet)[slot], slot, packed);
      layers.push({ input: packed, left: col * cell + padding, top: row * cell + padding });
    }
  }
  await write(
    sharp({ create: { width: 4 * cell, height: 3 * cell, channels: 4, background: alpha } }).composite(
      layers,
    ),
    name,
    92,
  );
}
// Each painted sheet has three rows of three full-bleed landscapes.
// The seven-pixel horizontal inset avoids a seam between neighboring cells.
async function panel(file, row, col) {
  return sharp(source(file))
    .extract({ left: col * 512 + 7, top: Math.round((row * 1024) / 3) + 5, width: 498, height: 332 })
    .resize(480, 320)
    .png()
    .toBuffer();
}
const islandSheets = [
  ["outposts", "palms", "indigo", "headland"],
  ["hinterlands", "waterfall", "terraces", "dunes"],
  ["headlands", "arch", "basalt", "grotto"],
];
async function pack() {
  for (const name of [...islandSheets.map((sheet) => sheet[0]), "scenarios"]) {
    const { width, height } = await sharp(source(name)).metadata();
    assert.deepEqual([width, height], [1536, 1024], name);
  }
  for (const [row, theme] of themes.entries()) {
    await sprites("fleet-" + theme, theme + "/fleet");
    await write(sharp(source("ocean-" + theme)), theme + "/waters", theme === "minimal" ? 89 : 86);
    if (exportKit)
      individual(theme + "/waters", "ocean", 0, fs.readFileSync(source("ocean-" + theme)));
    // Keep a full square for every orientation of the hexagonal clipping mask.
    const layers = [];
    for (let col = 0; col < 3; col++) {
      const input = await sharp(source("terrain-extra"))
        .extract({ left: 418 * col + 4, top: 418 * row + 4, width: 410, height: 410 })
        .resize(336, 336)
        .png()
        .toBuffer();
      individual(theme + "/exploration", ["gold-mine", "fog", "beach"][col], col, input);
      layers.push({ left: 336 * col, top: 0, input });
    }
    await write(
      sharp({ create: { width: 1008, height: 336, channels: 3, background: "#182938" } }).composite(
        layers,
      ),
      theme + "/exploration",
      89,
    );
    const islands = [];
    for (const [band, [sheet, ...names]] of islandSheets.entries()) {
      for (const [col, name] of names.entries()) {
        const input = await panel(sheet, row, col);
        individual(theme + "/outposts", name, band * 3 + col, input);
        islands.push({ left: 480 * col, top: 320 * band, input });
      }
    }
    await write(
      sharp({ create: { width: 1440, height: 960, channels: 3, background: "#182938" } }).composite(
        islands,
      ),
      theme + "/outposts",
      86,
    );
  }
  await sprites("cargo-wonders", "cargo");
  const chapters = [];
  for (let row = 0; row < 3; row++)
    for (let col = 0; col < 3; col++) {
      const input = await panel("scenarios", row, col);
      const slot = row * 3 + col;
      individual("scenarios", scenarios[slot], slot, input);
      chapters.push({ left: 480 * col, top: 320 * row, input });
    }
  await write(
    sharp({ create: { width: 1440, height: 960, channels: 3, background: "#132535" } }).composite(
      chapters,
    ),
    "scenarios",
    88,
  );
  if (exportKit) {
    assert.equal(new Set(manifest.map((row) => row.file)).size, 96);
    fs.writeFileSync(path.join(kit, "index.json"), JSON.stringify(manifest, null, 2) + "\n");
  }
}
pack().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
