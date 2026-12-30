const fs = require("node:fs"),
  path = require("node:path"),
  assert = require("node:assert/strict");
const { chromium } = require("playwright");
const { fixture, openRoom, call, out, root, delay } = require("./mobile.cjs");
let browser, page;
const log = [];
const metricsFile = path.join(out, "charts.json");
async function base(layout) {
  const players = layout === "MINI" ? ["HUMAN", "F", "R"] : ["HUMAN", "F", "R", "VP"];
  const g = await call("/api/games", { players, map_template: layout });
  const url = "/api/games/" + g.game_id;
  for (let j = 0; j < 12; j++) {
    const s = await call(url + "/states/latest");
    if (!s.bot_colors.includes(s.current_color)) break;
    const res = await fetch(root + url + "/actions?state_index=" + s.state_index, {
      method: "POST",
      headers: { Origin: root },
    });
    assert.equal(res.status, 200);
  }
  return { sea: false, url, route: "/games/" + g.game_id, seatKey: "layout-test", token: "" };
}
async function verify(room, label, position) {
  const portrait = position % 2 === 0;
  const size = portrait ? { width: 360, height: 780 } : { width: 812, height: 375 };
  const { p, box, touch, errors } = await openRoom(browser, room, { viewport: size, deviceScaleFactor: 2 });
  page = p;
  const first = await box();
  const { x, y } = first.box;
  const pair = (d, dx, dy) => [
    [x + dx - d, y + dy, 1],
    [x + dx + d, y + dy, 2],
  ];
  await touch("touchStart", [[x - 35, y]]);
  await touch("touchStart", pair(35, 0, 0));
  for (let j = 1; j <= 16; j++) await touch("touchMove", pair(35 + 3 * j, (18 * j) / 16, (-12 * j) / 16));
  await touch("touchEnd", [pair(83, 18, -12)[1]]);
  for (let j = 1; j <= 6; j++) await touch("touchMove", [[x + 18 - 83 - j * 5, y - 12 + j * 4]]);
  await touch("touchEnd");
  await delay(230);
  const moved = await box();
  assert.ok(Math.abs(moved.b.w / first.b.w - 83 / 35) < 0.03, label + " scale");
  assert.ok(
    Math.abs(moved.b.x - first.b.x + 12) < 2.5 && Math.abs(moved.b.y - first.b.y - 12) < 2.5,
    label + " pan",
  );
  const scroll = await p.evaluate(() => [
    visualViewport.scale,
    window.scrollX,
    window.scrollY,
    document.documentElement.scrollWidth - innerWidth,
  ]);
  assert.deepEqual(scroll, [1, 0, 0, 0]);
  // Fog is playable terrain. An entire enlarged viewport can fall within
  // the unrevealed channel between the starting islands. Check both the
  // on-screen terrain and the ability to drag again and return to land.
  await touch("touchStart", [[x, y]]);
  for (let j = 1; j <= 6; j++) await touch("touchMove", [[x + (x * 0.86 * j) / 6, y]]);
  await touch("touchEnd");
  await delay(170);
  const visible = await p.evaluate(() => {
    const view = document.querySelector(".play-map,.camera-view").getBoundingClientRect();
    return Array.from(
      document.querySelectorAll(".board .tile.land,.play-map .land,.play-map .mist-cell"),
    ).filter((el) => {
      const r = el.getBoundingClientRect(),
        x = r.x + r.width / 2,
        y = r.y + r.height / 2;
      return x >= view.x && x < view.right && y >= view.y && y < view.bottom;
    }).length;
  });
  assert.ok(visible > 0, label + " panned offscreen");
  const shifted = await box();
  await touch("touchStart", [[x, y]]);
  for (let k = 1; k <= 6; k++) await touch("touchMove", [[x - 6 * k, y]]);
  await touch("touchEnd");
  await delay(100);
  const reversed = await box();
  assert.ok(Math.abs(reversed.b.x - shifted.b.x + 36) < 2, label + " sticky edge");
  await p.locator(room.sea ? '[data-do="recenter"]' : ".mobile-camera button:last-child").tap();
  await delay(180);
  const reset = await box();
  assert.ok(Math.abs(reset.b.w - first.b.w) < 1);
  assert.ok(Math.abs(reset.b.x - first.b.x) < 1 && Math.abs(reset.b.y - first.b.y) < 1);
  assert.ok(reset.site, label + " no selectable starting site after recenter");
  assert.deepEqual(errors, []);
  if (room.sea) {
    const r = await call(room.url, null, room.token);
    assert.equal(r.state.seq, 0);
  }
  const result = {
    label,
    portrait,
    visibleAfterDrag: visible,
    elements: first.count,
    scale: +(moved.b.w / first.b.w).toFixed(3),
  };
  log.push(result);
  fs.writeFileSync(metricsFile, JSON.stringify(log, null, 2));
  console.log(label, "PASS");
  await p.close();
  page = null;
}
async function main() {
  browser = await chromium.launch({ channel: "chrome", headless: true });
  let i = 0;
  for (const map of ["BASE", "TOURNAMENT", "MINI"]) await verify(await base(map), map, i++);
  const info = await call("/sea/api/info");
  for (const id of Object.keys(info.scenes)) {
    for (const k of info.sizes) await verify(await fixture(true, id, k), id + "/" + k, i++);
  }
  assert.equal(i, 30);
  console.log("All 30 map combinations passed");
}
main()
  .catch(async (e) => {
    console.error(e.stack.slice(0, 490));
    if (page) await page.screenshot({ path: path.join(out, "error.png"), scale: "css" }).catch(() => {});
    process.exitCode = 1;
  })
  .finally(() => browser?.close());
