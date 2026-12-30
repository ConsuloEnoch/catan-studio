const { chromium } = require("playwright");
const fs = require("node:fs"),
  assert = require("node:assert/strict");
const data = JSON.parse(fs.readFileSync(0, "utf8"));
const base = "http://127.0.0.1:" + process.env.SEA_PORT;
const out = process.env.SEA_SHOTS || "data/qa/choices";
fs.mkdirSync(out, { recursive: true });
const errors = [];
let browser, h;
const click = async (p, s) => p.locator(s).first().click();
const doBtn = (p, k, extra = "") => click(p, '[data-do="' + k + '"]' + extra);
const capture = async (p, name) => {
  await p.waitForTimeout(150);
  await p.screenshot({ path: out + "/" + name + ".png", animations: "disabled" });
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
};
async function setup(width, height) {
  let p = await browser.newPage({
    viewport: { width, height },
    deviceScaleFactor: 1,
    reducedMotion: "reduce",
  });
  p.on("pageerror", (e) => errors.push(e.message));
  p.setDefaultTimeout(7500);
  return p;
}
async function join(p, item, n = 0) {
  await p.goto(base);
  await doBtn(p, "recover");
  await p.fill("[name=recovery]", item.code + "." + item.tokens[n]);
  await p.click("#restore-form button");
  await p.waitForSelector(".play-map");
}
async function state(item, n = 0) {
  let r = await fetch(base + "/api/rooms/" + item.code, {
    headers: { Authorization: "Bearer " + item.tokens[n] },
  });
  assert.ok(r.ok);
  return (await r.json()).state;
}
async function advanced(item, before = 0) {
  for (let j = 0; j < 50; j++) {
    let s = await state(item);
    if (s.seq > before) return s;
    await new Promise((f) => setTimeout(f, 90));
  }
  throw Error("No move committed");
}
const itemButton = (p, k) => doBtn(p, "action", '[data-kind="' + k + '"]');
async function choose(p, k) {
  await click(p, '[data-kind="' + k + '"]:not([disabled])');
}
async function delta(p, k, index) {
  await click(p, 'button.resource[data-key="' + k + '"][data-index="' + index + '"]');
}
async function main() {
  browser = await chromium.launch({ channel: "chrome", headless: true });
  h = await setup(1440, 900);
  for (const k of Object.keys(data)) {
    let item = data[k];
    if (["gold", "discard", "bank", "monopoly"].includes(k))
      await h.setViewportSize({ width: 390, height: 844 });
    else await h.setViewportSize({ width: 1440, height: 900 });
    await join(h, item);
    if (["attack", "arm", "license", "commission", "construct", "deliver", "weave"].includes(k)) {
      if (k === "construct" || k === "deliver" || k === "arm")
        await h.setViewportSize({ width: 375, height: 812 });
      await capture(h, k + "-play");
      await doBtn(h, "mission");
      await h.waitForSelector(".mission-doc");
      await capture(h, k + "-mission");
      await doBtn(h, "mission-act", '[data-kind="' + k + '"]:enabled');
      const s = await advanced(item);
      if (k === "construct") {
        assert.equal(s.winner, 0);
        await h.waitForSelector(".result");
        await capture(h, "wonder-result");
      }
      if (k === "attack") assert.ok(s.last.die >= 1 && s.last.die <= 6);
      if (k === "weave") assert.equal(s.players[0].cloth, 3);
      if (k === "license") assert.equal(s.players[0].licenses.length, 1);
      if (k === "commission") assert.notEqual(s.players[0].project, null);
      if (k === "deliver") assert.equal(s.players[0].deliveries, 1);
      if (k === "arm") assert.equal(s.players[0].arms, 1);
    } else if (k === "cloth") {
      await choose(h, "pirate");
      await click(h, '.hextarget[data-index="' + item.tile + '"]');
      await capture(h, "take-cloth");
      await doBtn(h, "victim", '[data-loot="cloth"][data-seat="1"]');
      const after = await advanced(item);
      assert.equal(after.players[0].cloth, 3);
      assert.equal(after.players[1].cloth, 2);
    } else if (k === "explore" || k === "oasis") {
      const fog = k === "explore";
      await doBtn(h, "build");
      await choose(h, fog ? "ship" : "town");
      const id = fog ? item.edge : item.node;
      const count = await h.locator(".mist-cell").count();
      await click(h, '.target[data-index="' + id + '"]');
      const after = await advanced(item);
      if (fog) {
        assert.ok(after.last.explored.length);
        await h.waitForFunction((n) => document.querySelectorAll(".mist-cell").length < n, count);
      } else assert.ok(after.last.oasis);
      await capture(h, k + "-after");
    } else if (["ship", "road", "city", "town", "buy"].includes(k)) {
      await doBtn(h, "build");
      if (k === "ship") await capture(h, "build");
      await choose(h, k);
      if (k !== "buy") {
        await capture(h, k);
        await click(h, ".target");
      }
    } else if (k === "move") {
      await choose(h, k);
      await click(h, ".target");
      await capture(h, "relocate");
      await click(h, ".target");
    } else if (["knight", "plenty", "monopoly", "paths"].includes(k)) {
      await doBtn(h, "development");
      if (k === "plenty") await capture(h, "dev");
      await doBtn(h, "dev", '[data-kind="' + k + '"]');
      if (k === "plenty") {
        await delta(h, "picked", 3);
        await delta(h, "picked", 3);
        await doBtn(h, "submit-pile");
      }
      if (k === "monopoly") {
        await capture(h, "monopoly");
        await doBtn(h, "take-all");
      }
      if (k === "paths") {
        await h.waitForSelector(".edgetarget");
        await choose(h, "ship");
        await click(h, ".target");
        await h.waitForFunction(() => document.querySelector(".prompt")?.textContent.includes("1 段"));
        await choose(h, "ship");
        await click(h, ".target");
      }
    } else if (k === "discard" || k === "gold") {
      const count = k === "gold" ? 2 : 10;
      for (let i = 0; i < count; i++) await delta(h, "picked", i < 6 ? 0 : 1);
      await capture(h, k);
      await doBtn(h, "submit-pile");
    } else if (k === "raid") {
      await choose(h, "pirate");
      await capture(h, "pirate");
      const a = (await state(item)).legal.pirate;
      const t = a.find((row) => row[1].length === 1)[0];
      await click(h, '.hextarget[data-index="' + t + '"]');
    } else if (k === "roll") {
      await itemButton(h, "roll");
    } else if (k === "bank") {
      await doBtn(h, "trade");
      await doBtn(h, "deal-bank");
      await delta(h, "give", 0);
      await delta(h, "take", 3);
      await capture(h, k);
      await doBtn(h, "submit-deal");
    } else if (k === "offer") {
      const guest = await setup(390, 844);
      await join(guest, item, 1);
      await doBtn(h, "trade");
      await doBtn(h, "deal-offer");
      await delta(h, "give", 0);
      await delta(h, "take", 2);
      await doBtn(h, "submit-deal");
      await guest.waitForSelector(".offer-view");
      await capture(guest, "offer-mobile");
      await itemButton(guest, "accept");
      await h.waitForSelector("[data-do=accept-partner]");
      await capture(h, "agree");
      await doBtn(h, "accept-partner");
      await advanced(item, 2);
      await guest.context().close();
    }
    const final = await advanced(item, k === "paths" ? 2 : 0);
    if (k === "paths") assert.equal(final.phase, "main");
    assert.equal(
      final.last.kind,
      { offer: "confirm", raid: "pirate", paths: "ship", cloth: "pirate", explore: "ship", oasis: "town" }[
        k
      ] || k,
    );
    console.log(k, "OK", final.phase);
  }
  assert.deepEqual(errors, []);
  console.log("PASS action controls");
}
main()
  .catch(async (err) => {
    console.error(err.stack.slice(0, 550), errors);
    if (h) {
      await h.screenshot({ path: out + "/failure.png" }).catch(() => {});
      console.log((await h.locator("body").innerText()).slice(-420));
    }
    process.exitCode = 1;
  })
  .finally(() => browser?.close());
