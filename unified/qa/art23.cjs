// Inspect the final page in a browser using only loopback QA game credentials.
const fs = require("node:fs"),
  path = require("node:path"),
  assert = require("node:assert/strict");
const { chromium, webkit } = require("playwright");
const { call, root, delay, out } = require("./mobile.cjs");
const fixtures = JSON.parse(
  fs.readFileSync(process.env.ART_FIXTURES || "build/qa/art-rooms.json", "utf-8"),
);
const small = ["SC_WOND", "SC_CLVI", "SC_FTRI", "SC_PIRI", "SC_TTD"];
const quick = process.argv[4] === "quick";
const engine = process.env.TEST_WEBKIT === "1" ? "webkit" : "chrome";
const issues = [],
  results = [];
let browser, page;
async function capture(name, w, h, boards = false) {
  const p = page;
  await p.setViewportSize({ width: w, height: h });
  await delay(280);
  const metrics = await p.evaluate(() => {
    const bounds = (el) => el.getBoundingClientRect();
    const visible = (el) => el.clientWidth > 0 || bounds(el).width > 0;
    const top = document.querySelector(".play-map,.preview-chart");
    const body = bounds(top);
    const canvas = document.querySelector(".map-svg");
    const unit = canvas?.getScreenCTM()?.a;
    const flow = [
      ...document.querySelectorAll(
        ".chart-top,.chart-bottom,.voyage-list,.voyage-option,.theme-picks,.mission-bar,.project,.gift-list,.with-figure,.topbar,.game-topline,.action-row,.hand-strip,.modalbody,.setup,.winner",
      ),
    ]
      .filter(visible)
      .filter((el) => el.scrollWidth > el.clientWidth + 2)
      .map((el) => [el.className, el.scrollWidth - el.clientWidth]);
    const view = [
      ...document.querySelectorAll(
        ".port-face,.fort-mark,.weaver .village-die,.prize .medal-setting,.number .outer,.mist-rim",
      ),
    ].map(bounds);
    const cropped = view.filter(
      (r) =>
        r.x < body.x - 1 || r.right > body.right + 1 || r.y < body.y - 1 || r.bottom > body.bottom + 1,
    ).length;
    const ports = [...document.querySelectorAll(".port-face")].map(bounds);
    const overlap = ports.flatMap((a, i) =>
      ports
        .slice(i + 1)
        .filter(
          (b) =>
            Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 &&
            Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1,
        ),
    ).length;
    // The uncut SVG bounding box contains the entire bitmap atlas. Project
    // the sprite's viewBox corners to measure the actual displayed cell.
    const spriteBox = (node) => {
      if (node.localName !== "svg") return bounds(node);
      const m = node.getScreenCTM(),
        v = node.viewBox.baseVal;
      const a = new DOMPoint(v.x, v.y).matrixTransform(m);
      const z = new DOMPoint(v.x + v.width, v.y + v.height).matrixTransform(m);
      return { x: a.x, y: a.y, right: z.x, bottom: z.y };
    };
    const tokens = [
      ...document.querySelectorAll(
        ".vessel-body svg,.house-model svg,.prize .medal-setting,.fort-mark>circle,.weaver .village-die,.raider-body svg",
      ),
    ].map(spriteBox);
    const obstructed = ports.filter((a) =>
      tokens.some(
        (b) =>
          Math.min(a.right, b.right) - Math.max(a.x, b.x) > unit &&
          Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y) > unit,
      ),
    ).length;
    return {
      obstructed,
      page: document.documentElement.scrollWidth - innerWidth,
      flow,
      overlap,
      cropped,
      scale: Number(unit?.toFixed(3)),
      hex: Math.round(93.53 * unit),
      portWidth: Math.round(ports[0]?.width),
      consoleSize: [Math.round(body.width), Math.round(body.height)],
    };
  });
  results.push({ name, w, h, ...metrics });
  if (
    metrics.page > 1 ||
    metrics.flow.length ||
    metrics.overlap ||
    (boards && (metrics.cropped || metrics.obstructed))
  )
    issues.push({ name, ...metrics });
  await p.screenshot({ path: path.join(out, name + ".png"), scale: "css", animations: "disabled" });
}
async function scene(id) {
  const p = page,
    f = fixtures[id];
  await p.goto(root + f.route);
  await p.waitForSelector("#desk-seats .sea-seat");
  await p.waitForSelector(".play-map .map-svg");
  assert.equal(await p.locator(".map-svg .port").count(), f.ports);
  assert.equal(await p.locator(".edge-piece .ship-model").count(), f.ships);
  assert.equal(await p.locator("#desk-seats .sea-seat").count(), f.count);
  assert.equal(await p.locator(".mist-cell").count(), f.tags ?? 0);
  assert.equal(await p.locator(".fort-mark").count(), id === "SC_PIRI" ? f.count : 0);
  const k = id.slice(3).toLowerCase();
  await capture(k, 1440, 900, true);
  if (small.includes(id)) {
    await p.locator(".mission-bar").click();
    await p.waitForSelector("#modal[open] .mission-doc");
    if (id === "SC_WOND") assert.equal(await p.locator(".project>.cargo-icon").count(), 5);
    await capture(k + "-details", 1440, 900);
    await capture(k + "-details-320", 320, 680);
    await p.locator('#modal [data-do="dismiss"]').click();
  }
  await capture(k + "-390", 390, 844, true);
  if (!quick) await capture(k + "-844", 844, 390, true);
}
async function main() {
  browser = await (engine === "webkit"
    ? webkit.launch({ headless: true })
    : chromium.launch({ channel: "chrome", headless: true }));
  page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const p = page;
  if (engine === "webkit") await require("./loopback.cjs")(p.context(), root);
  p.on("pageerror", (err) => {
    console.error(err.message);
    issues.push(err.message);
  });
  p.on("response", (r) => {
    if (r.status() >= 400) issues.push([r.status(), r.url().split("?")[0]]);
  });
  p.setDefaultTimeout(8500);
  await p.addInitScript((f) => {
    for (const row of Object.values(f)) localStorage.setItem(row.storage, row.token);
    localStorage.setItem("catan-studio.board-theme", "mucha");
  }, fixtures);
  await p.goto(root + "/sea/");
  await p.waitForSelector(".preview-chart .map-svg");
  await capture("home", 1440, 900, true);
  await capture("home-320", 320, 680, true);
  await p.locator("[data-do=picker]").click();
  await p.waitForSelector(".voyage-option");
  assert.equal(await p.locator(".voyage-option .voyage-print").count(), 9);
  for (const [w, h] of [
    [320, 680],
    [390, 844],
    [704, 690],
    [844, 390],
    [1366, 768],
    [1440, 900],
  ])
    await capture("atlas-" + w, w, h);
  await p.locator(".voyage-option[data-value=SC_WOND]").click();
  await p.waitForSelector(".chart-top [data-illustration=SC_WOND]");
  await p.locator("[data-do=theme]").click();
  await capture("themes", 1280, 800);
  await capture("themes-320", 320, 680);
  await p.locator("#modal [data-do=dismiss]").click();
  for (const id of Object.keys(fixtures)) await scene(id);
  for (const theme of ["futurism", "minimal", "mucha"]) {
    await p.locator("[data-do=theme]").click();
    await p.locator("[data-do=set-theme][data-value=" + theme + "]").click();
    await p.waitForSelector('html[data-theme="' + theme + '"]');
    await p.waitForSelector('.map-svg #fleet[href*="/' + theme + '/"]', { state: "attached" });
    await capture("table-" + theme, 1440, 900, true);
    await capture("table-" + theme + "-320", 320, 680, true);
  }
  await p.setViewportSize({ width: 1440, height: 900 });
  await scene("SC_4ISL");
  await p.setViewportSize({ width: 1400, height: 900 });
  await p.locator(".map-tools [data-do=zoom-in]").click();
  await p.locator(".map-tools [data-do=zoom-in]").click();
  await delay(400);
  await p.locator(".play-map").screenshot({ path: path.join(out, "ship-close.png") });
  fs.writeFileSync(path.join(out, "inspection.json"), JSON.stringify({ results, issues }, null, 2));
  console.log(engine, results.length, "screens", JSON.stringify(issues).slice(0, 1700));
  assert.deepEqual(issues, []);
}
main()
  .catch(async (e) => {
    console.error(e.stack?.slice(0, 520));
    if (page && !page.isClosed())
      await page.screenshot({ path: path.join(out, "issue.png") }).catch(() => {});
    process.exitCode = 1;
  })
  .finally(() => browser?.close());
