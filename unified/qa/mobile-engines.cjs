// Exercise WebKit's mobile layout as well as Chrome. Tap uses native browser
// input. The portable multi-pointer sequence injects deterministic DOM events.
const { chromium, webkit, devices } = require("playwright");
const fs = require("node:fs"),
  path = require("node:path"),
  assert = require("node:assert/strict");
const { fixture, call, root, out } = require("./mobile.cjs");
const strict = process.env.REQUIRE_TOUCH === "1";
let b, active;
async function test(engine, sea) {
  const room = await fixture(sea);
  const ctx = await b.newContext({
    ...devices["iPhone 13"],
    defaultBrowserType: undefined,
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    hasTouch: true,
    isMobile: true,
  });
  const p = await ctx.newPage();
  active = p;
  // This Windows WebKit build proxies even localhost. Keep the QA requests
  // inside the test process, and forward only to our disposable loopback app.
  if (engine === "webkit")
    await ctx.route("**/*", async (route) => {
      const req = route.request(),
        url = new URL(req.url());
      if (url.origin !== root) return route.abort();
      const headers = await req.allHeaders();
      const body = req.postDataBuffer();
      delete headers["accept-encoding"];
      delete headers["connection"];
      try {
        const reply = await new Promise((ok, bad) => {
          const httpReq = require("node:http").request(
            url,
            { method: req.method(), headers, agent: false },
            (res) => {
              const chunks = [];
              res.on("data", (part) => chunks.push(part));
              res.on("error", bad);
              res.on("end", () => {
                const h = { ...res.headers };
                delete h["transfer-encoding"];
                delete h["connection"];
                delete h["content-length"];
                ok({ status: res.statusCode, headers: h, body: Buffer.concat(chunks) });
              });
            },
          );
          httpReq.on("error", bad);
          httpReq.end(body || undefined);
        });
        await route.fulfill(reply);
      } catch {
        await route.abort().catch(() => {});
      }
    });
  p.setDefaultTimeout(12000);
  const label = engine + (sea ? "-sea" : "-classic");
  const problems = [];
  p.on("console", (m) => {
    if (m.type() === "error") console.error(label, m.text().slice(0, 142));
  });
  p.on("requestfailed", (r) => console.log("failed", r.url().split("?")[0], r.failure()?.errorText));
  p.on("pageerror", (e) => problems.push(e.message));
  p.on("response", (r) => {
    if (r.status() >= 400) problems.push(r.status() + " " + r.url().split("?")[0]);
  });
  await p.addInitScript(([k, t]) => localStorage.setItem(k, t), [room.seatKey, room.token]);
  const nav = await p.goto(root + room.route);
  assert.equal(nav.status(), 200);
  await p.waitForSelector(sea ? ".sitetarget" : ".node.build-target");
  await p.waitForTimeout(380);
  const view = sea ? ".play-map" : ".camera-view";
  const ctrl = sea ? ".map-tools" : ".mobile-camera";
  const scale = () =>
    p.evaluate(() => new DOMMatrix(getComputedStyle(document.querySelector(".camera-plane")).transform).a);
  const tap = async (key) => {
    await p
      .locator(
        ctrl +
          (sea
            ? " [data-do=" + key + "]"
            : " button:nth-child(" + { "zoom-in": 1, "zoom-out": 2, recenter: 3 }[key] + ")"),
      )
      .tap();
    await p.waitForTimeout(200);
  };
  const s0 = await scale();
  await tap("zoom-in");
  const s1 = await scale();
  assert.ok(s1 > 1.15 && s1 < 1.5, label + " increment " + s1);
  await tap("zoom-out");
  assert.ok(Math.abs(s0 - (await scale())) < 0.01);
  const move = async (dx, dy, pinch) =>
    p.evaluate(
      async ({ view, dx, dy, pinch }) => {
        const pane = document.querySelector(view);
        const surface = pane.querySelector(".camera-plane");
        const r = pane.getBoundingClientRect(),
          x = r.x + r.width / 2,
          y = r.y + r.height / 2;
        const frame = () => new Promise((done) => requestAnimationFrame(() => done()));
        const emit = (kind, id, X, Y) =>
          pane.dispatchEvent(
            new PointerEvent(kind, {
              bubbles: true,
              cancelable: true,
              pointerId: id,
              pointerType: "touch",
              isPrimary: id === 60,
              button: kind === "pointermove" ? -1 : 0,
              buttons: kind === "pointerup" ? 0 : 1,
              clientX: X,
              clientY: Y,
            }),
          );
        const pose = () => {
          const m = new DOMMatrix(getComputedStyle(surface).transform);
          return [m.a, m.e, m.f];
        };
        const before = pose();
        if (pinch) {
          emit("pointerdown", 60, x - 45, y);
          emit("pointerdown", 61, x + 45, y);
          for (let j = 0; j <= 15; j++) {
            emit("pointermove", 60, x - 45 - j * 3, y);
            emit("pointermove", 61, x + 45 + j * 3, y);
            if (j % 2 === 0) await frame();
          }
          emit("pointerup", 61, x + 90, y);
        } else emit("pointerdown", 60, x - 90, y);
        for (let j = 1; j <= 12; j++) {
          emit("pointermove", 60, x - 90 + (dx * j) / 12, y + (dy * j) / 12);
          if (j % 2 === 0) await frame();
        }
        emit("pointerup", 60, x - 90 + dx, y + dy);
        await frame();
        await frame();
        return { before, after: pose(), scroll: [scrollX, scrollY, visualViewport.scale] };
      },
      { view, dx, dy, pinch },
    );
  const swipe = await move(30, -26, true);
  assert.ok(
    Math.abs(swipe.after[0] - 2) < 0.015 &&
      Math.abs(swipe.after[1] - 30) < 2 &&
      Math.abs(swipe.after[2] + 26) < 2,
    label + " handoff",
  );
  const snapshot = async (suffix) => {
    await p.waitForTimeout(260);
    await p.screenshot({ path: path.join(out, label + "-" + suffix + ".png"), scale: "css" });
  };
  await snapshot("up");
  await p.setViewportSize({ width: 844, height: 390 });
  await snapshot("rotated");
  const rotated = await scale();
  const drag = await move(-24, 16, false);
  await p.setViewportSize({ width: 390, height: 844 });
  await p.waitForTimeout(340);
  const restored = await scale();
  await tap("recenter");
  assert.equal(await scale(), 1);
  const site = await p.evaluate((sel) => {
    const view = document.querySelector(sel),
      r = view.getBoundingClientRect();
    for (const el of view.querySelectorAll(".node.build-target,.sitetarget")) {
      const a = el.getBoundingClientRect(),
        x = a.left + a.width / 2,
        y = a.top + a.height / 2;
      if (
        x > r.x + 40 &&
        x < r.right - 70 &&
        y > r.y + 38 &&
        y < r.bottom - 38 &&
        el.contains(document.elementFromPoint(x, y))
      )
        return [x, y];
    }
  }, view);
  assert.ok(site?.length);
  await p.touchscreen.tap(...site);
  await p.waitForSelector(sea ? ".edgetarget" : ".edge.build-target");
  const after = await call(room.url, null, room.token);
  assert.equal(sea ? after.state.seq : after.state.state_index, 1);
  const result = { label, swipe, rotated, drag, restored, problems };
  console.log(JSON.stringify(result));
  if (strict) {
    assert.ok(Math.abs(rotated - 2) < 0.015 && Math.abs(restored - 2) < 0.015, "rotation retained scale");
    assert.ok(
      Math.abs(drag.after[1] - drag.before[1] + 24) < 2 && Math.abs(drag.after[2] - drag.before[2] - 16) < 2,
      "rotated pan",
    );
    assert.deepEqual(problems, []);
  }
  await ctx.close();
  active = null;
  return result;
}
async function main() {
  const all = [];
  for (const kind of ["webkit", "chromium"]) {
    b = await (kind === "webkit"
      ? webkit.launch({ headless: true })
      : chromium.launch({ headless: true, channel: "chrome" }));
    for (const sea of [false, true]) {
      all.push(await test(kind, sea));
      fs.writeFileSync(path.join(out, "checks.json"), JSON.stringify(all, null, 2));
    }
    await b.close();
    b = null;
  }
}
main()
  .catch(async (e) => {
    console.error(e.stack.slice(0, 640));
    if (active) await active.screenshot({ path: path.join(out, "issue.png"), scale: "css" }).catch(() => {});
    process.exitCode = 1;
  })
  .finally(() => b?.close());
