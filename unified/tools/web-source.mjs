import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
export const base = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const root = path.resolve(base, "../web");
export const client = path.join(base, "client");
const at = (p) => p.replaceAll("\\", "/");
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const sources = at(path.join(root, "src")) + "/";

export const config = {
  root,
  configFile: false,
  envDir: false,
  cacheDir: path.join(base, "build/vite-cache"),
  logLevel: "warn",
  esbuild: { jsx: "automatic" },
  resolve: {
    alias: {
      "@classic": at(path.join(root, "src")),
      "@table": at(path.join(client, "table")),
      "virtual:studio-gesture": at(path.join(base, "tools/mobile/camera.js")),
    },
    dedupe: Object.keys(pkg.dependencies),
  },
  plugins: [
    {
      name: "studio-source",
      enforce: "pre",
      load(id) {
        const source = at(id).split("?")[0];
        if (!source.startsWith(sources)) return;
        const file = path.join(client, "classic", source.slice(sources.length));
        if (fs.existsSync(file) && fs.statSync(file).isFile()) return fs.readFileSync(file, "utf8");
      },
    },
  ],
};
