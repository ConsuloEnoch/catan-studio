// User-facing scenario choices, seed round trips and cross-browser room settings.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const base = "http://127.0.0.1:" + (process.env.SEA_PORT || 15250);
const output = process.env.SEA_SHOTS || "data/qa/expedition";
fs.mkdirSync(output, { recursive: true });
let browser, h, guest;
const errors = [];
const click = (p, s) => p.locator(s).first().click();
const option = (p, k, v) => click(p, '[data-do="' + k + '"]' + (v ? '[data-value="' + v + '"]' : ""));
const previewed = (p) => p.waitForSelector(".preview-chart svg");
const image = async (p, title) => {
  await p.waitForTimeout(190);
  await p.screenshot({ path: output + "/" + title + ".png", fullPage: true, animations: "disabled" });
  const bad = await p.evaluate(() =>
    [
      ...document.querySelectorAll(
        ".scale-picker,.voyage-bar,.modalbody,.mission-bar,.voyage-option,.chart-panel,.chart-meta,html",
      ),
    ]
      .filter((el) => el.offsetWidth && el.scrollWidth > el.clientWidth + 3)
      .map((e) => [e.className, e.scrollWidth, e.clientWidth]),
  );
  assert.deepEqual(bad, [], title + " overflow " + JSON.stringify(bad));
};
async function page(width, height) {
  const p = await browser.newPage({
    viewport: { width, height },
    isMobile: width < 500,
    hasTouch: width < 500,
    deviceScaleFactor: 1,
    reducedMotion: "reduce",
  });
  p.setDefaultTimeout(12500);
  p.on("pageerror", (err) => errors.push(err.message));
  p.on("response", (r) => {
    if (r.status() >= 400 && r.status() != 409) errors.push(r.url().split("?")[0] + " " + r.status());
  });
  await p.goto(base);
  await previewed(p);
  return p;
}
async function setScene(p, id) {
  await option(p, "picker");
  await option(p, "scene", id);
  await previewed(p);
}
async function key(p, v) {
  await option(p, "chart-key");
  await p.fill("#key-form input", String(v));
  await p.press("#key-form input", "Enter");
  await p.waitForFunction((n) => document.querySelector(".code-pick b")?.textContent === String(n), v);
  await previewed(p);
}
async function main() {
  browser = await chromium.launch({ channel: "chrome", headless: true });
  h = await page(1440, 900);
  guest = await page(375, 812);
  await option(h, "picker");
  const entries = await h
    .locator(".voyage-option")
    .evaluateAll((els) => els.map((e) => [e.dataset.value, e.querySelector("b").innerText]));
  assert.equal(new Set(entries.map((e) => e[0])).size, 9);
  await image(h, "all-scenarios");
  await option(h, "dismiss");
  await option(guest, "picker");
  await image(guest, "mobile-scenarios");
  await option(guest, "scene", "SC_NEW");
  await key(guest, 0);
  await image(guest, "mobile-new-world");
  await guest.setViewportSize({ width: 320, height: 680 });
  await key(guest, 999999999);
  await image(guest, "smallest-world");
  await option(guest, "picker");
  await image(guest, "smallest-choice");
  await option(guest, "scene", "SC_WOND");
  await previewed(guest);
  await option(guest, "scale", "large");
  await previewed(guest);
  await image(guest, "smallest-wonder");
  assert.ok(await guest.locator(".chart-meta").evaluate((e) => e.offsetHeight < 22));
  await guest.setViewportSize({ width: 375, height: 812 });
  for (const [id, name] of entries) {
    await setScene(h, id);
    assert.equal(await h.innerText(".chart-top h1"), name);
    const n = [];
    for (const size of ["small", "medium", "large"]) {
      await option(h, "scale", size);
      await h.waitForSelector('[data-value="' + size + '"][aria-pressed=true]');
      await previewed(h);
      n.push(await h.locator(".preview-chart .land,.preview-chart .mist-cell").count());
      assert.ok((await h.innerText(".chart-meta")).includes([7, 9, 11][n.length - 1] + " 个港口"));
    }
    assert.ok(n[2] > n[1] && n[1] > n[0], id + " " + n);
    if (id === "SC_FOG") assert.equal(await h.locator(".mist-cell").count(), 24);
    if (id === "SC_PIRI") assert.equal(await h.locator(".fort-mark").count(), 4);
    if (id === "SC_CLVI") assert.equal(await h.locator(".mission-marker").count(), 10);
    if (id === "SC_FTRI") assert.equal(await h.locator(".mission-marker").count(), 12);
    if (id === "SC_TTD") assert.ok((await h.locator(".oasis-mark").count()) > 0);
    await image(h, id);
    console.log(id, n.join("/"));
  }
  const guess = () => h.locator(".preview-chart svg").first().innerHTML();
  await key(h, 43218790);
  const one = await guess();
  await option(h, "random-key");
  await previewed(h);
  assert.notEqual(await guess(), one);
  await key(h, 43218790);
  assert.equal(await guess(), one);
  await option(h, "mode", "friends");
  await h.fill("#nickname", "远帆");
  await click(h, "#start-btn");
  await h.waitForSelector(".roomcode");
  const code = await h.innerText(".roomcode");
  let hold = true;
  const held = [];
  await h.route(/\/api\/rooms\/[A-Z0-9]+\?since=/, (route) => {
    if (hold) held.push(route);
    else return route.continue();
  });
  await guest.goto(base + "/join/" + code);
  await guest.waitForSelector("#nickname");
  await guest.fill("#nickname", "北风");
  await click(guest, "#start-btn");
  await guest.waitForSelector(".waiting");
  await previewed(guest);
  assert.equal(await guest.innerText(".code-pick b"), "43218790");
  assert.equal(await guest.locator('[data-do="scale"]:disabled').count(), 3);
  await image(guest, "guest-world");
  await key(h, 999999999);
  hold = false;
  await Promise.all(held.map((r) => r.continue()));
  await guest.waitForFunction(() => document.querySelector(".code-pick b")?.textContent === "999999999");
  await previewed(guest);
  assert.equal(await guest.locator(".preview-chart svg").first().innerHTML(), await guess());
  await option(guest, "details");
  await guest.waitForSelector("dialog[open]");
  await option(guest, "dismiss");
  await h.waitForFunction(() => document.body.innerText.includes("北风"));
  await setScene(h, "SC_FOG");
  await guest.waitForFunction(() => document.querySelector(".chart-top h1")?.innerText === "雾海寻踪");
  await option(h, "scale", "small");
  await guest.waitForSelector('[data-value="small"][aria-pressed=true]');
  await guest.waitForSelector(".mist-cell");
  assert.equal(await guest.locator(".mist-cell").count(), 8);
  await image(guest, "guest-fog");
  await option(h, "start");
  await Promise.all([h, guest].map((p) => p.waitForSelector(".play-map")));
  for (const p of [h, guest]) {
    await p.waitForSelector(".mist-cell");
    assert.equal(await p.locator(".mist-cell").count(), 8);
    assert.equal(await p.locator("[data-do=scale]").count(), 0);
  }
  await image(h, "table-fog");
  await guest.reload();
  await guest.waitForSelector(".play-map");
  await image(guest, "table-fog-mobile");
  await option(guest, "mission");
  await image(guest, "mobile-fog-rules");
  await option(guest, "dismiss");
  assert.deepEqual(errors, []);
  console.log("PASS all charts, locked guest, settings sync, seat recovery");
}
main()
  .catch(async (e) => {
    console.error(e.stack?.slice(0, 690), errors);
    for (const [p, name] of [
      [h, "host"],
      [guest, "guest"],
    ]) {
      if (p)
        await p.screenshot({ path: output + "/" + name + "-fail.png", fullPage: true }).catch(() => {});
    }
    process.exitCode = 1;
  })
  .finally(() => browser?.close());
