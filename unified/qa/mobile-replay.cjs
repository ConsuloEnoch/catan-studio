const { chromium } = require("playwright");
const fs = require("node:fs"),
  path = require("node:path"),
  assert = require("node:assert/strict");
const { call, root, out, delay } = require("./mobile.cjs");
let browser, p;
const failures = [];
async function zoom(sea) {
  const slot = sea ? ".play-map" : ".camera-view";
  await p.waitForSelector(slot);
  const rect = await p.locator(slot).boundingBox();
  const x = rect.x + rect.width / 2,
    y = rect.y + rect.height / 2;
  const c = await p.context().newCDPSession(p);
  const pair = (d, dx) => [
    { id: 1, x: x - d + dx, y },
    { id: 2, x: x + d + dx, y },
  ];
  const fingers = (type, touchPoints = []) => c.send("Input.dispatchTouchEvent", { type, touchPoints });
  await fingers("touchStart", pair(41, 0).slice(0, 1));
  await fingers("touchStart", pair(41, 0));
  for (let i = 1; i <= 12; i++) await fingers("touchMove", pair(41 + 3 * i, 2 * i));
  await fingers("touchEnd");
  await delay(220);
  const scale = () =>
    p.locator(".camera-plane").evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).a);
  const start = await scale();
  assert.ok(Math.abs(start - 77 / 41) < 0.02);
  await p.evaluate(() => (window.oldBoard = document.querySelector(".camera-plane")));
  await p.keyboard.press("ArrowRight");
  await p.waitForSelector(sea ? ".play-map .house" : ".board .settlement", {
    state: "attached",
    timeout: 8000,
  });
  if (sea) await p.waitForFunction(() => Number(document.querySelector("#scrub").value) === 1);
  assert.ok(await p.evaluate(() => window.oldBoard === document.querySelector(".camera-plane")));
  assert.ok(Math.abs(start - (await scale())) < 0.001);
  await p.screenshot({ path: path.join(out, (sea ? "sea" : "classic") + "-replay.png"), scale: "css" });
  await p.locator(sea ? '[data-do="recenter"]' : ".mobile-camera button:last-child").tap();
  await delay(150);
  assert.ok(Math.abs(1 - (await scale())) < 0.001);
  console.log(sea ? "Voyages" : "Classic", "PASS replay step retained zoom, reset OK");
}
async function main() {
  browser = await chromium.launch({ channel: "chrome", headless: true });
  p = await browser.newPage({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  });
  p.setDefaultTimeout(9000);
  p.on("pageerror", (e) => failures.push(e.message));
  const games = await call("/api/games");
  const active = games.find((g) => g.players.length === 4 && g.state_index >= 12);
  await p.goto(root + "/replays/" + active.game_id);
  await zoom(false);
  await p.goto(root + "/sea/");
  await p.locator("studio-nav [data-studio-library]").tap();
  await p.locator('#game-list .u-row:has-text("海上奇观"):has-text("可复盘") [data-u=play]').first().tap();
  await p.locator(".result [data-do=review]").tap();
  await p.waitForSelector("#scrub");
  await zoom(true);
  assert.deepEqual(failures, []);
}
main()
  .catch(async (e) => {
    console.error(e.stack.slice(0, 540), failures);
    if (p) await p.screenshot({ path: path.join(out, "issue.png"), scale: "css" }).catch(() => {});
    process.exitCode = 1;
  })
  .finally(() => browser?.close());
