const { chromium } = require("playwright");
const fs = require("node:fs"),
  path = require("node:path"),
  assert = require("node:assert/strict");
const port = Number(process.argv[2]);
const base = "http://127.0.0.1:" + port;
const three = process.argv.includes("--three");
const out = path.resolve(__dirname, "../build/qa", process.argv[3] || "network");
fs.mkdirSync(out, { recursive: true });
let b, h, g, auth;
const errors = [];
const snap = async (p, key) => {
  await p.waitForTimeout(250);
  await p.screenshot({ path: path.join(out, key + ".png"), fullPage: true, animations: "disabled" });
};
const click = (p, sel) => p.locator(sel).first().click();
const ready = (p, sel) => p.waitForSelector(sel, { state: "visible" });
const nav = async (p, url, sel) => {
  await p.goto(url);
  await ready(p, sel);
};
async function page(mobile) {
  const p = await b.newPage({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
    isMobile: mobile,
    hasTouch: mobile,
    reducedMotion: "reduce",
  });
  p.setDefaultTimeout(13500);
  p.on("pageerror", (e) => errors.push(e.message));
  p.on("response", (r) => {
    if (r.status() >= 400 && r.status() != 409) errors.push(r.url().split("?")[0] + " " + r.status());
  });
  return p;
}
async function main() {
  auth = (await (await fetch(base + "/studio/state")).json()).control;
  b = await chromium.launch({ channel: "chrome", headless: true });
  h = await page(false);
  g = await page(true);
  await nav(h, base, "studio-nav [data-studio-connect]");
  await click(h, ".studio-header__right .studio-action-btn.is-primary");
  await ready(h, "[data-u=start]");
  assert.equal(await h.locator("[name=connection]:checked").getAttribute("value"), "lan");
  await click(h, "[data-u=start]");
  await ready(h, ".room-form");
  await h.waitForFunction(() => document.body.innerText.includes("创建并邀请好友"));
  await h.fill(".room-form input", "合并房主");
  if (three) await h.locator(".room-rules select").first().selectOption("3");
  await click(h, '.room-form button[type="submit"]');
  const clink = await h.locator(".room-invite input[readonly]").inputValue();
  assert.ok(!clink.includes("127.0.0.1") && /\/rooms\/[A-Z0-9]{8}$/.test(clink));
  const ip = new URL(clink).origin;
  await nav(g, clink, ".room-form input");
  await g.fill(".room-form input", "同桌友人");
  await click(g, '.room-form button[type="submit"]');
  await ready(g, ".room-lobby");
  if (three) {
    await click(g, ".chat-trigger");
    await g.fill(".chat-compose textarea", "开局别吞字");
  }
  const start = h.getByRole("button", { name: /开始对局/ }).first();
  await start.waitFor();
  await snap(h, "classic-wait");
  await start.click();
  await ready(h, ".room-screen");
  await ready(g, ".room-screen");
  if (three) {
    assert.equal(await g.inputValue(".chat-compose textarea"), "开局别吞字");
    assert.equal(await h.locator(".player-state-box").count(), 3);
    await g.keyboard.press("Escape");
  }
  await snap(g, "classic-game-mobile");
  await snap(h, "classic-game");
  await g.reload();
  await ready(g, ".room-screen");
  console.log("Classic host, LAN join, fill, start and refresh OK");
  await nav(h, base + "/sea/", "#start-btn");
  await h.fill("#nickname", "海港");
  if (three) await h.locator(".table-size button").first().click();
  await click(h, '[data-do="picker"]');
  await click(h, '[data-value="SC_FOG"]');
  await click(h, '[data-value="large"]');
  await click(h, "#start-btn");
  await ready(h, ".waiting");
  const vlink = await h.inputValue("#inviteurl");
  assert.ok(vlink.startsWith(ip + "/sea/join/"));
  await nav(g, vlink, "#start-btn");
  await g.fill("#nickname", "海风");
  await click(g, "#start-btn");
  await ready(g, ".waiting");
  await h.waitForFunction(() => document.body.innerText.includes("海风"));
  await snap(h, "voyage-wait");
  await snap(g, "voyage-mobile-wait");
  if (three) {
    await click(g, ".chat-trigger");
    await g.fill(".chat-compose textarea", "海上开局草稿");
  }
  await click(h, "[data-do=start]");
  await ready(g, ".play-map");
  await ready(h, ".play-map");
  assert.equal(await g.locator(".mist-cell").count(), 24);
  await g.waitForSelector(".sea-seat");
  assert.equal(await g.locator(".sea-seat").count(), three ? 3 : 4);
  if (three) {
    assert.equal(await g.inputValue(".chat-compose textarea"), "海上开局草稿");
    await g.keyboard.press("Escape");
  }
  await snap(h, "voyage-game");
  await snap(g, "voyage-game-mobile");
  await g.reload();
  await ready(g, ".play-map");
  console.log("Voyages host, independent guest, 24 fog cells, refresh OK");
  await nav(h, base + "/sea/", "studio-nav [data-studio-library]");
  await click(h, "studio-nav [data-studio-library]");
  await click(h, '#game-list .u-row:has-text("海港") [data-u=reissue]');
  await click(h, "[data-u=ticket]");
  await ready(h, ".u-link input");
  const link = await h.inputValue(".u-link input");
  assert.ok(link.startsWith(ip + "/studio/recover#"));
  await g.close();
  g = await page(true);
  await nav(g, link, "#recover");
  await click(g, "#recover");
  await ready(g, ".play-map");
  await g.waitForSelector(".sea-seat");
  assert.ok((await g.innerText(".seats")).includes("海风"));
  const invalid = await fetch(ip + "/studio/redeem", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ticket: link.split("#")[1] }),
  });
  assert.equal(invalid.status, 422);
  for (const route of [
    "/api/games",
    "/api/coach",
    "/studio/list",
    "/studio/share",
    "/studio/import",
    "/studio/return",
    "/studio/stop",
    "/studio/find",
    "/sea/api/rooms",
  ]) {
    const res = await fetch(ip + route);
    assert.equal(res.status, 403, route);
  }
  assert.equal((await (await fetch(ip + "/studio/state")).json()).host, false);
  console.log("Guest routes, save isolation and single-use seat link OK");
  await g.close();
  await click(h, "#studio-pane [data-u=close]");
  await click(h, "studio-nav [data-studio-connect]");
  await click(h, '.u-choice:has([value="local"])');
  await click(h, "[data-u=start]");
  await h.waitForFunction(() =>
    document.querySelector("studio-nav [data-studio-connect]")?.innerText.includes("仅本机"),
  );
  assert.deepEqual(errors, []);
  console.log("PASS mixed client, room and sharing controls");
}
main()
  .catch(async (e) => {
    console.log(
      e.stack?.replace(/#[-A-Za-z0-9_]{30,}/g, "#REDACTED").slice(0, 560),
      errors.slice(-9),
    );
    if (h && !h.isClosed() && !(await h.locator(".u-link").count()))
      await snap(h, "host-error").catch(() => {});
    if (g && !g.isClosed()) await snap(g, "guest-error").catch(() => {});
    process.exitCode = 1;
  })
  .finally(async () => {
    await b?.close();
    if (auth)
      await fetch(base + "/studio/share", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Studio-Control": auth },
        body: JSON.stringify({ mode: "local" }),
      }).catch(() => {});
  });
