// Local release-to-release QA. All seats and rooms are test fixtures on loopback.
const fs = require("node:fs"),
  path = require("node:path"),
  assert = require("node:assert/strict");
const { chromium } = require("playwright");
const port = Number(process.argv[2] || 15540),
  out = path.resolve(__dirname, "../build/qa", process.argv[3] || "drag");
const root = "http://127.0.0.1:" + port;
const rate = Number(process.env.CPU_RATE || 4);
const strict = process.env.REQUIRE_TOUCH === "1";
const repeat = Number(process.env.REPEAT || 1);
fs.mkdirSync(out, { recursive: true });
const delay = (n) => new Promise((done) => setTimeout(done, n));
async function call(route, body, token) {
  const res = await fetch(root + route, {
    method: body ? "POST" : "GET",
    headers: {
      "Content-Type": "application/json",
      Origin: root,
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(route + " " + res.status);
  return res.json();
}
async function fixture(sea, scene = "SC_FOG", size = "large") {
  const url = (sea ? "/sea" : "") + "/api/rooms";
  const first = await call(url, {
    name: "测试一",
    mode: "friends",
    scene,
    size,
    fast: true,
    show: true,
    capacity: 4,
  });
  const room = url + "/" + first.code;
  const keys = [first.token];
  let v = first;
  for (const name of ["测试二", "测试三", "测试四"]) {
    v = await call(room + "/join", { name });
    keys.push(v.token);
  }
  const match = await call(
    room + (sea ? "/command" : "/start"),
    { command: "start", revision: v.revision },
    keys[0],
  );
  const i = sea ? match.state.actor : ["RED", "BLUE", "ORANGE", "WHITE"].indexOf(match.state.current_color);
  return {
    sea,
    url: room,
    route: (sea ? "/sea/room/" : "/rooms/") + first.code,
    seatKey: (sea ? "sea1:seat:" : "catan-studio.seat.") + first.code,
    token: keys[i],
    keys,
    match: match.match,
  };
}
function counters() {
  const inspect =
    ".play-map,.map-svg,.board-container,.react-transform-wrapper,.react-transform-component,.board,.camera-view,.camera-plane";
  const measures = Element.prototype.getBoundingClientRect;
  let c;
  Element.prototype.getBoundingClientRect = function (...args) {
    if (c && this.matches(inspect)) c.reads++;
    return measures.apply(this, args);
  };
  let recent = 0;
  for (const name of [
    "pointerdown",
    "pointerup",
    "pointermove",
    "pointercancel",
    "touchmove",
    "click",
    "lostpointercapture",
  ]) {
    document.addEventListener(
      name,
      (e) => {
        if (!c) return;
        c.events[name] = (c.events[name] || 0) + 1;
        if (name === "pointermove") {
          recent = performance.now();
          c.moves++;
        }
      },
      { capture: true, passive: true },
    );
  }
  new MutationObserver((records) => {
    if (!c) return;
    for (const r of records) {
      if (r.type === "attributes" && r.attributeName === "style" && r.target.matches(inspect)) {
        const k = r.target.style.transform;
        if (c.css === k) continue;
        c.css = k;
        c.writes++;
        c.batches[c.timings.length] = (c.batches[c.timings.length] || 0) + 1;
        if (recent) {
          c.latency.push(performance.now() - recent);
          recent = 0;
        }
      }
      if (r.type === "childList") {
        for (const old of r.removedNodes)
          if (old.nodeType === 1) {
            if (old.matches(".map-svg,.board") || old.querySelector(".map-svg,.board")) c.clears++;
          }
      }
    }
  }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ["style"] });
  new PerformanceObserver((list) => {
    if (c) for (const t of list.getEntries()) c.longs.push(Math.round(t.duration));
  }).observe({ entryTypes: ["longtask"] });
  let prev = 0;
  function frame(now) {
    if (c && prev) c.timings.push(now - prev);
    prev = now;
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
  window.measureStart = () => {
    prev = recent = 0;
    c = {
      reads: 0,
      events: {},
      clears: 0,
      writes: 0,
      moves: 0,
      batches: {},
      latency: [],
      timings: [],
      longs: [],
    };
  };
  window.measureStop = () => {
    const res = c;
    c = null;
    return res;
  };
  window.metricsBox = () => {
    const pane = document.querySelector(".play-map,.board-container");
    const content = document.querySelector(".play-map .map-svg,.board-container .board");
    const bounds = (el) => {
      const r = measures.call(el);
      return {
        left: r.left,
        top: r.top,
        x: r.left + r.width / 2,
        y: r.top + r.height / 2,
        w: r.width,
        h: r.height,
      };
    };
    const box = bounds(pane),
      b = bounds(content);
    const point = (target) => {
      const options = [...pane.querySelectorAll(target)]
        .map((el) => {
          const r = bounds(el);
          const hit = document.elementFromPoint(r.x, r.y)?.closest(target);
          if (
            !hit ||
            hit !== el ||
            r.x < box.left + 50 ||
            r.x > box.left + box.w - 10 ||
            r.y < box.top + 8 ||
            r.y > box.top + box.h - 32
          )
            return null;
          return { x: r.x, y: r.y, dist: Math.hypot(r.x - box.x, r.y - box.y) };
        })
        .filter(Boolean)
        .sort((a, b) => a.dist - b.dist);
      return options[0] || null;
    };
    return {
      box,
      b,
      site: point(".sitetarget,.node.build-target"),
      count: pane.querySelectorAll("*").length,
    };
  };
}
function q(a, ratio) {
  if (!a.length) return null;
  const sorted = [...a].sort((a, b) => a - b);
  return +sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * ratio))].toFixed(2);
}
function brief(a) {
  return {
    moves: a.moves,
    cssWrites: a.writes,
    reads: a.reads,
    boardRebuilds: a.clears,
    frames: a.timings.length,
    frameP50: q(a.timings, 0.5),
    frameP95: q(a.timings, 0.95),
    max: q(a.timings, 1),
    over33ms: a.timings.filter((t) => t > 33.5).length,
    longTasks: a.longs.length,
    maxLongTask: q(a.longs, 1),
    events: a.events,
  };
}
async function openRoom(b, room, device = {}) {
  const p = await b.newPage({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 2.5,
    reducedMotion: "no-preference",
    ...device,
  });
  p.setDefaultTimeout(13000);
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  p.on("response", (r) => {
    if (r.status() >= 400 && r.status() != 409) errors.push(r.url().split("?")[0] + ":" + r.status());
  });
  await p.addInitScript(
    ([key, token]) => {
      localStorage.setItem(key, token);
    },
    [room.seatKey, room.token],
  );
  await p.addInitScript(counters);
  const c = await p.context().newCDPSession(p);
  await c.send("Performance.enable");
  await p.goto(root + room.route);
  await p.waitForSelector(room.sea ? ".sitetarget" : ".node.build-target");
  await p.waitForTimeout(550);
  await c.send("Emulation.setCPUThrottlingRate", { rate });
  const touch = (type, items = []) =>
    c.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: items.map(([x, y, id = 1]) => ({ x, y, id, radiusX: 3, radiusY: 3, force: 0.5 })),
    });
  const box = () => p.evaluate(() => window.metricsBox());
  const perf = async () =>
    Object.fromEntries((await c.send("Performance.getMetrics")).metrics.map((v) => [v.name, v.value]));
  const phase = async (t, body) => {
    const old = await perf();
    await p.evaluate(() => window.measureStart());
    await body();
    await p.waitForTimeout(80);
    const raw = await p.evaluate(() => window.measureStop());
    const now = await perf();
    const result = brief(raw);
    result.phase = t;
    for (const k of [
      "LayoutCount",
      "RecalcStyleCount",
      "LayoutDuration",
      "RecalcStyleDuration",
      "TaskDuration",
      "ScriptDuration",
    ])
      result[k] = +((now[k] - old[k]) * (k.endsWith("Duration") ? 1000 : 1)).toFixed(1);
    return result;
  };
  return { p, c, errors, touch, phase, box };
}

