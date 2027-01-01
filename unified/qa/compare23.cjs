// Save unmodified in-game PNGs. The Python harness checks that both versions have the same state.
const { chromium } = require("playwright");
const fs = require("node:fs"),
  path = require("node:path"),
  assert = require("node:assert/strict");
const { root, out } = require("./mobile.cjs");
const fixtures = JSON.parse(
  fs.readFileSync(process.env.ART_FIXTURES || "build/qa/art-rooms.json", "utf8"),
);
const label = process.argv[4];
assert.ok(["before", "after"].includes(label));
const samples = [
  ...Object.keys(fixtures).flatMap((id) =>
    ["mucha", "futurism", "minimal"].map((skin) => [id.slice(3).toLowerCase() + "-" + skin, id, skin]),
  ),
  ["wonders", "SC_WOND", "mucha", "mission"],
  ["picker", null, "mucha", "picker"],
];
async function main() {
  const b = await chromium.launch({ headless: true, channel: "chrome" });
  const issues = [];
  const results = {};
  try {
    for (const [name, scene, theme, category] of samples) {
      const page = await b.newPage({ viewport: { width: 1792, height: 1052 }, deviceScaleFactor: 1 });
      try {
        const f = fixtures[scene];
        await page.addInitScript(
          ({ f, theme }) => {
            if (f) localStorage.setItem(f.storage, f.token);
            localStorage.setItem("catan-studio.board-theme", theme);
          },
          { f, theme },
        );
        page.on("pageerror", (e) => issues.push([name, e.message]));
        page.on("response", (r) => {
          if (r.status() >= 400) issues.push([name, r.status(), r.url().split("?")[0]]);
        });
        page.setDefaultTimeout(10000);
        await page.goto(root + (f ? f.route : "/sea/"));
        await page.waitForSelector((f ? ".play-map" : ".preview-chart") + " .map-svg");
        assert.equal(await page.locator("html").getAttribute("data-theme"), theme);
        if (f) {
          await page.waitForSelector(".edge-piece .ship-model");
          assert.equal(await page.locator(".edge-piece .ship-model").count(), f.ships);
        }
        let capture = page.locator(".play-map");
        if (category) {
          await page.locator(category === "picker" ? "[data-do=picker]" : ".mission-bar").click();
          capture = page.locator("#modal[open]");
          await capture.waitFor({ state: "visible" });
        }
        await page.evaluate(async () => {
          await document.fonts.ready;
          const sources = Array.from(document.querySelectorAll("svg defs image"), (el) =>
            el.getAttribute("href"),
          ).filter(Boolean);
          await Promise.all(
            sources.map((src) => {
              const i = new Image();
              i.src = src;
              return i.decode();
            }),
          );
        });
        await page.waitForTimeout(550);
        const png = await capture.screenshot({
          type: "png",
          animations: "disabled",
          scale: "css",
          path: path.join(out, name + "-" + label + ".png"),
        });
        const dims = [png.readUInt32BE(16), png.readUInt32BE(20)];
        results[name] = dims;
        console.log(label, name, dims.join("x"));
      } finally {
        await page.close();
      }
    }
    assert.deepEqual(issues, []);
    fs.writeFileSync(path.join(out, label + ".json"), JSON.stringify(results, null, 2));
    if (label === "after") {
      const old = JSON.parse(fs.readFileSync(path.join(out, "before.json")));
      for (const [name, , , category] of samples)
        if (!category) assert.deepEqual(results[name], old[name], name);
    }
  } finally {
    await b.close();
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
