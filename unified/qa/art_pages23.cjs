// All review pages are tested as offline file: URLs, including the unpacked art kit.
const path = require("node:path"),
  fs = require("node:fs"),
  assert = require("node:assert/strict");
const { pathToFileURL, fileURLToPath } = require("node:url");
const { chromium } = require("playwright");
const dest = path.resolve("build/qa/plates23");
const kit = path.resolve("build/qa", process.argv[2] || "kit-unpacked23b");
const rows = JSON.parse(fs.readFileSync(path.join(kit, "index.json")));
const absolute = (f) => pathToFileURL(path.resolve(f)).href;
const issues = [];
const shot = async (p, name) => {
  await p.waitForTimeout(120);
  await p.screenshot({ path: path.join(dest, name + ".png"), animations: "disabled" });
};
async function fits(p, name) {
  const bad = await p.evaluate(() => {
    const elements = [
      ...document.querySelectorAll(
        "main,nav,.entry,.caption,.actions,.bar,.modes,.themes,.chapter,.ref,.controls,.head,dialog[open]",
      ),
    ];
    return elements
      .filter((el) => el.clientWidth && el.scrollWidth > el.clientWidth + 2)
      .map((el) => [el.className, el.scrollWidth - el.clientWidth]);
  });
  assert.deepEqual(bad, [], name + " " + JSON.stringify(bad.slice(0, 4)));
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
}
async function drawings(p, folder) {
  await p.setViewportSize({ width: 1280, height: 780 });
  await p.goto(absolute(path.join(folder, "航海素材图鉴.html")));
  await p.waitForSelector(".entry");
  const all = await p.evaluate(async () => {
    const links = [];
    await Promise.all([...document.querySelectorAll("main img")].map((img) => img.decode()));
    for (const b of document.querySelectorAll(".entry")) {
      b.click();
      const q = (id) => document.getElementById(id);
      const img = b.querySelector("img");
      links.push({
        art: q("original").href,
        sheet: q("atlas").href,
        file: q("save").href,
        preview: img.src,
        w: img.naturalWidth,
        h: img.naturalHeight,
      });
      q("close").click();
    }
    return links;
  });
  assert.equal(new Set(all.map((a) => a.file)).size, 96);
  assert.equal(new Set(all.map((a) => a.art)).size, 12);
  assert.equal(new Set(all.map((a) => a.sheet)).size, 14);
  const manifest = new Map(rows.map((a) => [absolute(path.join(folder, a.file)), a]));
  for (const pic of all) {
    assert.equal(pic.file, pic.preview);
    assert.ok(pic.w > 0 && pic.h > 0);
    const entry = manifest.get(pic.file);
    assert.ok(entry && pic.sheet.endsWith(entry.sheet));
    for (const url of [pic.file, pic.art, pic.sheet])
      assert.ok(fs.statSync(fileURLToPath(url)).size > 1500, url);
    assert.ok(
      fs.readFileSync(fileURLToPath(pic.file)).equals(fs.readFileSync(path.join(kit, entry.file))),
    );
  }
  await p.locator("#skin").selectOption("futurism");
  assert.equal(await p.locator(".entry").count(), 25);
  await p.locator("#find").fill("海蚀");
  assert.equal(await p.locator(".entry").count(), 2);
  await p.locator('[data-group="cargo"]').click();
  await p.locator("#clear").click();
  assert.equal(await p.locator(".entry").count(), 96);
  await p.locator(".shade").first().click();
  assert.ok(await p.locator("body.light").isVisible());
  await p.locator(".entry").first().click();
  await p.keyboard.press("ArrowRight");
  const url = await p.locator("#save").getAttribute("href");
  assert.equal(url, "individual/futurism/fleet/red.png");
  const [opened] = await Promise.all([p.context().waitForEvent("page"), p.locator("#save").click()]);
  await opened.waitForLoadState();
  assert.equal(opened.url(), absolute(path.join(folder, url)));
  assert.ok(
    await opened
      .locator("img")
      .first()
      .evaluate((img) => img.naturalWidth === 210),
  );
  await opened.close();
  assert.ok(await p.locator("#detail").isVisible());
  assert.equal(await p.locator("#save").getAttribute("href"), url);
  await p.keyboard.press("Escape");
  await p.locator(".shade").first().click();
  for (const [width, height] of [
    [320, 680],
    [390, 844],
    [768, 820],
    [844, 390],
    [1280, 780],
  ]) {
    await p.setViewportSize({ width, height });
    await fits(p, "catalog " + width);
    if (width === 1280) await shot(p, "art-catalog");
    await p.locator(".entry").first().click();
    await p.locator("#picture").evaluate((i) => i.decode());
    await fits(p, "catalog open " + width);
    await p.locator("#close").click();
  }
  console.log(
    "Catalog",
    path.basename(folder),
    "96 PNGs, 12 original sheets, 14 atlases, filters, previous/next, exact PNG in new tab",
  );
}
async function compare(p) {
  await p.goto(absolute("docs/2.3.0/航海美术对照.html"));
  const ready = async () => {
    await p.waitForSelector("#viewer[aria-busy=false]");
    assert.equal(await p.locator("#status").isVisible(), false);
    assert.ok(
      await p.evaluate(
        () =>
          document.querySelector("#old").naturalWidth === 1202 &&
          document.querySelector("#now").naturalHeight === 728,
      ),
    );
  };
  await ready();
  const seen = new Set();
  const q = p.locator("#range");
  for (const [width, height] of [
    [1440, 900],
    [1280, 720],
    [1126, 770],
    [860, 820],
    [390, 844],
    [320, 680],
  ]) {
    await p.setViewportSize({ width, height });
    await fits(p, "comparator " + width);
    await shot(p, "review-" + width);
  }
  await p.setViewportSize({ width: 1440, height: 900 });
  for (const button of await p.locator(".chapter").all()) {
    await button.click();
    for (const style of await p.locator("[data-skin]").all()) {
      await style.click();
      await ready();
      const now = await p.locator("#now").getAttribute("src");
      const old = await p.locator("#old").getAttribute("src");
      assert.equal(now.replace("-after", "-before"), old);
      seen.add(now);
    }
  }
  assert.equal(seen.size, 27);
  await p.locator("[data-value='0']").click();
  assert.equal(await q.inputValue(), "0");
  await p.locator("[data-value='100']").click();
  assert.equal(await q.inputValue(), "100");
  assert.equal(
    await p.locator("#png").getAttribute("href"),
    await p.locator("#old").getAttribute("src"),
  );
  await p.locator("[data-value='50']").click();
  await q.focus();
  await p.keyboard.press("ArrowRight");
  assert.equal(await q.inputValue(), "51");
  const { x, y, width, height } = await q.boundingBox();
  await p.mouse.move(x + width * 0.51, y + height * 0.5);
  await p.mouse.down();
  await p.mouse.move(x + width * 0.76, y + height * 0.5, { steps: 8 });
  await p.mouse.up();
  assert.ok(Math.abs(Number(await q.inputValue()) - 76) <= 2);
  await q.dblclick();
  assert.equal(await q.inputValue(), "50");
  for (const url of await p.locator("a").evaluateAll((els) => els.map((a) => a.href)))
    assert.ok(fs.existsSync(fileURLToPath(url)), url);
  console.log(
    "Compared all",
    seen.size,
    "live pairs, 6 layouts, slider, endpoint shortcuts, keyboard, reset, offline links",
  );
}
(async () => {
  const b = await chromium.launch({ channel: "chrome", headless: true });
  try {
    const p = await b.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
    p.on("pageerror", (e) => issues.push(e.message));
    p.on("request", (req) => {
      if (!req.url().startsWith("file:")) issues.push(req.url());
    });
    p.on("requestfailed", (req) => {
      if (req.failure()?.errorText !== "net::ERR_ABORTED") issues.push(req.url());
    });
    p.setDefaultTimeout(10000);
    try {
      await drawings(p, path.resolve("artwork"));
      await drawings(p, kit);
      await compare(p);
      assert.deepEqual(issues, []);
    } catch (e) {
      await shot(p, "failed-review");
      throw e;
    }
  } finally {
    await b.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
