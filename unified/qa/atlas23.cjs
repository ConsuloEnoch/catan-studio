/** Live selection, all maps and theme-specific bitmap decoding. */
const { chromium } = require("playwright");
const { root, call, out } = require("./mobile.cjs");
const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path");
async function main() {
  const b = await chromium.launch({ headless: true, channel: "chrome" });
  const errors = [],
    entries = [];
  const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
  try {
    p.on("pageerror", (e) => errors.push(e.message));
    p.on("response", (r) => {
      if (r.status() >= 400) errors.push([r.status(), r.url().split("?")[0]]);
    });
    p.setDefaultTimeout(10000);
    const info = await call("/sea/api/info");
    await p.goto(root + "/sea/");
    await p.waitForSelector(".chart-panel .map-svg");
    for (const theme of ["mucha", "minimal", "futurism"]) {
      await p.locator('[data-do="theme"]').click();
      await p.locator('[data-do="set-theme"][data-value="' + theme + '"]').click();
      await p.waitForSelector('html[data-theme="' + theme + '"]');
      for (const key of Object.keys(info.scenes)) {
        await p.locator('[data-do="picker"]').click();
        await p.locator('[data-do="scene"][data-value="' + key + '"]').click();
        await p.waitForSelector('.chart-top .voyage-print[data-illustration="' + key + '"]');
        for (const [size, ports] of [
          ["small", 7],
          ["medium", 9],
          ["large", 11],
        ]) {
          await p.locator('[data-do="scale"][data-value="' + size + '"]').click();
          await p.waitForFunction(
            (n) => document.querySelectorAll(".preview-chart .port").length === n,
            ports,
          );
          const data = await p.evaluate(async () => {
            const svg = document.querySelector(".preview-chart .map-svg");
            const sources = Array.from(svg.querySelectorAll("defs image"), (i) =>
              i.getAttribute("href"),
            );
            const due = [
              ...sources,
              ...[".chart-panel", ".chart-top .voyage-print"].map((sel) =>
                getComputedStyle(document.querySelector(sel)).backgroundImage.slice(5, -2),
              ),
            ];
            await Promise.all(
              due.map((url) => {
                const i = new Image();
                i.src = url;
                return i.decode();
              }),
            );
            const missing = [...svg.querySelectorAll("use")].filter(
              (e) => !svg.querySelector(e.getAttribute("href")),
            );
            const bb = svg.getBoundingClientRect();
            const nodes = [
              ...svg.querySelectorAll(
                ".port-face,.number .outer,.fort-mark>circle,.prize .medal-setting,.weaver .village-die",
              ),
            ];
            const outside = nodes
              .map((t) => t.getBoundingClientRect())
              .filter(
                (t) =>
                  t.left < bb.left - 0.5 ||
                  t.top < bb.top - 0.5 ||
                  t.right > bb.right + 0.5 ||
                  t.bottom > bb.bottom + 0.5,
              );
            return {
              missing: missing.length,
              outside: outside.length,
              land: svg.querySelectorAll(".land").length,
              forts: svg.querySelectorAll(".fort-mark").length,
              gold: svg.querySelectorAll(".goldtile").length,
              villages: svg.querySelectorAll(".weaver").length,
              gifts: svg.querySelectorAll(".prize").length,
              landscapes: Array.from(
                svg.querySelectorAll("[data-landscape]"),
                (el) => el.dataset.landscape,
              ).sort(),
              hidden: svg.querySelectorAll(".mist-cell").length,
              art: svg.querySelector("#fleet").getAttribute("href"),
              ratio: svg.querySelectorAll(".port text").length,
            };
          });
          entries.push({ key, theme, size, ...data });
          assert.ok(data.land > 0 && data.ratio === ports && data.art.includes("/" + theme + "/"));
          assert.equal(data.missing, 0);
          assert.equal(data.outside, 0);
          assert.equal(data.forts, key === "SC_PIRI" ? 4 : 0);
          assert.equal(data.villages > 0, key === "SC_CLVI");
          assert.equal(data.gifts > 0, key === "SC_FTRI");
          assert.equal(data.hidden > 0, key === "SC_FOG");
          const slots = {
            SC_PIRI: ["2", "6", "7", "8"],
            SC_CLVI: ["1", "4"],
            SC_FTRI: ["0", "3", "beach"],
            SC_TTD: ["5"],
            SC_FOG: ["fog"],
          };
          assert.deepEqual(data.landscapes, slots[key] || []);
        }
      }
      console.log(theme, entries.length, "charts cumulative");
    }
    await p.locator("[data-do=rules]").first().click();
    await p.locator(".chart-legend summary").click();
    assert.equal(await p.locator(".legend-cargo .nautical-icon").count(), 5);
    await p.waitForTimeout(290);
    await p.screenshot({ path: path.join(out, "key.png") });
    await p.locator("#modal [data-do=dismiss]").click();
    assert.equal(entries.length, 81);
    // Test a fog reveal and occupation of the same cell by a port and the pirate.
    const edgeCases = await p.evaluate(async () => {
      const { boardSvg } = await import("/sea/assets/chart.js");
      const b = await fetch("/sea/api/charts/SC_FOG?size=large").then((r) => r.json());
      const makeSvg = (g) => {
        const t = document.createElement("template");
        t.innerHTML = boardSvg(b, g);
        return t.content;
      };
      const t = b.tiles.findIndex((tile) => tile.kind === "fog");
      const raw = makeSvg(null);
      const shown = makeSvg({
        quest: { revealed: { [t]: ["wood", 6, 3] } },
        links: [],
        houses: [],
        players: [],
        robber: -1,
        pirate: b.ports[0].tile,
      });
      const frame = (tree) =>
        tree.querySelector(".island-painting > g > g")?.getAttribute("transform");
      const icon = shown.querySelector(".corsair [data-pawn=pirate]");
      return {
        hiddenAfter: shown.querySelectorAll(".mist-cell").length,
        hiddenBefore: raw.querySelectorAll(".mist-cell").length,
        sameFrame: frame(raw) === frame(shown),
        visible: !!shown.querySelector('.land[data-hex="' + t + '"]'),
        unblocked: icon.dataset.offset !== "0,0",
        harbor: !!shown.querySelector(".port"),
      };
    });
    console.log("edge cases", edgeCases);
    assert.equal(edgeCases.hiddenBefore - edgeCases.hiddenAfter, 1);
    assert.ok(edgeCases.sameFrame && edgeCases.visible && edgeCases.unblocked && edgeCases.harbor);
    assert.deepEqual(errors, []);
    fs.writeFileSync(
      path.join(out, "charts.json"),
      JSON.stringify({ entries, edgeCases, errors }, null, 2),
    );
  } catch (e) {
    await p.screenshot({ path: path.join(out, "error.png") });
    console.log(entries.at(-1), errors);
    throw e;
  } finally {
    await b.close();
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
