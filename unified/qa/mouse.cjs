// Preserve non-touch mouse wheel, drag and keyboard navigation on desktop.
const { chromium } = require("playwright");
const { fixture, root, call, delay } = require("./mobile.cjs");
const assert = require("node:assert/strict");
let b;
async function check(sea) {
  const f = await fixture(sea, "SC_NSHO", "medium");
  const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  await p.addInitScript(([k, v]) => localStorage.setItem(k, v), [f.seatKey, f.token]);
  await p.goto(root + f.route);
  const target = sea ? ".sitetarget" : ".node.build-target";
  await p.waitForSelector(target);
  const pane = p.locator(sea ? ".play-map" : ".board-container");
  const area = p.locator(sea ? ".play-map .map-svg" : ".board-container .board");
  const r = await pane.boundingBox(),
    x = r.x + r.width / 2,
    y = r.y + r.height / 2;
  const old = await area.boundingBox();
  await p.mouse.move(x, y);
  for (let j = 0; j < 3; j++) {
    await p.mouse.wheel(0, -110);
    await delay(120);
  }
  await delay(240);
  const zoom = await area.boundingBox();
  assert.ok(zoom.width > old.width * 1.14);
  const pos = await p.evaluate(
    ({ x, y }) => {
      for (let i = 0; i < 80; i += 6)
        if (!document.elementFromPoint(x + i, y + i)?.closest(".build-target,.target,.map-tools"))
          return [x + i, y + i];
    },
    { x, y },
  );
  await p.mouse.move(...pos);
  await p.mouse.down();
  await p.mouse.move(pos[0] - 48, pos[1] + 23, { steps: 15 });
  await p.mouse.up();
  await delay(240);
  const shifted = await area.boundingBox();
  assert.ok(zoom.x - shifted.x > 20, JSON.stringify([zoom, shifted]));
  const seq = async () => {
    const state = (await call(f.url, null, f.token)).state;
    return sea ? state.seq : state.state_index;
  };
  assert.equal(await seq(), 0);
  if (sea) await p.click('[data-do="recenter"]');
  await p.locator(target).first().focus();
  await p.keyboard.press("Enter");
  for (let j = 0; j < 20 && (await seq()) === 0; j++) await delay(80);
  assert.equal(await seq(), 1);
  assert.deepEqual(errors, []);
  await p.close();
  console.log("PASS", sea ? "Voyages" : "Classic", "desktop wheel, pan and keyboard placement");
}
(async () => {
  b = await chromium.launch({ channel: "chrome", headless: true });
  await check(false);
  await check(true);
})()
  .catch((e) => {
    console.error(e.stack.slice(0, 460));
    process.exitCode = 1;
  })
  .finally(() => b?.close());
