// Measure the impact centre on the rendered SVG, including zoom and rotation.
const { chromium } = require("playwright");
const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path");
const out = path.resolve("build/qa/impact23");
fs.mkdirSync(out, { recursive: true });
const data = [];
(async () => {
  const b = await chromium.launch({ channel: "chrome", headless: true });
  try {
    for (const [width, height, kind, theme, zoom] of [
      [1366, 768, "raid", "mucha", 0],
      [1440, 900, "pirate", "futurism", 1],
      [390, 844, "raid", "minimal", 1],
      [390, 844, "pirate", "mucha", 1],
      [844, 390, "raid", "mucha", 0],
      [1280, 780, "pirate", "minimal", 2],
    ]) {
      const p = await b.newPage({
        viewport: { width, height },
        isMobile: width < 1000,
        hasTouch: width < 1000,
      });
      p.setDefaultTimeout(6500);
      await p.addInitScript((t) => localStorage.setItem("catan-studio.board-theme", t), theme);
      await p.goto("http://127.0.0.1:15864/capture/" + kind);
      await p.waitForSelector(".hextarget");
      if (kind === "pirate") await p.locator('.action-row [data-kind="pirate"]').click();
      for (let j = 0; j < zoom; j++) await p.locator('[data-do="zoom-in"]').click();
      await p.waitForTimeout(250);
      const candidates = await p.locator(".hextarget").evaluateAll((nodes) =>
        nodes.map((el) => {
          const r = el.getBoundingClientRect();
          const x = r.left + r.width / 2,
            y = r.top + r.height / 2;
          const map = el.closest(".play-map").getBoundingClientRect();
          return {
            x,
            y,
            index: Number(el.dataset.index),
            ok: !!document.elementFromPoint(x, y)?.closest(".hextarget"),
            dist: Math.hypot(x - map.left - map.width / 2, y - map.top - map.height / 2),
          };
        }),
      );
      const goal = candidates.filter((c) => c.ok).sort((a, b) => a.dist - b.dist)[1];
      assert.ok(goal);
      const selector = '.hextarget[data-index="' + goal.index + '"]';
      await p.locator(selector).click();
      const choose = p.locator("#modal[open] [data-do=victim]");
      if (await choose.count()) await choose.first().click();
      await p.waitForSelector(".raid-impact", { state: "attached" });
      const samples = await p.evaluate(() => {
        const wave = document.querySelector(".raid-impact");
        const anim = wave.getAnimations()[0];
        const pawn = wave.parentNode.querySelector("[data-pawn]");
        const move = pawn.getAnimations().find((a) => a.effect.getTiming().duration === 690);
        anim.pause();
        move.pause();
        const coords = (el) => {
          const r = el.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width };
        };
        const pos = [];
        for (const t of [430, 530, 660, 780]) {
          move.currentTime = Math.min(t, 688);
          anim.currentTime = t;
          pos.push(coords(wave.firstElementChild));
        }
        anim.currentTime = 533;
        return pos;
      });
      const error = Math.max(...samples.map((pt) => Math.hypot(pt.x - goal.x, pt.y - goal.y)));
      console.log(kind, theme, width, height, "zoom", zoom, "drift", error.toFixed(2));
      data.push({ kind, theme, width, height, zoom, error });
      await p.screenshot({ path: path.join(out, kind + "-" + width + "-" + theme + ".png") });
      assert.ok(error < 2, JSON.stringify({ goal, samples }));
      await p.close();
    }
    fs.writeFileSync(path.join(out, "centres.json"), JSON.stringify(data, null, 2));
  } finally {
    await b.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
