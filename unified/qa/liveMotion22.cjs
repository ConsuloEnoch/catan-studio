// Supplement the scrubbed filmstrips with real-time frames. This preserves
// the lifetimes of notifications removed by React timers after a move.
const { chromium } = require("playwright");
const fs = require("node:fs"),
  path = require("node:path"),
  assert = require("node:assert/strict");
const base = path.resolve("build/qa", process.argv[2] || "motion-final");
async function run(b, kind, mode) {
  const out = path.join(base, kind, mode);
  fs.mkdirSync(out, { recursive: true });
  const p = await b.newPage({
    viewport: { width: 1000, height: 760 },
    reducedMotion: mode === "normal" ? "no-preference" : "reduce",
  });
  p.setDefaultTimeout(12000);
  await p.goto("http://127.0.0.1:15864/capture/" + kind);
  await p.waitForSelector(".play-map .map-svg");
  await p.waitForSelector("#desk-hand .dev-button");
  if (kind === "pirate") await p.locator('.action-row [data-kind="pirate"]').click();
  if (kind === "card") await p.locator("#desk-hand .dev-button").click();
  const action =
    kind === "card"
      ? '.dev-row[data-kind="knight"]'
      : '.hextarget[data-index="' + (kind === "raid" ? 8 : 67) + '"]';
  const loc = p.locator(action);
  await loc.waitFor();
  await p.waitForTimeout(520);
  const clip = await p.locator(".play-map").boundingBox();
  const frames = [];
  const save = async (n) => {
    const name = "live-" + String(n).padStart(2, "0") + ".png";
    const values = await p.evaluate(() => {
      const event = document.querySelector(".table-event");
      const ring = document.querySelector(".raid-impact");
      return {
        ms: Math.round(performance.now() - (window.startTime ?? 0)),
        notice: event?.textContent,
        opacity: event && getComputedStyle(event).opacity,
        wave: ring && getComputedStyle(ring).opacity,
      };
    });
    frames.push({ name, ...values });
    await p.screenshot({ path: path.join(out, name), clip });
  };
  await save(0);
  await p.evaluate(() => {
    const obs = new MutationObserver(() => {
      if (document.querySelector(".table-event,.raid-impact")) {
        window.startTime = performance.now();
        obs.disconnect();
      }
    });
    obs.observe(document.body, { subtree: true, childList: true });
  });
  await loc.click();
  await p.waitForFunction(() => window.startTime > 0);
  for (const at of [0, 110, 230, 360, 470, 570, 700, 980, 1360, 1880]) {
    const wait = await p.evaluate(
      (at) => Math.max(0, at - (performance.now() - window.startTime)),
      at,
    );
    if (wait > 0) await p.waitForTimeout(wait);
    await save(frames.length);
  }
  assert.ok(frames.some((f) => f.notice && Number(f.opacity) > 0.85));
  assert.ok(!frames.at(-1).notice);
  fs.writeFileSync(path.join(out, "live.json"), JSON.stringify(frames, null, 2));
  console.log(
    "PASS",
    kind,
    mode,
    frames
      .slice(1)
      .map((x) => x.ms)
      .join("/"),
  );
  const html =
    '<html><body style="width:1440px;margin:0;color:white;background:#081c28"><div style="display:grid;grid-template-columns:repeat(3,1fr);gap:4px">' +
    frames
      .map(
        (f, i) =>
          "<div>" +
          (i ? f.ms + " ms" : "before") +
          '<img style="display:block;width:100%" src="' +
          f.name +
          '"></div>',
      )
      .join("") +
    "</div></body></html>";
  fs.writeFileSync(path.join(out, "live.html"), html);
  await p.setViewportSize({ width: 1440, height: 1200 });
  await p.goto(require("node:url").pathToFileURL(path.join(out, "live.html")).href);
  await p.screenshot({ path: path.join(out, "live.png"), fullPage: true });
  await p.close();
}
(async () => {
  const b = await chromium.launch({ channel: "chrome", headless: true });
  try {
    for (const k of ["card", "raid", "pirate"])
      for (const m of ["normal", "reduced"]) await run(b, k, m);
  } finally {
    await b.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
