// Regenerate the sea client from the existing Vite manifest. Also useful
// for art iteration without rebuilding the unchanged React entry points.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { base, client, root } from "./web-source.mjs";

export function stageSea() {
  const out = path.join(base, "build/app/classic/web");
  const sea = path.join(base, "build/app/voyage/static");
  const manifest = JSON.parse(fs.readFileSync(path.join(out, ".vite/manifest.json"), "utf8"));
  const entry = Object.values(manifest).find((m) => m.isEntry && m.name === "voyage");
  if (!entry) throw Error("Missing shared table entry");
  const styles = new Set();
  const seen = new Set();
  function addStyles(chunk) {
    if (seen.has(chunk)) return;
    seen.add(chunk);
    for (const name of chunk.imports ?? []) addStyles(manifest[name]);
    for (const css of chunk.css ?? []) styles.add(css);
  }
  addStyles(entry);
  const links = [...styles].map((f) => '<link rel="stylesheet" href="/' + f + '">').join("\n");
  for (const f of fs.readdirSync(path.join(client, "sea"))) {
    if (!/\.(css|html|js)$/.test(f)) continue;
    const source = fs
      .readFileSync(path.join(client, "sea", f), "utf8")
      .replaceAll('"#table"', '"/' + entry.file + '"')
      .replace("</head>", links + "</head>");
    fs.writeFileSync(path.join(sea, f), source);
  }
  for (const f of ["camera.js", "viewport.js"])
    fs.copyFileSync(path.join(base, "tools/mobile", f), path.join(sea, f));
  // Keep one source of truth for original artwork across both renderers.
  for (const theme of ["mucha", "minimal", "futurism"]) {
    for (const atlas of ["pieces", "cards", "terrain", "sea"]) {
      const rel = path.join("art", theme, atlas + ".webp");
      fs.copyFileSync(path.join(root, "src/assets", rel), path.join(sea, rel));
    }
  }

  const sourceArt = path.join(client, "sea/art/naval-23");
  const dest = path.join(sea, "art/naval-23");
  for (const rel of fs.readdirSync(sourceArt, { recursive: true })) {
    if (!rel.endsWith(".webp")) continue;
    fs.mkdirSync(path.dirname(path.join(dest, rel)), { recursive: true });
    fs.copyFileSync(path.join(sourceArt, rel), path.join(dest, rel));
  }
  console.log("Linked maritime assets with", entry.file);
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) stageSea();
