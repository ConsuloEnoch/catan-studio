// Touch transitions and safety checks on genuine, disposable four-seat rooms.
const { chromium } = require("playwright");
const fs = require("node:fs"),
  path = require("node:path"),
  assert = require("node:assert/strict");
const { fixture, openRoom, call, root, out, delay } = require("./mobile.cjs");
let b, active;
const locators = (sea) =>
  sea
    ? [".map-tools [data-do=zoom-in]", ".map-tools [data-do=zoom-out]", ".map-tools [data-do=recenter]"]
    : [".board-zoom button:first-child", ".board-zoom button:nth-child(2)", ".board-zoom button:last-child"];
const visual = async (box, original) => {
  const p = await box();
  return { x: p.b.x - p.box.x, y: p.b.y - p.box.y, s: p.b.w / original.b.w };
};
const close = (x, y, eps = 2) => assert.ok(Math.abs(x - y) <= eps, "expected " + y + ", got " + x);
const settle = (p) =>
  p.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
async function single(sea, w, h) {
  const room = await fixture(sea);
  const { p, box, touch, errors } = await openRoom(b, room, {
    viewport: { width: w, height: h },
    deviceScaleFactor: 2,
  });
  active = p;
  const name = (sea ? "sea" : "classic") + "-" + w;
  const pose = await box();
  const x = pose.box.x,
    y = pose.box.y;
  const drag = async (pt, dx, dy, n = 9) => {
    await touch("touchStart", [[pt.x, pt.y]]);
    for (let i = 1; i <= n; i++) await touch("touchMove", [[pt.x + (dx * i) / n, pt.y + (dy * i) / n]]);
    await touch("touchEnd");
    await settle(p);
  };
  const [inc, dec, reset] = locators(sea);
  const peek = async () => await call(room.url, null, room.token);
  const seq = async () => {
    const r = await peek();
    return sea ? r.state.seq : r.state.state_index;
  };
  const control = async (sel) => {
    await p.locator(sel).tap();
    await settle(p);
  };
  const point = pose.site;
  assert.ok(point, "no visible site " + name);
  const stepRequests = [];
  const isStep = (req) =>
    req.method() === "POST" && req.url().includes(room.url) && /\/(actions|command)(?:\?|$)/.test(req.url());
  p.on("request", (req) => {
    if (isStep(req)) stepRequests.push(req.url().split("?")[0]);
  });
  await drag(point, 33, -19);
  assert.equal(await seq(), 0, "dragging at min zoom submitted a move");
  // One finger starts over an active build site, the second joins the same gesture.
  const dir = point.x > x ? -1 : 1;
  await touch("touchStart", [[point.x, point.y]]);
  await touch("touchStart", [
    [point.x, point.y],
    [point.x + dir * 48, point.y, 2],
  ]);
  for (let i = 1; i <= 10; i++)
    await touch("touchMove", [
      [point.x, point.y],
      [point.x + dir * (48 + i * 4), point.y, 2],
    ]);
  await touch("touchEnd", [[point.x, point.y]]);
  await settle(p);
  const first = await box();
  await touch("touchMove", [[point.x + dir * 88 - 13, point.y + 16, 2]]);
  await touch("touchEnd");
  await settle(p);
  const moved = await box();
  close(first.b.w / pose.b.w, 88 / 48, 0.04);
  close(moved.b.x - first.b.x, -13, 2);
  close(moved.b.y - first.b.y, 16, 2);
  assert.equal(await seq(), 0, "pinch on candidate submitted a move");
  await control(reset);
  let now = await visual(box, pose);
  close(now.s, 1, 0.01);
  close(now.x, 0);
  await control(inc);
  const large = (await visual(box, pose)).s;
  assert.ok(large > 1.15);
  await control(dec);
  close((await visual(box, pose)).s, 1, 0.01);
  for (let j = 0; j < 4; j++) await control(inc);
  const beforeCancel = await visual(box, pose);
  await touch("touchStart", [[x, y]]);
  await touch("touchMove", [[x - 19, y - 13]]);
  await touch("touchCancel");
  await settle(p);
  const afterCancel = await visual(box, pose);
  await drag({ x, y }, 32, 21);
  const resumed = await visual(box, pose);
  close(resumed.x - afterCancel.x, 32);
  close(resumed.y - afterCancel.y, 21);
  assert.equal(await seq(), 0);
  await control(reset);
  await control(inc);
  let screen = await box();
  assert.ok(screen.site);
  // Deliberately slow the server reply. Dragging and zooming must still work while a move is in flight.
  let allow;
  const release = new Promise((resolve) => {
    allow = resolve;
  });
  await p.route("**/api/rooms/**", async (route) => {
    if (isStep(route.request())) await Promise.race([release, delay(2800)]);
    await route.continue();
  });
  const requestSent = p.waitForRequest(isStep, { timeout: 3000 }).catch(() => null);
  await drag({ x, y }, 7, 7, 2);
  screen = await box();
  const t0 = Date.now();
  await p.touchscreen.tap(screen.site.x, screen.site.y);
  assert.ok(await requestSent, "first tap immediately after drag was dropped");
  const ms = Date.now() - t0;
  await delay(75);
  const pos = await box();
  await drag(pos.box, -23, 19);
  const resp = await box();
  const pending = Math.hypot(resp.b.x - pos.b.x, resp.b.y - pos.b.y);
  await control(inc);
  const boosted = await box();
  const ratio = boosted.b.w / resp.b.w;
  allow();
  await p.waitForSelector(sea ? ".edgetarget" : ".edge.build-target");
  assert.equal(stepRequests.length, 1);
  assert.equal(await seq(), 1);
  const next = await box();
  close(next.b.w / next.box.w, boosted.b.w / boosted.box.w, 0.015);
  await control(reset);
  await p.screenshot({ path: path.join(out, name + ".png"), scale: "css" });
  const edge = p.locator(sea ? ".edgetarget" : ".edge.build-target").first();
  await edge.tap({ timeout: 2800 });
  for (let i = 0; i < 16 && (await seq()) === 1; i++) await delay(90);
  assert.equal(await seq(), 2, "normal road action");
  assert.equal(stepRequests.length, 2, "duplicate action");
  const scroll = await p.evaluate(() => [
    visualViewport.scale,
    scrollX,
    scrollY,
    document.documentElement.scrollWidth - innerWidth,
  ]);
  assert.deepEqual(errors, []);
  assert.deepEqual(scroll, [1, 0, 0, 0]);
  const data = {
    name,
    pendingDistance: +pending.toFixed(1),
    zoomDuringRequest: +ratio.toFixed(3),
    msToSend: ms,
    scaleBeforeCancel: +beforeCancel.s.toFixed(2),
    moves: stepRequests.length,
  };
  console.log(JSON.stringify(data));
  if (process.env.REQUIRE_TOUCH === "1") {
    close(pending, Math.hypot(23, 19), 3);
    assert.ok(ratio > 1.15, "zoom was locked by network wait");
  }
  await p.close();
  active = null;
  return data;
}
async function main() {
  b = await chromium.launch({ channel: "chrome", headless: true });
  const log = [];
  for (const [w, h] of [
    [390, 844],
    [320, 680],
    [844, 390],
  ]) {
    for (const sea of [false, true]) {
      log.push(await single(sea, w, h));
      fs.writeFileSync(path.join(out, "actions.json"), JSON.stringify(log, null, 2));
    }
  }
}
main()
  .catch(async (err) => {
    console.error(err.stack.slice(0, 560));
    if (active) await active.screenshot({ path: path.join(out, "failed.png"), scale: "css" }).catch(() => {});
    process.exitCode = 1;
  })
  .finally(() => b?.close());
