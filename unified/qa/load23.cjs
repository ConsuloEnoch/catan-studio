// Compare a fresh home page and first outpost selection in a clean Chrome profile.
const { chromium } = require("playwright");
const { root, out } = require("./mobile.cjs");
const path = require("node:path"),
  fs = require("node:fs"),
  assert = require("node:assert/strict");
async function main() {
  const b = await chromium.launch({ channel: "chrome" });
  const kind = process.argv[4] || "release",
    errors = [];
  const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
  p.on("pageerror", (e) => errors.push(e.message));
  p.on("response", (r) => {
    if (r.status() >= 400) errors.push(r.url());
  });
  const stats = () =>
    p.evaluate(() => {
      const images = performance
        .getEntriesByType("resource")
        .filter((x) => x.name.endsWith(".webp"))
        .map((x) => ({
          file: new URL(x.name).pathname,
          bytes: x.encodedBodySize,
          start: Math.round(x.startTime),
        }));
      return { images, bytes: images.reduce((sum, row) => sum + row.bytes, 0) };
    });
  try {
    await p.goto(root + "/sea/");
    await p.waitForSelector(".preview-chart .map-svg");
    await p.waitForLoadState("networkidle");
    const home = await stats();
    await p.locator("[data-do=picker]").click();
    await p.waitForSelector(".voyage-option");
    await p.waitForTimeout(700);
    const picker = await stats();
    await p.locator("[data-do=scene][data-value=SC_PIRI]").click();
    await p.waitForSelector(
      kind === "previous" ? ".preview-chart .port" : ".preview-chart .island-painting",
    );
    await p.waitForLoadState("networkidle");
    const chart = await stats();
    assert.deepEqual(errors, []);
    if (kind === "release") {
      assert.equal(
        await p
          .locator(".preview-chart #pieces,.preview-chart #cards,.preview-chart #exploration")
          .count(),
        0,
      );
      assert.ok(!home.images.some((r) => r.file.endsWith("outposts.webp")));
      assert.equal(picker.images.filter((r) => r.file.endsWith("outposts.webp")).length, 1);
      assert.equal(
        chart.images.filter((r) => r.file.endsWith("outposts.webp") && r.bytes > 0).length,
        1,
      );
      assert.equal(await p.locator(".preview-chart .island-painting rect").count(), 4);
    }
    console.log(
      kind,
      home.bytes,
      picker.bytes,
      chart.bytes,
      home.images.map((i) => i.file),
    );
    fs.writeFileSync(path.join(out, kind + ".json"), JSON.stringify({ home, picker, chart }, null, 2));
  } finally {
    await b.close();
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
