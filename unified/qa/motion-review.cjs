// View each captured filmstrip and its individual frames together at a readable scale.
const fs = require("node:fs"),
  path = require("node:path"),
  { pathToFileURL } = require("node:url");
const { chromium } = require("playwright");
const base = path.resolve("build/qa", process.argv[2] || "motion-final");
(async () => {
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try {
    const page = await browser.newPage({
      viewport: { width: 1392, height: 900 },
      deviceScaleFactor: 1,
    });
    for (const kind of ["raid", "card", "pirate"]) {
      for (const mode of ["normal", "reduced"]) {
        const folder = path.join(base, kind, mode);
        const report = path.join(folder, "report.json");
        if (!fs.existsSync(report)) continue;
        const data = JSON.parse(fs.readFileSync(report));
        const files = fs.readdirSync(folder).filter((x) => /^frame-\d+\.png$/.test(x));
        console.log(
          kind,
          mode,
          "duration",
          data.durationMs,
          "frames",
          files.length,
          "timings",
          [...new Set(data.animations.map((a) => a.duration))].join(","),
          "flags",
          data.findings.reduce((s, x) => {
            s[x.kind] = (s[x.kind] || 0) + 1;
            return s;
          }, {}),
        );
        const html =
          '<html><body style="width:1392px;margin:0;color:white;background:#081c28"><div style="display:grid;grid-template-columns:repeat(4,1fr);gap:4px">' +
          files
            .map(
              (f, i) => "<div>" + i + '<img style="display:block;width:100%" src="' + f + '"></div>',
            )
            .join("") +
          '</div><img style="display:block;width:100%;max-height:280px;object-fit:contain" src="filmstrip.png"></body></html>';
        const file = path.join(folder, "frames.html");
        fs.writeFileSync(file, html);
        await page.goto(pathToFileURL(file).href);
        await page.evaluate(
          async () => await Promise.all([...document.images].map((x) => x.decode())),
        );
        await page.screenshot({ path: path.join(folder, "preview.png"), fullPage: true });
      }
    }
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
