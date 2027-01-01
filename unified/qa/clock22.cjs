// Real wall-time test. The current seat's own polling tab may be closed.
// A waiting seat must see exactly one host decision without losing their draft.
const { chromium } = require("playwright");
const { call, root, delay, out } = require("./mobile.cjs");
const assert = require("node:assert/strict"),
  path = require("node:path");
const colors = ["RED", "BLUE", "ORANGE"];
const errors = [];
async function multiplayer(browser, sea) {
  const prefix = sea ? "/sea" : "",
    name = sea ? "sea" : "classic";
  const r = await call(prefix + "/api/rooms", { name: "房主", capacity: 3, think_seconds: 30 });
  const url = prefix + "/api/rooms/" + r.code;
  const second = await call(url + "/join", { name: "落叶" });
  const third = await call(url + "/join", { name: "秋水" });
  const started = await call(
    url + (sea ? "/command" : "/start"),
    { revision: third.revision, command: "start" },
    r.token,
  );
  const seat = sea ? started.state.actor : colors.indexOf(started.state.current_color);
  const observer = [r.token, second.token, third.token][(seat + 1) % 3];
  const clock = (x) => (sea ? x.clock : x.state.clock);
  const seq = (x) => (sea ? x.state.seq : x.state.state_index);
  const p = await browser.newPage({
    isMobile: sea,
    hasTouch: sea,
    viewport: sea ? { width: 320, height: 680 } : { width: 1366, height: 800 },
  });
  p.on("pageerror", (e) => errors.push(e.message));
  p.setDefaultTimeout(9000);
  await p.addInitScript(
    ([key, token]) => localStorage.setItem(key, token),
    [(sea ? "sea1:seat:" : "catan-studio.seat.") + r.code, observer],
  );
  await p.goto(root + (sea ? "/sea/room/" : "/rooms/") + r.code);
  const dial = p.locator(".decision-clock").first();
  await dial.waitFor();
  const a = await dial.innerText();
  await delay(2000);
  await p.reload();
  await dial.waitFor();
  const fresh = await call(url, null, observer);
  assert.equal(clock(fresh).until, clock(started).until);
  const next = await dial.innerText();
  console.log(name, "initial", a, "after reload", next);
  assert.ok(Number(next.slice(-2)) < Number(a.slice(-2)));
  await p.waitForSelector(".decision-clock.urgent", { timeout: 26000 });
  await p.screenshot({ path: path.join(out, name + "-clock.png") });
  await p.locator(".chat-trigger").click();
  const edit = p.locator(".chat-compose textarea");
  await edit.fill("超时换回合后草稿保留");
  await edit.evaluate((x) => {
    window.node = x;
    x.setSelectionRange(2, 4);
  });
  await delay(10500);
  const after = await call(url, null, observer);
  assert.equal(seq(after), 1);
  assert.ok(clock(after).timed_out);
  assert.equal(await edit.inputValue(), "超时换回合后草稿保留");
  assert.ok(
    await edit.evaluate(
      (el) =>
        document.activeElement === el &&
        window.node === el &&
        el.selectionStart === 2 &&
        el.selectionEnd === 4,
    ),
  );
  await p.locator(".chat-compose textarea").press("Escape");
  await p.waitForTimeout(800);
  assert.ok(Number((await dial.innerText()).slice(-2)) >= 23);
  await p.close();
  console.log("PASS", name, "30s host deadline, observer update, selection retained");
}
async function solo(browser) {
  const id = (await call("/api/games", { players: ["HUMAN", "F", "F"], think_seconds: 30 })).game_id;
  const url = "/api/games/" + id;
  const p = await browser.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  p.on("pageerror", (e) => errors.push(e.message));
  await p.goto(root + "/games/" + id);
  const dial = p.locator(".decision-clock").first();
  await dial.waitFor({ timeout: 30000 });
  const before = await call(url + "/states/latest");
  assert.equal(before.clock.seconds, 30);
  await p.waitForSelector(".timeout-tag", { timeout: 40000 });
  const after = await call(url + "/states/latest");
  assert.equal(after.state_index, before.state_index + 1);
  assert.ok(after.clock.timed_out);
  await p.screenshot({ path: path.join(out, "single-clock.png") });
  await p.close();
  console.log("PASS classic solo 30s timeout");
}
(async () => {
  const b = await chromium.launch({ channel: "chrome", headless: true });
  try {
    const results = await Promise.allSettled([multiplayer(b, true), multiplayer(b, false), solo(b)]);
    for (const r of results)
      if (r.status === "rejected") {
        console.log(String(r.reason?.stack));
        errors.push(r.reason.message);
      }
    assert.deepEqual(errors, []);
  } finally {
    await b.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
