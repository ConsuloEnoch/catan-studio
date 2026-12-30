// Local smoke and user-visible interaction tests. No remote dependencies at runtime.
const { chromium } = require("playwright");
const fs = require("node:fs");
const assert = require("node:assert/strict");
const port = process.env.SEA_PORT || "15188";
const hostUrl = "http://127.0.0.1:" + port + "/";
const dir = process.env.SEA_SHOTS || "data/qa";
const errors = [];
fs.mkdirSync(dir, { recursive: true });
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const shot = async (page, name) => {
  await page.waitForTimeout(290);
  await page.screenshot({ path: dir + "/" + name + ".png", animations: "disabled", fullPage: true });
  const dims = await page.evaluate(() => ({
    width: innerWidth,
    height: innerHeight,
    overflow: document.documentElement.scrollWidth - innerWidth,
    panel: document.querySelector(".table-shell")?.getBoundingClientRect().height,
    scroll: document.documentElement.scrollHeight,
    board: document.querySelector(".play-map")?.getBoundingClientRect().height,
    o: [...document.querySelectorAll("button,.hand-card,.entry,.counter,.topbar")]
      .filter((e) => e.clientWidth > 0 && e.scrollWidth - e.clientWidth > 5)
      .map((e) => e.className + " " + e.textContent.slice(0, 18)),
  }));
  console.log(name, dims);
  assert.ok(dims.overflow < 2, name + " overflows");
  if (dims.panel) assert.ok(dims.scroll <= dims.height + 1 && dims.board > 96, "table viewport");
};
const click = (page, selector) => page.locator(selector).first().click({ timeout: 5000 });
const opens = (page, selector) =>
  page
    .locator(selector)
    .first()
    .waitFor({ state: "visible", timeout: selector === ".result" ? 115000 : 12000 });
