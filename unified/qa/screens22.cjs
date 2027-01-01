const { chromium } = require("playwright");
const { fixture, root, out } = require("./mobile.cjs");
const path = require("node:path"),
  assert = require("node:assert/strict");
async function screenshots() {
  const b = await chromium.launch({ channel: "chrome", headless: true });
  const errors = [];
  const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
  p.setDefaultTimeout(9000);
  p.on("pageerror", (e) => {
    console.log(e.stack);
    errors.push(e.message);
  });
  p.on("console", (m) => {
    if (m.type() === "error") console.log(m.text().slice(0, 170));
  });
  p.on("response", (r) => {
    if (r.status() >= 400) console.log(r.url(), r.status());
  });
  const shot = async (name, width = 1440, height = 900, fullPage = false) => {
    await p.setViewportSize({ width, height });
    await p.waitForTimeout(410);
    await p.screenshot({ path: path.join(out, name + ".png"), animations: "disabled", fullPage });
    console.log(
      name,
      await p.evaluate(() => [
        document.documentElement.scrollWidth - innerWidth,
        document.querySelectorAll(".player-state-box").length,
        document.querySelector(".decision-clock")?.textContent,
        document.querySelector(".play-map, .board-container")?.getBoundingClientRect().height,
      ]),
    );
  };
  try {
    for (const sea of [true, false]) {
      const id = sea ? "sea" : "classic";
      await p.goto(root + (sea ? "/sea/" : "/"));
      await p.waitForSelector(".common-settings");
      await p.getByRole("button", { name: "3 人局", exact: true }).click();
      await p.locator(".limit-select select").selectOption("120");
      await shot(id + "-home", 1440, 900, true);
      await shot(id + "-home-390", 390, 844, true);
      await p
        .locator(sea ? "#start-btn" : "button:has-text('开始对局')")
        .first()
        .click();
      await p.waitForSelector(sea ? ".play-map" : ".board");
      await shot(id + "-solo", 1440, 900);
      await shot(id + "-solo-390", 390, 844);
      const r = await fixture(sea, "SC_NSHO", "medium");
      await p.evaluate((r) => localStorage.setItem(r.seatKey, r.token), r);
      await p.goto(root + r.route);
      await p.waitForSelector(".chat-trigger");
      await shot(id + "-room", 1440, 900);
      await shot(id + "-room-320", 320, 680);
      await shot(id + "-room-844", 844, 390);
      await shot(id + "-room-390", 390, 844);
      await p.locator(".chat-trigger").click();
      await p.locator("textarea").first().fill("先等等，我想换一张木材");
      await shot(id + "-chat-390", 390, 844);
      await shot(id + "-chat", 1440, 900);
    }
    assert.equal(errors.length, 0);
  } catch (e) {
    console.log("body", (await p.locator("body").innerText()).slice(0, 350));
    await p.screenshot({ path: path.join(out, "fail.png") });
    throw e;
  } finally {
    await b.close();
  }
}
screenshots().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
