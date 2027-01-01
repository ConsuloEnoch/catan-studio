// The map viewport should never collapse when the side panels are hidden.
const { chromium, webkit } = require("playwright");
const fs = require("node:fs"),
  path = require("node:path"),
  assert = require("node:assert/strict");
const { root, out, delay } = require("./mobile.cjs");
const f = JSON.parse(fs.readFileSync(process.env.ART_FIXTURES || "build/qa/art-rooms.json")).SC_PIRI;
async function test() {
  const wk = process.env.TEST_WEBKIT === "1";
  const browser = wk ? await webkit.launch() : await chromium.launch({ channel: "chrome" });
  const p = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  if (wk) await require("./loopback.cjs")(p.context(), root);
  const problems = [];
  p.on("pageerror", (e) => problems.push(e.message));
  p.setDefaultTimeout(9500);
  const q = (s) => p.locator(s).first(),
    visit = async (w, h) => {
      await p.setViewportSize({ width: w, height: h });
      await delay(140);
    };
  const toggle = () => q(".play-map [data-do=expand]").click();
  const shot = (name) => p.screenshot({ path: path.join(out, name + ".png"), animations: "disabled" });
  const box = async () =>
    p.evaluate(() => {
      const el = document.querySelector(".play-map"),
        r = el.getBoundingClientRect();
      const overflow = [
        ...document.querySelectorAll(
          ".table,.playfield,.topbar,.mission-bar,.game-topline,.hand-strip,.action-row,.reviewbar,.mobile-line",
        ),
      ]
        .filter((t) => t.clientWidth > 0 && t.scrollWidth > t.clientWidth + 3)
        .map((t) => [t.className, t.clientWidth, t.scrollWidth]);
      const scale = document.querySelector(".map-svg").getScreenCTM().a;
      return {
        w: Math.round(r.width),
        h: Math.round(r.height),
        scale: +scale.toFixed(4),
        overflow,
        inner: innerHeight,
        hidden: document.querySelector(".score").clientWidth === 0,
        cut: Math.max(
          0,
          ...[...el.querySelectorAll(".port-face,.fort-mark>circle,.number .outer")].map((n) => {
            const a = n.getBoundingClientRect();
            return Math.max(r.x - a.x, a.right - r.right, r.y - a.y, a.bottom - r.bottom);
          }),
        ),
      };
    });
  const log = [];
  const waitForScale = async (target) => {
    // Camera writes are scheduled on animation frames. Observe actual
    // rendering instead of racing a fixed sleep against the compositor.
    await p.waitForFunction(
      (s) => Math.abs(document.querySelector(".map-svg").getScreenCTM().a - s) < 0.001,
      target,
      { timeout: 3000 },
    );
  };
  async function check(mode, w, h) {
    await visit(w, h);
    const base = await box();
    await toggle();
    await p.waitForSelector(".table-shell.expanded");
    await delay(140);
    const big = await box();
    log.push({ mode, w, h, base, big });
    console.log(mode, w, h, base.w, base.h, "to", big.w, big.h, big.overflow);
    assert.ok(big.w >= base.w - 1 && big.h >= base.h - 1 && big.scale >= base.scale - 0.001);
    assert.ok(big.hidden && big.cut < 1.1);
    assert.deepEqual(big.overflow, []);
    if (w >= 1121 && h >= 521) assert.ok(big.h > h * 0.48);
    if (w === 1440 || w === 390) await shot(mode + "-" + w);
    await q("[data-do=zoom-in]").click();
    await waitForScale(big.scale * 1.24);
    assert.ok((await box()).scale > 1.15 * big.scale);
    await q("[data-do=recenter]").click();
    await waitForScale(big.scale);
    assert.ok(Math.abs((await box()).scale - big.scale) < 0.001);
    if (w === 1440) await p.keyboard.press("Escape");
    else await toggle();
    await p.waitForSelector(".table-shell:not(.expanded)");
    await waitForScale(base.scale);
    const back = await box();
    assert.ok(Math.abs(back.scale - base.scale) < 0.001 && back.w === base.w && back.h === base.h);
  }
  try {
    await p.addInitScript((f) => localStorage.setItem(f.storage, f.token), f);
    await p.goto(root + f.route);
    await p.waitForSelector(".play-map .fort-mark");
    for (const [w, h] of [
      [1440, 900],
      [1920, 1080],
      [1280, 720],
      [1121, 660],
      [1024, 720],
      [800, 900],
      [390, 844],
      [844, 390],
      [320, 680],
    ])
      await check("expand", w, h);
    await visit(1280, 720);
    await toggle();
    await q(".chat-trigger").click();
    await p.waitForSelector(".chat-compose textarea");
    await q(".chat-compose textarea").fill("大图中保留输入");
    await delay(270);
    const chat = await box();
    assert.deepEqual(chat.overflow, []);
    assert.ok(chat.w > 890 && chat.h > 420);
    await shot("with-chat");
    await p.goto(root + "/sea/");
    await q("studio-nav [data-studio-library]").click();
    await q('#game-list .u-row:has-text("海上奇观"):has-text("可复盘") [data-u=play]').click();
    await q(".result [data-do=review]").click();
    await p.waitForSelector("#scrub");
    for (const [w, h] of [
      [1440, 900],
      [1280, 720],
      [1121, 660],
      [390, 844],
      [844, 390],
    ])
      await check("replay", w, h);
    await visit(1440, 900);
    await toggle();
    await q("[data-do=next]").click();
    await p.waitForFunction(() => Number(document.querySelector("#scrub").value) === 1);
    assert.ok((await box()).hidden);
    assert.deepEqual(problems, []);
    fs.writeFileSync(
      path.join(out, "expanded.json"),
      JSON.stringify({ log, chat, problems }, null, 2),
    );
    console.log("PASS", wk ? "WebKit" : "Chrome", log.length, "layouts plus chat and replay step");
  } catch (e) {
    await shot("issue");
    throw e;
  } finally {
    await browser.close();
  }
}
test().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