const ready = (page) => opens(page, "#start-btn");
let browser;
async function add(width, height) {
  const ctx = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 1,
    isMobile: width < 600,
    hasTouch: width < 600,
    reducedMotion: "reduce",
  });
  const page = await ctx.newPage();
  page.on("pageerror", (error) => {
    console.log("JS error " + error.message);
    errors.push(error.message);
  });
  page.on("response", (r) => {
    if (r.status() >= 400 && r.status() != 409) errors.push(r.url().split("?")[0] + ":" + r.status());
  });
  page.setDefaultTimeout(9000);
  return page;
}
async function main() {
  browser = await chromium.launch({ channel: "chrome", headless: true });
  const h = await add(1440, 900);
  const mobile = await add(390, 844);
  await h.goto(hostUrl);
  await ready(h);
  await shot(h, "home");
  await mobile.goto(hostUrl);
  await ready(mobile);
  await shot(mobile, "mobile-home");
  await click(h, '[data-do="theme"]');
  await click(h, '[data-value="minimal"]');
  await shot(h, "theme");
  await click(h, '[data-do="theme"]');
  await click(h, '[data-value="mucha"]');
  await click(h, '[data-do="mode"][data-value="friends"]');
  await h.fill("#nickname", "金湾");
  await click(h, '[data-setting="fast"]+span');
  await click(h, '[data-setting="show"]+span');
  await click(h, "#start-btn");
  await opens(h, ".roomcode");
  const link = await h.locator("#inviteurl").inputValue();
  const code = await h.locator(".roomcode").textContent();
  const roomUrl = hostUrl + "join/" + code;
  assert.ok(link.endsWith("/join/" + code) && !link.includes("owner"));
  await shot(h, "room");
  await click(h, '[data-do="qr"]');
  await opens(h, ".invitation svg");
  await shot(h, "qr");
  await click(h, '[data-do="dismiss"]');
  await mobile.goto(roomUrl);
  await ready(mobile);
  await mobile.fill("#nickname", "海风");
  await click(mobile, "#start-btn");
  await opens(mobile, ".waiting");
  await shot(mobile, "mobile-room");
  await h.waitForFunction(() => document.body.innerText.includes("海风"));
  await h.locator('select[data-bot="2"]').selectOption("captain");
  await mobile.waitForFunction(() => document.body.innerText.includes("船长 AI"));
  await click(h, '[data-do="chat"]');
  await h.fill(".chat-form input", "准备好了吗？");
  await h.press(".chat-form input", "Enter");
  await wait(500);
  await click(h, '[data-do="dismiss"]');
  await click(mobile, '[data-do="chat"]');
  await mobile.waitForFunction(() => document.body.innerText.includes("准备好了吗？"));
  await click(mobile, '[data-do="dismiss"]');
  await click(h, '[data-do="start"]');
  await Promise.all([opens(h, ".play-map"), opens(mobile, ".play-map")]);
  await shot(h, "start");
  await shot(mobile, "mobile-start");
  for (let loop = 0; loop < 18; loop++) {
    if ((await h.locator(".turn-chip").first().textContent()) !== "开局布置") break;
    let done = false;
    for (let p of [h, mobile]) {
      if (
        (await p.locator(".target").count()) &&
        (await p.locator(".turn-chip").innerText()) === "开局布置"
      ) {
        await click(p, ".target");
        done = true;
        await wait(320);
      }
    }
    if (!done) await wait(450);
  }
  await h.waitForFunction(() => document.querySelector(".turn-chip")?.textContent !== "开局布置");
  await shot(h, "play");
  await shot(mobile, "mobile-play");
  await mobile.reload();
  await opens(mobile, ".play-map");
  assert.ok((await mobile.locator(".seat").nth(1).innerText()).includes("海风"));
  await click(mobile, '[data-do="zoom-in"]');
  await shot(mobile, "mobile-zoom");
  await click(mobile, '[data-do="recenter"]');
  await click(mobile, '[data-do="settings"]');
  await shot(mobile, "mobile-settings");
  await click(mobile, '[data-do="dismiss"]');
  await click(h, '.game-topline [data-do="auto"]');
  await wait(700);
  await click(mobile, '.game-topline [data-do="auto"]');
  await wait(4800);
  await shot(h, "middle");
  await click(mobile, '[data-do="sound"]');
  await shot(mobile, "mobile-middle");
  assert.ok((await mobile.locator(".mobile-line .game-notice").innerText()).length > 0);
  const size = [
    [1280, 720],
    [1024, 768],
    [812, 375],
    [360, 780],
    [320, 680],
  ];
  for (const [width, height] of size) {
    await h.setViewportSize({ width, height });
    if (width === 812) await click(h, '[data-do="sound"]');
    await shot(h, "view-" + width);
  }
  await h.setViewportSize({ width: 1440, height: 900 });
  await opens(h, ".result");
  await shot(h, "result");
  await opens(mobile, ".result");
  await shot(mobile, "mobile-result");
  await click(h, '.result [data-do="review"]');
  await opens(h, "#scrub");
  await shot(h, "replay");
  assert.equal(await h.locator(".game-notice:not(:empty)").count(), 0);
  assert.equal(await h.locator("#toast.visible").count(), 0);
  await h.locator("#scrub").focus();
  await h.keyboard.press("End");
  await wait(480);
  await shot(h, "replay-last");
  await click(h, '[data-do="exit-review"]');
  await opens(h, ".result");
  await click(h, '[data-do="rematch"]');
  await opens(h, ".waiting");
  await opens(mobile, ".waiting");
  await click(h, '[data-do="picker"]');
  await click(h, '[data-value="SC_4ISL"]');
  await mobile.waitForFunction(() => document.body.innerText.includes("12 分获胜"));
  await shot(h, "rematch");
  assert.deepEqual(errors, []);
  console.log("PASS full browser flows");
}
main()
  .catch(async (e) => {
    console.log(e.stack);
    console.log(errors);
    if (browser)
      for (const c of browser.contexts()) {
        for (const [j, p] of c.pages().entries()) {
          console.log(p.url().split("#")[0], (await p.locator("body").innerText()).slice(0, 470));
          await p
            .screenshot({ path: dir + "/failed-" + browser.contexts().indexOf(c) + "-" + j + ".png" })
            .catch(() => {});
        }
      }
    process.exitCode = 1;
  })
  .finally(() => browser?.close());
