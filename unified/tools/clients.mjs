// The two rule adapters use one Vite module graph. Both clients import the
// exact same React components, table sounds, cards, dialogs and action effects.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { base, client, config, root } from "./web-source.mjs";
const app = path.join(base, "build/app");
const out = path.join(app, "classic/web");
import { stageSea } from "./stage-sea.mjs";
const { build } = await import(pathToFileURL(path.join(root, "node_modules/vite/dist/node/index.js")));
await build({
  ...config,
  build: {
    outDir: out,
    emptyOutDir: false,
    sourcemap: false,
    manifest: true,
    chunkSizeWarningLimit: 1300,
    rollupOptions: {
      input: { index: path.join(root, "index.html"), voyage: path.join(client, "table/Voyage.tsx") },
      preserveEntrySignatures: "strict",
      onwarn(warn, report) {
        if (warn.code !== "MODULE_LEVEL_DIRECTIVE") report(warn);
      },
    },
  },
});

const index = path.join(out, "index.html");
const studio =
  '<link rel="stylesheet" href="/studio/ui.css"><script type="module" src="/studio/ui.js"></script>';
fs.writeFileSync(index, fs.readFileSync(index, "utf8").replace("</head>", studio + "</head>"));
stageSea();
