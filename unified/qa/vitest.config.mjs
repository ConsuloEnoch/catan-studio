import path from "node:path";
import { config, root, base } from "../tools/web-source.mjs";
export default {
  ...config,
  cacheDir: path.join(base, "build/vitest-cache"),
  server: { fs: { allow: [root, base] } },
  test: {
    fsModuleCache: false,
    environment: "jsdom",
    setupFiles: [path.join(root, "vitest.setup.ts")],
    maxWorkers: 2,
    include: ["src/**/*.test.{tsx,ts}"],
    testTimeout: 15000,
    hookTimeout: 15000,
  },
};
