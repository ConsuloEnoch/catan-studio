// Run after qa/seed22.py. No credentials from normal play are read.
const { chromium, webkit } = require("playwright");
const { root, out, call, delay } = require("./mobile.cjs");
const fs = require("node:fs"),
  path = require("node:path"),
  assert = require("node:assert/strict");
const rooms = JSON.parse(fs.readFileSync("build/qa/ui-fixtures.json", "utf8"));
const colors = ["RED", "BLUE", "ORANGE", "WHITE"];
const errors = [];
let b, current;
const get = (f, key = f.token) => call(f.url, null, key);
const act = (f, state, a, key = f.token) =>
  call(
    f.url + (f.sea ? "/command" : "/actions"),
    f.sea
      ? { command: "act", action: a, revision: state.revision }
      : { action: a, state_index: state.state.state_index },
    key,
  );
const seq = (f, v) => (f.sea ? v.state.seq : v.state.state_index);
const loc = (p, sel) => p.locator(sel).first();
const click = (p, sel) => loc(p, sel).click();
const body = (p) => p.locator("body").innerText();
async function shot(p, id, w, h) {
  if (w) await p.setViewportSize({ width: w, height: h });
  if (w) await delay(270);
  await p.screenshot({ path: path.join(out, id + ".png"), scale: "css" });
  const over = await p.evaluate(() => ({
    page: document.documentElement.scrollWidth - innerWidth,
    panel: [
      ...document.querySelectorAll(
        ".order-content,.common-settings,.hand-strip,.action-row,.game-topline,.studio-header,.topbar",
      ),
    ]
      .filter((x) => x.clientWidth > 0 && x.scrollWidth - x.clientWidth > 3)
      .map((x) => [x.className, x.clientWidth, x.scrollWidth]),
  }));
  if (over.page || over.panel.length) console.warn("Overflow", id, over);
}
async function open(f, opts = {}, token = f.token) {
  const p = await b.newPage({ viewport: { width: 1440, height: 900 }, ...opts });
  current = p;
  if (process.env.TEST_WEBKIT === "1") await require("./loopback.cjs")(p.context(), root);
  p.setDefaultTimeout(8500);
  p.on("pageerror", (e) => {
    console.log(e.stack);
    errors.push(e.message);
  });
  p.on("response", (r) => {
    if (r.status() >= 400) {
      console.log(r.url().split("?")[0], r.status());
      errors.push(String(r.status()));
    }
  });
  await p.addInitScript(
    ({ key, token, pcmOnly }) => {
      if (pcmOnly) Object.defineProperty(window, "AudioContext", { value: undefined });
      localStorage.setItem(key, token);
      localStorage.setItem("catan-studio.roomPace", "instant");
      window.notes = [];
      window.audios = [];
      const original = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = function () {
        const attempt = { start: Date.now(), src: this.src.split(":")[0] };
        window.audios.push(attempt);
        const played = original.call(this);
        played?.then(
          () => {
            attempt.ok = true;
            attempt.duration = this.duration;
          },
          (e) => {
            attempt.reason = e.name;
          },
        );
        return played;
      };
      if (window.AudioContext) {
        const fn = AudioContext.prototype.createOscillator;
        AudioContext.prototype.createOscillator = function () {
          const result = fn.call(this),
            set = result.frequency.setValueAtTime.bind(result.frequency);
          result.frequency.setValueAtTime = (value, time) => {
            window.notes.push(value);
            return set(value, time);
          };
          return result;
        };
      }
    },
    { key: f.seatKey, token, pcmOnly: process.env.TEST_PCM === "1" },
  );
  await p.goto(root + f.route);
  await p.waitForSelector(".chat-trigger");
  await p.waitForSelector(f.sea ? ".play-map .map-svg" : ".board");
  return p;
}
async function confirmStep(f, i) {
  let result;
  for (let n = 0; n < 40; n++) {
    result = await get(f);
    if (seq(f, result) > i) return result;
    await delay(100);
  }
  throw Error("Action did not advance " + i);
}
async function chat(f, label, mobile) {
  const p = await open(
    f,
    mobile ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : {},
  );
  const other = f.keys.find((k) => k !== f.token);
  const q = await open(f, {}, other);
  current = p;
  await click(p, ".chat-trigger");
  const input = p.locator(".chat-compose textarea");
  await input.fill("第一行\n写到一半的中文拼音 shan");
  await input.evaluate((el) => {
    el.setSelectionRange(5, 8);
    el.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true, data: "山" }));
    window.composer = el;
  });
  await input.press("Enter");
  assert.equal((await get(f)).chat.length, 0);
  const initial = await get(f);
  const answer = f.sea ? { kind: "end" } : [colors[f.index], "END_TURN", null];
  await act(f, initial, answer);
  await click(q, ".chat-trigger");
  await q.locator(".chat-compose textarea").fill("等一下，想换点羊毛");
  await q.locator(".chat-compose textarea").press("Enter");
  await p.waitForSelector(".chat-text:has-text('羊毛')");
  await delay(350);
  let info = await input.evaluate((el) => ({
    active: el === document.activeElement,
    same: el === window.composer,
    value: el.value,
    start: el.selectionStart,
    end: el.selectionEnd,
    notes: window.notes,
  }));
  console.log(label, "after turn", info);
  assert.ok(info.active && info.same);
  assert.equal(info.value, "第一行\n写到一半的中文拼音 shan");
  assert.equal(info.start, 5);
  assert.equal(info.end, 8);
  await input.evaluate((el) =>
    el.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true })),
  );
  const pcm = await p.evaluate(() => typeof AudioContext === "undefined");
  if (pcm) {
    const clips = await p.evaluate(() => window.audios);
    console.log("PCM:", clips);
    if (process.env.TEST_WEBKIT === "1" && clips.some((f) => f.reason === "NotSupportedError")) {
      assert.equal(await p.locator(".chat-audio").isDisabled(), true);
      assert.equal(await p.locator(".chat-audio").innerText(), "无音频");
      console.log("WebKit no decoder: verified explicit unavailable state and uninterrupted input.");
      await input.fill("无法播放音频时仍可聊天");
      await input.press("Enter");
      await q.waitForSelector(".chat-text:has-text('仍可聊天')");
      await p.close();
      await q.close();
      return;
    }
    assert.equal(clips.filter((f) => f.ok && f.duration > 0.27 && f.duration < 0.29).length, 1);
  } else assert.deepEqual(info.notes, [740, 988]);
  await click(p, ".chat-audio");
  assert.equal(await p.locator(".chat-audio").getAttribute("aria-pressed"), "false");
  await q.locator(".chat-compose textarea").fill("第二条消息");
  await q.locator(".chat-compose textarea").press("Enter");
  await p.waitForSelector(".chat-text:has-text('第二条')");
  await delay(250);
  if (pcm)
    assert.equal(await p.evaluate(() => window.audios.filter((f) => f.duration > 0.27).length), 1);
  else assert.deepEqual(await p.evaluate(() => window.notes), [740, 988]);
  await input.fill("已经收到");
  await input.press("Enter");
  await q.waitForSelector(".chat-text:has-text('已经收到')");
  await shot(p, label + "-after-turn");
  await p.reload();
  await click(p, ".chat-trigger");
  assert.equal(await p.locator(".chat-audio").getAttribute("aria-pressed"), "false");
  assert.equal(await p.locator(".chat-row").count(), 3);
  assert.deepEqual(await p.evaluate(() => window.notes), []);
  await p.close();
  await q.close();
  console.log("PASS", label, "IME, focus, selection, independent message sounds, send and reload");
}
async function deal(f, label) {
  const p = await open(f);
  const pick = (kind) =>
    click(
      p,
      f.sea
        ? ".action-row [data-do=" + kind + "]"
        : ".actions-toolbar button:has-text('" + (kind === "trade" ? "交易" : "建造") + "')",
    );
  if (f.sea) {
    await p.locator(".map-tools [data-do=expand]").click();
    await p.waitForSelector(".table-shell.expanded");
    for (const [w, h] of [
      [1440, 900],
      [1121, 660],
      [1280, 720],
    ]) {
      await shot(p, label + "-expanded-" + w, w, h);
      const extra = await p.locator("#desk-hand").evaluate((e) => e.scrollWidth - e.clientWidth);
      assert.ok(extra <= 2, "long hand " + w + " " + extra);
    }
    await p.locator(".chat-trigger").first().click();
    await p.waitForSelector(".chat-side textarea");
    await p.waitForTimeout(200);
    await shot(p, label + "-expanded-chat");
    assert.ok(await p.locator("#desk-hand").evaluate((e) => e.scrollWidth <= e.clientWidth + 2));
    await p.locator(".chat-trigger").first().click();
    await p.waitForSelector(".chat-side", { state: "hidden" });
    await p.locator(".map-tools [data-do=expand]").click();
  }
  await shot(p, label + "-active", 1440, 900);
  await shot(p, label + "-active390", 390, 844);
  await shot(p, label + "-active320", 320, 680);
  await shot(p, label + "-active844", 844, 390);
  await p.setViewportSize({ width: 1440, height: 900 });
  await pick("build");
  await p.waitForSelector(".build-row");
  await shot(p, label + "-cost", 1440, 900);
  await shot(p, label + "-cost320", 320, 680);
  assert.equal(await p.locator(".build-row").count(), f.sea ? 5 : 4);
  assert.ok(await p.locator(".build-row[data-kind=city]").isEnabled());
  await click(p, ".dismiss-order");
  await pick("trade");
  await p.waitForSelector(".order-modes");
  const add = (side, k) =>
    click(p, '[data-side="' + side + '"][data-resource="' + k + '"] .order-resource');
  await add("give", "WOOD");
  await add("give", "WOOD");
  await add("take", "BRICK");
  await add("take", "SHEEP");
  await shot(p, label + "-market320", 320, 680);
  await shot(p, label + "-market", 1440, 900);
  const before = await get(f);
  const start = seq(f, before);
  await click(p, ".order-primary");
  const next = await confirmStep(f, start);
  assert.equal(seq(f, next) - start, f.sea ? 1 : 2);
  await p.waitForSelector(".bottom-dock .card-delta");
  await shot(p, label + "-bank");
  await pick("trade");
  await click(p, ".order-modes button:nth-child(2)");
  await add("give", "BRICK");
  await add("take", "ORE");
  await click(p, ".order-primary");
  let offer = await confirmStep(f, seq(f, next));
  const seat = f.sea ? (f.index + 1) % 3 : colors.indexOf(offer.state.current_color);
  const friend = await open(f, { viewport: { width: 390, height: 844 } }, f.keys[seat]);
  if (!(await friend.locator(".order-reply").count()))
    await click(friend, "button:has-text('查看桌面报价')");
  await shot(friend, label + "-reply", 390, 844);
  await click(friend, ".order-reply .order-primary");
  offer = await confirmStep(f, seq(f, offer));
  if (!f.sea) {
    const key = f.keys[colors.indexOf(offer.state.current_color)];
    const s = await get(f, key);
    const decline = s.state.current_playable_actions.find((a) => a[1] === "REJECT_TRADE");
    offer = await act(f, s, decline, key);
  }
  current = p;
  await p.waitForSelector(".order-answer .order-primary");
  await click(p, ".order-answer .order-primary");
  await confirmStep(f, seq(f, offer));
  await friend.close();
  await pick("build");
  await click(p, ".build-row[data-kind=city]");
  const site = f.sea ? ".sitetarget" : ".node.build-target";
  await p.waitForSelector(site);
  const prior = await get(f);
  await loc(p, site).press("Enter");
  const built = await confirmStep(f, seq(f, prior));
  assert.equal(
    f.sea ? built.state.last.kind : built.state.action_records.at(-1)[0][1],
    f.sea ? "city" : "BUILD_CITY",
  );
  await shot(p, label + "-city", 1366, 768);
  await p.close();
  console.log("PASS", label, "shared build, 2 bank orders, player trade, upgrade");
}
async function raid(f, label, pirate = false, reduce = false) {
  const p = await open(f, { reducedMotion: reduce ? "reduce" : "no-preference" });
  await click(p, ".sound-toggle");
  const before = await get(f);
  if (f.sea) {
    await click(p, "#desk-hand .dev-button");
    await click(p, ".dev-row[data-kind=knight]");
  } else {
    await click(p, ".actions-toolbar button:has-text('发展卡')");
    await click(p, "#use-menu-list li:has-text('骑士')");
  }
  await p.waitForSelector(".table-event.played");
  await delay(345);
  await shot(p, label + "-knight");
  const v = await confirmStep(f, seq(f, before));
  let target;
  if (f.sea) {
    const k = pirate ? "pirate" : "robber";
    if (pirate) await click(p, ".action-row [data-kind=pirate]");
    const opts = v.state.legal[k];
    const t = opts.find((o) => o[1].length === 1) ?? opts.at(-1);
    target = '.hextarget[data-index="' + t[0] + '"]';
  } else {
    await click(p, ".primary-turn-btn");
    const opts = v.state.current_playable_actions.filter((a) => a[1] === "MOVE_ROBBER");
    const a =
      opts.find(
        (a) => a[2][1] && opts.filter((b) => b[2][0].join() === a[2][0].join()).length === 1,
      ) ?? opts.at(-1);
    target = '.tile[data-coordinate="' + a[2][0].join() + '"]';
  }
  await delay(460);
  await click(p, target);
  if (await p.locator(".MuiDialog-container button:visible").count())
    await click(p, ".MuiDialog-container button:visible");
  await p.waitForSelector(".raid-impact", { state: "attached" });
  const anim = await p.evaluate(() =>
    [...document.querySelectorAll("[data-pawn]")].map((el) => [
      el.dataset.pawn,
      el.getAnimations().map((a) => a.effect.getTiming().duration),
    ]),
  );
  console.log("motion", label, anim);
  await shot(p, label + "-flight");
  await delay(reduce ? 90 : 355);
  await shot(p, label + "-impact");
  const after = await confirmStep(f, seq(f, v));
  const notes = await p.evaluate(() => window.notes);
  if (await p.evaluate(() => typeof AudioContext === "undefined")) {
    const clips = await p.evaluate(() => window.audios);
    console.log("PCM action:", clips);
    if (process.env.TEST_WEBKIT === "1" && clips.some((f) => f.reason === "NotSupportedError"))
      assert.ok(await p.locator(".sound-toggle").isDisabled());
    else assert.ok(clips.some((f) => f.ok && (reduce ? f.duration > 0.3 : f.duration > 0.72)));
  } else assert.ok(notes.includes(190) && notes.includes(147));
  assert.equal(
    anim.some((q) => q[1].includes(690)),
    !reduce,
  );
  console.log(
    label,
    "raid result",
    f.sea ? after.state.last.kind : after.state.action_records.at(-1)[0][1],
  );
  await delay(1450);
  assert.equal(await p.locator(".raid-impact, .table-event").count(), 0);
  await p.close();
}
async function dev(f, label, name) {
  const p = await open(f, { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const before = await get(f);
  const faces = { paths: "ROAD_BUILDING", monopoly: "MONOPOLY", plenty: "YEAR_OF_PLENTY" };
  if (f.sea) {
    await click(p, "#desk-hand .dev-button");
    await click(p, ".dev-row[data-kind=" + name + "]");
    if (name === "monopoly") await click(p, "#modal [data-do=take-all]");
    if (name === "plenty") {
      await click(p, '#modal [data-key=picked][data-index="0"][data-step="1"]');
      await click(p, '#modal [data-key=picked][data-index="1"][data-step="1"]');
      await click(p, "#modal [data-do=submit-pile]");
    }
  } else {
    await click(p, ".actions-toolbar button:has-text('发展卡')");
    const text = { paths: "修路卡", monopoly: "垄断卡", plenty: "丰收年" }[name];
    await click(p, "#use-menu-list li:has-text('" + text + "')");
    if (name !== "paths") {
      await click(p, ".actions-toolbar .primary-turn-btn");
      await click(p, ".resource-selector .resource-button");
    }
  }
  const after = await confirmStep(f, seq(f, before));
  await p.waitForSelector('.table-event.played .card-art[data-face="' + faces[name] + '"]');
  await delay(390);
  await shot(p, label + "-" + name + "-390");
  if (name === "paths") {
    const target = f.sea ? ".edgetarget" : ".edge.build-target";
    await p.waitForSelector(target);
    await loc(p, target).press("Enter");
    await confirmStep(f, seq(f, after));
  }
  await p.close();
  console.log("PASS", label, "development", name);
}
async function ship(f) {
  const p = await open(f);
  const before = await get(f);
  await click(p, ".action-row [data-kind=move]");
  await loc(p, ".edgetarget").press("Enter");
  await p.waitForSelector(".origin");
  await loc(p, ".edgetarget").press("Enter");
  const moved = await confirmStep(f, seq(f, before));
  assert.equal(moved.state.last.kind, "move");
  await click(p, ".action-row [data-do=build]");
  await click(p, ".build-row[data-kind=ship]");
  await loc(p, ".edgetarget").press("Enter");
  const built = await confirmStep(f, seq(f, moved));
  assert.equal(built.state.last.kind, "ship");
  assert.equal(
    await p.locator(".edge-piece .ship-model").count(),
    built.state.links.filter((v) => v < 0).length,
  );
  await p.waitForTimeout(730);
  await shot(p, "ships", 1600, 980);
  await p.close();
  console.log("PASS move ship, build ship, ship count");
}
async function run() {
  b = await (process.env.TEST_WEBKIT === "1"
    ? webkit.launch({ headless: true })
    : chromium.launch({ channel: process.env.CHROME_CHANNEL || "chrome", headless: true }));
  try {
    const all = process.argv[4] || "chat deal raid cards boats";
    if (all.includes("cards")) {
      for (const k of ["paths", "monopoly", "plenty"]) {
        await dev(rooms["sea-" + k], "sea", k);
        await dev(rooms["classic-" + k], "classic", k);
      }
    }
    if (all.includes("boats")) await ship(rooms.vessels);
    if (all.includes("chat")) {
      await chat(rooms.chat, "sea-chat", true);
      await chat(rooms.chatClassic, "classic-chat", false);
    }
    if (all.includes("deal")) {
      await deal(rooms.sea, "sea");
      await deal(rooms.classic, "classic");
    }
    if (all.includes("raid")) {
      await raid(rooms.sea, "sea");
      await raid(rooms.classic, "classic");
      await raid(rooms.pirate, "pirate", true);
      await raid(rooms.reduced, "reduced", true, true);
    }
    assert.deepEqual(errors, []);
  } catch (e) {
    if (current && !current.isClosed()) {
      console.log("last page", (await body(current)).slice(-680));
      await current.screenshot({ path: path.join(out, "failed-step.png") });
    }
    throw e;
  } finally {
    await b.close();
  }
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
