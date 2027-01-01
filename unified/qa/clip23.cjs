// Each shot is from the real release. No in-game art or text is composited onto the capture.
const fs = require("node:fs"),
  path = require("node:path"),
  assert = require("node:assert/strict");
const { chromium } = require("playwright");
const { record: capture, video, parts, dir } = require("./clip22.cjs");
async function record(browser, id, row, run) {
  if (
    process.env.RESUME_CLIP &&
    !process.env.RESUME_CLIP.split(",").includes(id) &&
    fs.existsSync(path.join(dir, id + ".mp4"))
  ) {
    parts.push("file '" + id + ".mp4'");
    return;
  }
  return capture(browser, id, row, run);
}
const { call } = require("./mobile.cjs");
const t = JSON.parse(fs.readFileSync(process.env.ART_FIXTURES));
(async () => {
  const b = await chromium.launch({ channel: "chrome", headless: true });
  try {
    await record(
      b,
      "harbour",
      { sea: true, lobby: true, quiet: true, route: "/sea/" },
      async (p, press) => {
        await press("[data-do=picker]", 1850);
        await press("[data-do=scene][data-value=SC_PIRI]", 1150);
        await p.waitForSelector(".chart-top [data-illustration=SC_PIRI]");
      },
    );
    await record(b, "citadel", t.SC_PIRI, async (p, press) => {
      const original = await p.locator(".play-map").boundingBox();
      await press(".map-tools [data-do=expand]", 1550);
      const full = await p.locator(".play-map").boundingBox();
      assert.ok(full.width > original.width && full.height > original.height);
      await press(".map-tools [data-do=zoom-in]", 1200);
      await press(".map-tools [data-do=recenter]", 600);
      assert.equal(await p.locator(".fort-mark").count(), 4);
    });
    await record(b, "loom", { ...t.SC_CLVI, theme: "minimal" }, async (p, press) => {
      await press(".mission-bar", 1340);
      await press("#modal [data-do=dismiss]", 990);
    });
    await record(b, "knight", { ...t.move, theme: "futurism" }, async (p, press) => {
      await press(".action-row [data-kind=move]", 330);
      await press(".edgetarget", 410);
      await p.waitForSelector(".origin");
      await press(".edgetarget", 1260);
      const v = await call(t.move.url, null, t.move.token);
      assert.equal(v.state.last.kind, "move");
      await press("#desk-hand .dev-button", 490);
      await press(".dev-row[data-kind=knight]", 1130);
      await press(".action-row [data-kind=pirate]", 460);
      const options = await p.locator(".hextarget").evaluateAll((nodes) =>
        nodes.map((el) => {
          const r = el.getBoundingClientRect();
          return [
            Number(el.dataset.index),
            Math.hypot(r.x + r.width / 2 - 890, r.y + r.height / 2 - 524),
          ];
        }),
      );
      const menu = (await call(t.move.url, null, t.move.token)).state.legal.pirate;
      const good = options.filter(([n]) => menu.find(([idx]) => idx === n)?.[1]?.length === 1);
      const target = (good.length ? good : options).sort((a, b) => a[1] - b[1])[0][0];
      await press('.hextarget[data-index="' + target + '"]', 1850);
      const after = await call(t.move.url, null, t.move.token);
      assert.equal(after.state.pirate, target);
    });
    await record(b, "unfurl", t.reveal, async (p, press) => {
      const before = await p.locator(".mist-cell").count();
      await press(".action-row [data-do=build]", 840);
      await press(".build-row[data-kind=ship]", 660);
      await press('.edgetarget[data-index="' + t.reveal.edge + '"]', 1950);
      const after = await p.locator(".mist-cell").count();
      assert.ok(after < before);
      console.log("Revealed", before - after, "fog cells");
    });
    fs.writeFileSync(path.join(dir, "chapters.txt"), parts.join("\n") + "\n");
    video(
      "-f",
      "concat",
      "-safe",
      "0",
      "-i",
      "chapters.txt",
      "-c",
      "copy",
      "-movflags",
      "+faststart",
      "demo.mp4",
    );
  } finally {
    await b.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
