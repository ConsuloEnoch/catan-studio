// Type-check the same source substitutions Vite loads without modifying the original checkout.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
const base = fileURLToPath(new URL("../", import.meta.url));
const web = path.resolve(base, "../web");
const ts = createRequire(path.join(web, "package.json"))("typescript");
const config = ts.readConfigFile(path.join(web, "tsconfig.json"), ts.sys.readFile);
const input = ts.parseJsonConfigFileContent(config.config, ts.sys, web, {
  noEmit: true,
  baseUrl: web,
  allowJs: true,
  lib: ["lib.es2022.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"],
  paths: {
    "@classic/*": ["src/*"],
    "@table/*": [path.join(base, "client/table/*")],
    "virtual:studio-gesture": [path.join(base, "tools/mobile/camera.js")],
    react: ["node_modules/@types/react/index.d.ts"],
    "react/*": ["node_modules/@types/react/*"],
    "react-dom": ["node_modules/@types/react-dom/index.d.ts"],
    "react-dom/*": ["node_modules/@types/react-dom/*"],
    "@mui/*": ["node_modules/@mui/*"],
  },
});
const host = ts.createCompilerHost(input.options);
const read = host.readFile.bind(host);
host.getCurrentDirectory = () => web;
host.readFile = (file) => {
  const rel = path.relative(path.join(web, "src"), file);
  if (!rel.startsWith("..") && !path.isAbsolute(rel)) {
    const local = path.join(base, "client/classic", rel);
    if (fs.existsSync(local)) return read(local);
  }
  return read(file);
};
const program = ts.createProgram(
  [...input.fileNames, path.join(base, "client/table/Voyage.tsx")],
  input.options,
  host,
);
const errors = ts.getPreEmitDiagnostics(program);
if (errors.length) {
  console.log(ts.formatDiagnostics(errors, host));
  process.exitCode = 1;
} else console.log("TypeScript OK", program.getRootFileNames().length, "source files");
