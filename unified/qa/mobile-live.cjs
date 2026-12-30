// Concurrent moves are performed by separate authenticated test clients.
const { chromium } = require("playwright");
const fs = require("node:fs"),
  path = require("node:path"),
  assert = require("node:assert/strict");
const { fixture, openRoom, call, root, out, delay } = require("./mobile.cjs");
const strict = process.env.REQUIRE_TOUCH === "1";
let b, active;
async function multistep(sea) {
  const r = await fixture(sea);
  const { p, touch, box, phase, errors } = await openRoom(b, r, { deviceScaleFactor: 2 });
  active = p;
  if (!sea) {
    await p.evaluate(() => localStorage.setItem("catan-studio.roomPace", "instant"));
    await p.reload();
    await p.waitForSelector(".node.build-target");
  }
  const runServer = async () => {
    let last = await call(r.url, null, r.token);
    for (let i = 0; i < 16; i++) {
      const seat = sea
        ? last.state.actor
        : ["RED", "BLUE", "ORANGE", "WHITE"].indexOf(last.state.current_color);
      const creds = r.keys[seat];
      const view = await call(r.url + (sea ? "?known=" + r.match : ""), null, creds);
      if (sea) {
        const menu = view.state.legal,
          kind = Object.keys(menu).find((k) => ["town", "ship", "road"].includes(k));
        if (!kind) throw Error("No opening option " + JSON.stringify(Object.keys(menu)));
        last = await call(
          r.url + "/command?known=" + r.match,
          { match: r.match, command: "act", revision: view.revision, action: { kind, at: menu[kind][0] } },
          creds,
        );
      } else {
        const action = view.state.current_playable_actions[0];
        last = await call(r.url + "/actions", { action, state_index: view.state.state_index }, creds);
      }
      await delay(105);
    }
    return last;
  };
  await p.waitForTimeout(350);
  const origin = await box(),
    { x, y } = origin.box;
  const pair = (d, dx = 0, dy = 0) => [
    [x - d + dx, y + dy, 1],
    [x + d + dx, y + dy, 2],
  ];
  await touch("touchStart", [pair(48)[0]]);
  await touch("touchStart", pair(48));
  for (let j = 1; j <= 14; j++) await touch("touchMove", pair(48 + 3 * j));
  await p.waitForTimeout(70);
  const start = await box();
  let server,
    done = false;
  const during = await phase("moving-during-live-actions", async () => {
    let n = 0;
    server = runServer().finally(() => {
      done = true;
    });
    do {
      const a = ++n / 18;
      await touch("touchMove", pair(90 + Math.sin(a) * 10, Math.sin(a) * 30, Math.cos(a) * 30));
      await delay(8);
    } while (!done && n < 300);
    await server;
    await touch("touchMove", pair(90, 18, -17));
  });
  const middle = await box();
  const t = Date.now();
  await touch("touchEnd");
  const sites = sea ? ".play-map .house" : ".board-container .settlement";
  await p.waitForFunction((sel) => document.querySelectorAll(sel).length === 8, sites, { timeout: 14000 });
  await p.waitForFunction(
    (sel) => document.querySelectorAll(sel).length === 8,
    sea ? ".play-map .edge-piece" : ".board-container .road",
  );
  const caught = Date.now() - t;
  const last = await box();
  const view = await call(r.url, null, r.token);
  const seq = sea ? view.state.seq : view.state.state_index;
  const result = {
    sea,
    seq,
    caught,
    scaleChange: last.b.w / start.b.w,
    expectedShift: [18, -17],
    dx: middle.b.x - start.b.x,
    dy: middle.b.y - start.b.y,
    during,
  };
  console.log(JSON.stringify(result));
  await p.screenshot({ path: path.join(out, (sea ? "sea" : "classic") + "-synced.png"), scale: "css" });
  assert.equal(seq, 16);
  if (strict) {
    assert.ok(Math.abs(last.b.w / start.b.w - 1) < 0.005);
    assert.ok(Math.abs(result.dx - 18) < 4 && Math.abs(result.dy + 17) < 4);
    assert.equal(during.boardRebuilds, 0);
    assert.deepEqual(errors, []);
  }
  await p.close();
  active = null;
  return result;
}
async function main() {
  b = await chromium.launch({ channel: "chrome", headless: true });
  const log = [];
  for (const sea of [false, true]) {
    log.push(await multistep(sea));
    fs.writeFileSync(path.join(out, "live.json"), JSON.stringify(log, null, 2));
  }
}
main()
  .catch(async (e) => {
    console.error(e.stack.slice(0, 660));
    if (active)
      await active.screenshot({ path: path.join(out, "live-failure.png"), scale: "css" }).catch(() => {});
    process.exitCode = 1;
  })
  .finally(() => b?.close());
