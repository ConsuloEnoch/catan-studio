// Exercise a complete practice round including a private hint and a replay fork.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { chromium } = require("playwright");
const root = "http://127.0.0.1:" + process.env.SEA_PORT;
const dir = process.env.SEA_SHOTS || "data/qa/solo";
fs.mkdirSync(dir, { recursive: true });
let browser, p;
async function boot() {
  browser = await chromium.launch({ channel: "chrome", headless: true });
  p = await browser.newPage({ viewport: { width: 1366, height: 768 }, reducedMotion: "reduce" });
  p.setDefaultTimeout(12000);
  const trouble = [];
  p.on("pageerror", (e) => trouble.push(e.message));
  p.on("response", (r) => {
    if (r.status() >= 400) trouble.push(r.url().split("?")[0] + ":" + r.status());
  });
  const shot = async (name) => {
    await p.waitForTimeout(300);
    await p.screenshot({ path: dir + "/" + name + ".png", fullPage: true });
  };
  const action = async (n) =>
    p
      .locator('[data-do="' + n + '"]:visible')
      .first()
      .click();
  await p.goto(root);
  await p.locator("[data-do=mode][data-value=solo]").click();
  await p.locator("[data-do=picker]").click();
  const scene = process.env.SEA_SCENE || "SC_4ISL";
  const size = process.env.SEA_SIZE || "medium";
  await p.locator('[data-do="scene"][data-value="' + scene + '"]').click();
  await p.locator('[data-do="scale"][data-value="' + size + '"]').click();
  const heading = await p.innerText(".chart-top h1");
  const scaleTitle = await p.innerText('[data-do="scale"][aria-pressed=true]');
  await p.fill("#nickname", "南风");
  await p.locator('select[data-bot="3"]').selectOption("captain");
  await p.locator("input[data-setting=fast]+span").click();
  if (!(await p.locator("input[data-setting=show]").isChecked()))
    await p.locator("input[data-setting=show]+span").click();
  await shot("start");
  await p.click("#start-btn");
  await p.waitForSelector(".sitetarget");
  assert.ok((await p.innerText(".mission-bar")).includes(heading));
  await action("hint");
  await p.waitForSelector(".hinted");
  await shot("hint");
  assert.ok((await p.locator(".feed .game-notice").innerText()).includes("建议"));
  await p.locator(".sitetarget:has(.hinted)").click();
  await p.locator(".edgetarget").first().click();
  await p.waitForSelector(".sitetarget");
  await p.locator(".sitetarget").first().click();
  await p.locator(".edgetarget").first().click();
  await p.waitForFunction(() => document.querySelector(".turn-chip")?.innerText.includes("回合"));
  const code = p.url().split("/").at(-1);
  await action("auto");
  await p.waitForFunction(() => document.querySelector(".action-row")?.textContent.includes("接管"));
  await p.waitForTimeout(1300);
  await action("auto");
  await p.waitForFunction(() => !document.querySelector(".action-row")?.textContent.includes("接管"));
  await p.reload();
  await p.waitForSelector(".play-map");
  if (await p.locator("dialog[open]").count()) await action("dismiss");
  await shot("mid");
  await action("auto");
  await p.waitForSelector(".result", { timeout: 125000 });
  await shot("complete");
  await p.click('.result [data-do="review"]');
  await p.waitForSelector("#scrub");
  await action("playback");
  await p.waitForTimeout(1100);
  await action("playback");
  await p.locator("#scrub").click({ position: { x: 165, y: 15 } });
  await p.waitForTimeout(380);
  await shot("review");
  await action("fork");
  await p.waitForURL((url) => url.pathname.includes("/room/") && !url.pathname.endsWith(code));
  await p.waitForSelector(".play-map");
  assert.ok((await p.innerText(".mission-bar")).includes(heading));
  assert.ok((await p.innerText(".top-center")).includes(scaleTitle));
  await shot("fork");
  if (await p.locator("dialog[open]").count()) await action("dismiss");
  await action("home");
  await p.waitForSelector('[data-do="resume"][data-code="' + code + '"]');
  await p
    .locator('[data-do="resume"][data-code="' + code + '"]')
    .first()
    .click();
  await p.waitForSelector(".result");
  assert.deepEqual(trouble, []);
  console.log(
    "PASS solo",
    scene,
    size,
    "opening recommendation, automation and takeover, score, replay, fork and original restore",
  );
}
boot()
  .catch(async (err) => {
    console.error(err.stack.slice(0, 560));
    if (p) {
      await p.screenshot({ path: dir + "/failure.png" });
      console.error((await p.locator("body").innerText()).slice(-240));
    }
    process.exitCode = 1;
  })
  .finally(() => browser?.close());
