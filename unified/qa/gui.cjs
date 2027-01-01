const { chromium } = require("playwright");
const fs = require("node:fs"),
  path = require("node:path"),
  assert = require("node:assert/strict");
const port = Number(process.argv[2] || 15470);
const base = "http://127.0.0.1:" + port;
const out = path.resolve(__dirname, "../build/qa", process.argv[3] || "ui");
const fixture = path.resolve(__dirname, "../build/qa", process.argv[4] || "legacy");
fs.mkdirSync(out, { recursive: true });
let b, p;
let errors = [];
async function shot(name, width = 1440, height = 900) {
  await p.setViewportSize({ width, height });
  await p.waitForTimeout(360);
  await p.screenshot({ path: path.join(out, name + ".png"), animations: "disabled" });
  const dim = await p.evaluate(() => ({
    over: document.documentElement.scrollWidth - innerWidth,
    tabs: [...document.querySelectorAll("studio-nav a,studio-nav button")].map((x) => {
      let r = x.getBoundingClientRect();
      return [r.left, r.right];
    }),
    open: document.querySelector("#studio-pane")?.open,
    body:
      document.querySelector("#studio-pane .u-body")?.scrollWidth -
      document.querySelector("#studio-pane .u-body")?.clientWidth,
  }));
  assert.ok(
    dim.over <= 1 &&
      dim.tabs.every(([a, z]) => a >= 0 && z <= width + 1) &&
      (!dim.open || dim.body <= 1),
    name + " " + JSON.stringify(dim),
  );
}
const click = (sel) => p.locator(sel).first().click();
const wait = (sel) => p.waitForSelector(sel);
const modal = (k) => click('#studio-pane [data-u="' + k + '"]');
async function run() {
  b = await chromium.launch({ channel: "chrome", headless: true });
  p = await b.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  p.setDefaultTimeout(10000);
  p.on("pageerror", (e) => errors.push(e.message));
  p.on("response", (r) => {
    if (r.status() >= 400) errors.push(r.url().split("?")[0] + " " + r.status());
  });
  await p.goto(base);
  await wait("studio-nav [data-studio-library]");
  await shot("classic");
  await shot("classic-390", 390, 844);
  await shot("classic-320", 320, 680);
  await click("studio-nav [data-studio-connect]");
  await shot("network-375", 375, 812);
  await shot("network");
  await modal("close");
  await click("studio-nav [data-studio-library]");
  await wait(".u-top");
  await shot("library");
  await shot("library-390", 390, 844);
  await modal("picker");
  await shot("import");
  await shot("import-320", 320, 680);
  for (const f of ["games.sqlite", "voyage.sqlite3"]) {
    await p.setInputFiles("#legacy-db", path.join(fixture, f));
    await wait('[data-u="commit"]');
    await shot(f + "-preview", 390, 844);
    await shot(f + "-preview-wide");
    const count = await p.locator('input[name="choose"]:checked').count();
    if (count) {
      await modal("all");
      assert.ok(await p.isDisabled('[data-u="commit"]'));
      await modal("all");
      await modal("commit");
      await wait("#game-list");
      assert.ok((await p.innerText(".u-feedback")).includes("已导入"));
      console.log(f, count, "imported");
      await modal("picker");
    } else {
      assert.ok(await p.isDisabled('[data-u="commit"]'));
      console.log(f, "duplicate import blocked");
      await modal("picker");
    }
  }
  await modal("library");
  await wait("#game-list .u-row");
  await shot("imported");
  await modal("close");
  await p.waitForTimeout(600);
  await click("studio-nav [data-edition=sea]");
  await wait("#start-btn");
  await wait("studio-nav [data-studio-library]");
  await shot("sea");
  await shot("sea-375", 375, 812);
  await shot("sea-320", 320, 680);
  await click('[data-do="picker"]');
  await click('[data-value="SC_WOND"]');
  await click('[data-value="large"]');
  await click('studio-nav [data-edition="classic"]');
  await wait(".home-page");
  await click('studio-nav [data-edition="sea"]');
  await wait(".chart-top h1");
  assert.equal(await p.innerText(".chart-top h1"), "海上奇观");
  assert.equal(await p.getAttribute('[data-value="large"]', "aria-pressed"), "true");
  await click("studio-nav [data-studio-library]");
  await wait("#game-list .u-row");
  await modal("filter");
  await click('#game-list .u-row:has-text("海上奇观"):has-text("可复盘") [data-u=play]');
  await wait(".result");
  await shot("import-result");
  await click(".result [data-do=review]");
  await wait("#scrub");
  await shot("import-replay");
  await p.goto(base);
  await click("studio-nav [data-studio-library]");
  await click('#studio-pane [data-key="game"]');
  await modal("play");
  await p.waitForURL(/\/games\//);
  await p.waitForTimeout(1900);
  await shot("import-classic-game");
  assert.ok((await p.locator(".game-screen").count()) > 0);
  assert.deepEqual(errors, []);
  console.log(
    "PASS responsive lobbies, network dialog, save selection, both engines and historical replay",
  );
}
run()
  .catch(async (e) => {
    console.log(e.stack?.slice(0, 470), errors.slice(-6));
    if (p) await p.screenshot({ path: path.join(out, "failure.png") }).catch(() => {});
    process.exitCode = 1;
  })
  .finally(() => b?.close());