async function drag(b, sea, n) {
  const room = await fixture(sea);
  const { p, c, errors, touch, phase, box } = await openRoom(b, room);
  const snaps = (key) =>
    p.screenshot({ path: path.join(out, (sea ? "sea" : "classic") + n + "-" + key + ".png"), scale: "css" });
  const one = await box();
  if (n === 0) await snaps("start");
  const { x, y } = one.box;
  const pair = (d, dx = 0, dy = 0) => [
    [x - d + dx, y + dy, 1],
    [x + d + dx, y + dy, 2],
  ];
  const results = { edition: sea ? "sea" : "classic", cpu: rate, elements: one.count };
  const press = (pt) => touch("touchStart", pt);
  const move = (pt) => touch("touchMove", pt);
  const end = (pt) => touch("touchEnd", pt);
  const pinch = async (d, dx = 0, dy = 0) => {
    const first = pair(44);
    await press([first[0]]);
    await press(first);
    for (let j = 1; j <= 24; j++) await move(pair(44 + ((d - 44) * j) / 24, (dx * j) / 24, (dy * j) / 24));
  };
  results.pinch = await phase("pinch", async () => {
    await pinch(92, 18, -17);
  });
  const two = await box();
  results.scale = +(two.b.w / one.b.w).toFixed(3);
  results.anchorError = +Math.hypot(two.b.x - one.b.x - 18, two.b.y - one.b.y + 17).toFixed(2);
  const left = pair(92, 18, -17)[0];
  // Lift finger two, then continue the same gesture with the other finger.
  results.follow = await phase("pinch-to-pan", async () => {
    await end([pair(92, 18, -17)[1]]);
    for (let j = 1; j <= 16; j++) await move([[left[0] + j * 2.5, left[1] + j * 2, 1]]);
    await end();
  });
  const three = await box();
  results.followDistance = +Math.hypot(three.b.x - two.b.x, three.b.y - two.b.y).toFixed(1);
  await delay(350);
  // The central belt on a large fog chart can contain only sea and mist.
  // Prove a visible, hit-tested settlement site is the drag origin.
  assert.ok(three.site, "no settlement site visible in the zoomed viewport");
  const point = three.site;
  results.startedOnBuild = !!three.site;
  results.pan = await phase("pan-from-site", async () => {
    await press([[point.x, point.y]]);
    for (let j = 1; j <= 26; j++) await move([[point.x - (48 * j) / 26, point.y + (27 * j) / 26]]);
    await end();
  });
  const after = await box();
  results.panDistance = +Math.hypot(after.b.x - three.b.x, after.b.y - three.b.y).toFixed(1);
  results.stress = await phase("pinch-move", async () => {
    await press([[x - 52, y]]);
    await press(pair(52));
    for (let j = 0; j < 80; j++) {
      const t = ((j + 1) / 80) * Math.PI * 4;
      await move(pair(52 + 15 * Math.sin(t), -30 * Math.sin(t), 21 * (1 - Math.cos(t))));
    }
    await end();
  });
  await delay(400);
  const at = await box();
  results.roundTrip = +Math.hypot(at.b.x - after.b.x, at.b.y - after.b.y).toFixed(2);
  results.finalScale = +(at.b.w / one.b.w).toFixed(3);
  const inspect = async () => {
    const v = await call(room.url, null, room.token);
    return sea ? v.state.seq : v.state.state_index;
  };
  results.accidental = await inspect();
  if (n === 0) await snaps("end");
  results.pageZoom = await p.evaluate(() => [window.visualViewport?.scale, scrollX, scrollY]);
  if (sea) {
    results.sync = await phase("sync", async () => {
      await p.evaluate(() => {
        window.original = document.querySelector(".play-map");
        window.land = document.querySelector(".play-map .land");
      });
      await press([[x, y]]);
      const toggles = (async () => {
        for (let k = 0; k < 5; k++) {
          const s = await call(room.url, null, room.keys[0]);
          await call(
            room.url + "/command",
            { revision: s.revision, command: "settings", show: !s.show, match: room.match },
            room.keys[0],
          );
          await delay(300);
        }
      })();
      for (let j = 1; j <= 64; j++) {
        await move([[x - j, y + j / 2]]);
        await delay(11);
      }
      await end();
      await toggles;
    });
    results.same = await p.evaluate(() => [window.original.isConnected, window.land.isConnected]);
    const next = await box();
    results.syncDistance = +Math.hypot(next.b.x - at.b.x, next.b.y - at.b.y).toFixed(1);
  }
  results.errors = errors;
  await p.close();
  console.log(
    results.edition,
    JSON.stringify({
      zoom: results.scale,
      error: results.anchorError,
      follow: results.followDistance,
      pan: results.panDistance,
      fromSite: results.startedOnBuild,
      drift: results.roundTrip,
      accidental: results.accidental,
      pinch: results.stress,
      stable: results.same,
      sync: results.syncDistance,
      errors,
    }),
  );
  if (strict) {
    assert.ok(Math.abs(results.scale - 92 / 44) < 0.035 && results.anchorError < 2.8, "pinch anchor");
    assert.ok(
      !results.follow.events.pointerdown && results.follow.events.pointerup === 2,
      "must release two original touches separately",
    );
    assert.ok(Math.abs(results.followDistance - Math.hypot(40, 32)) < 3, "one finger transition");
    assert.ok(
      results.startedOnBuild && Math.abs(results.panDistance - Math.hypot(48, 27)) < 3,
      "pan from building site",
    );
    assert.equal(results.accidental, 0);
    assert.ok(
      results.roundTrip < 3 && Math.abs(results.finalScale - results.scale) < 0.02,
      "repeat pinch drift",
    );
    assert.ok(results.stress.reads <= 6, "geometry reads during move");
    assert.deepEqual(results.pageZoom, [1, 0, 0]);
    if (sea) {
      assert.deepEqual(results.same, [true, true]);
      assert.ok(results.syncDistance > 62);
    }
    assert.deepEqual(errors, []);
  }
  return results;
}
async function main() {
  const b = await chromium.launch({ channel: "chrome", headless: true });
  const data = [];
  try {
    for (let n = 0; n < repeat; n++)
      for (const sea of [false, true]) {
        const result = await drag(b, sea, n);
        data.push(result);
        fs.writeFileSync(path.join(out, "summary.json"), JSON.stringify(data, null, 2));
      }
  } finally {
    await b.close();
  }
}
module.exports = { fixture, openRoom, call, drag, out, root, delay, counters };
if (require.main === module)
  main().catch((e) => {
    console.error(e.stack.slice(0, 680));
    process.exitCode = 1;
  });
