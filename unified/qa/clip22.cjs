// Record only a disposable game tab, including its own Web Audio output.
// No microphone, desktop audio, private existing profiles or production saves.
const fs = require("node:fs"),
  path = require("node:path"),
  { execFileSync } = require("node:child_process");
const { chromium } = require("playwright");
const { root, call, delay } = require("./mobile.cjs");
const rooms =
  require.main === module ? JSON.parse(fs.readFileSync("build/qa/ui-fixtures.json", "utf-8")) : {};
const dir = path.resolve(require.main === module ? "build/qa/demo22" : "build/qa/demo23");
fs.mkdirSync(dir, { recursive: true });
const video = (...args) =>
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args], {
    cwd: dir,
    windowsHide: true,
    timeout: 90000,
  });
const parts = [];
function sampleAudio() {
  // Mirror just the game-generated gain nodes into a silent analyser. The
  // original voices still follow the user's sound toggles and cue scheduling.
  const original = AudioNode.prototype.connect;
  const sinks = new Map();
  window.capture = [];
  AudioNode.prototype.connect = function (dst, ...args) {
    if (dst instanceof AudioDestinationNode) {
      const ctx = this.context;
      let tap = sinks.get(ctx);
      if (!tap) {
        // Buffer enough samples for a frame in which the SVG fog mask and all
        // coastal edges are re-rendered while Chrome encodes a 1440px screenshot.
        tap = ctx.createScriptProcessor(4096, 1, 1);
        sinks.set(ctx, tap);
        // The wall clock places each sound. Inside the sound, concatenate
        // contiguous samples instead of inheriting main-thread callback jitter.
        let origin = 0,
          written = 0;
        tap.onaudioprocess = (e) => {
          const block = e.inputBuffer.getChannelData(0);
          if (!block.some((x) => Math.abs(x) > 0.00002)) {
            origin = 0;
            written = 0;
            return;
          }
          const bytes = new Uint8Array(block.length * 2),
            samples = new DataView(bytes.buffer);
          for (let i = 0; i < block.length; i++)
            samples.setInt16(i * 2, Math.round(32767 * block[i]), true);
          if (!origin)
            origin =
              (performance.timeOrigin + performance.now()) / 1000 - block.length / ctx.sampleRate;
          const time = origin + written / ctx.sampleRate;
          written += block.length;
          window.capture.push([time, ctx.sampleRate, btoa(String.fromCharCode(...bytes))]);
        };
        original.call(tap, dst);
      }
      original.call(this, tap);
    }
    return original.call(this, dst, ...args);
  };
}
async function record(b, id, f, perform) {
  const p = await b.newPage({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    reducedMotion: "no-preference",
  });
  p.setDefaultTimeout(8500);
  p.on("pageerror", (err) => console.log("Tab:", err.message));
  await p.addInitScript(sampleAudio);
  await p.addInitScript((f) => {
    if (f.seatKey) localStorage.setItem(f.seatKey, f.token);
    if (f.theme) localStorage.setItem("catan-studio.board-theme", f.theme);
    localStorage.setItem("catan-studio.tableSound", "on");
    localStorage.setItem("catan-studio.roomPace", "instant");
    localStorage.setItem("catan-studio.chatSound", "on");
  }, f);
  await p.goto(root + f.route);
  await p.waitForSelector(f.sea ? ".map-svg" : ".board");
  await p.waitForSelector(f.lobby ? ".chart-panel .map-svg" : ".chat-trigger");
  await p.waitForTimeout(800);
  const client = await p.context().newCDPSession(p);
  const frames = [];
  client.on("Page.screencastFrame", (e) => {
    const index = frames.length;
    const filename = id + "-" + String(index).padStart(4, "0") + ".jpg";
    client.send("Page.screencastFrameAck", { sessionId: e.sessionId }).catch(() => {});
    frames.push({ time: e.metadata.timestamp, filename });
    fs.writeFileSync(path.join(dir, filename), Buffer.from(e.data, "base64"));
  });
  await client.send("Page.startScreencast", {
    format: "jpeg",
    quality: 94,
    maxWidth: 1440,
    maxHeight: 900,
    everyNthFrame: 1,
  });
  const press = async (sel, ms = 300) => {
    const c = p.locator(sel).first();
    await c.hover();
    await delay(140);
    await c.click();
    await delay(ms);
  };
  await delay(540);
  await perform(p, press);
  await delay(460);
  const end = await p.evaluate(() => Date.now() / 1000);
  await client.send("Page.stopScreencast");
  const audio = await p.evaluate(() => window.capture);
  await p.close();
  const t0 = frames[0].time,
    total = end - t0;
  if (
    (!f.quiet && (!audio.length || frames.length < 35)) ||
    frames.length < 2 ||
    total > 40 ||
    total < 1
  )
    throw Error("Missing live samples " + id);
  const rate = audio[0]?.[1] ?? 48000,
    data = Buffer.alloc(Math.ceil(rate * total) * 2);
  for (const [at, sr, raw] of audio) {
    if (sr !== rate) throw Error("Mixed rates");
    const offset = Math.round((at - t0) * rate) * 2;
    const bytes = Buffer.from(raw, "base64");
    if (offset >= 0 && offset < data.length) bytes.copy(data, offset);
  }
  let largest = 0;
  for (let j = 2; j < data.length; j += 2)
    largest = Math.max(largest, Math.abs(data.readInt16LE(j) - data.readInt16LE(j - 2)));
  if (largest > 540) throw Error("Discontinuous audio " + id + " " + largest);
  if (audio.length) console.log(id, "maximum adjacent change", largest, "of 32767");
  fs.writeFileSync(path.join(dir, id + ".raw"), data);
  const list =
    frames
      .map(({ filename, time }, j) => {
        const duration = Math.max(0.001, (frames[j + 1]?.time ?? end) - time);
        return "file '" + filename + "'\noption framerate 1000\nduration " + duration.toFixed(6);
      })
      .join("\n") +
    "\nfile '" +
    frames.at(-1).filename +
    "'\noption framerate 1000\n";
  fs.writeFileSync(path.join(dir, id + ".txt"), list);
  const output = id + ".mp4";
  video(
    "-f",
    "concat",
    "-safe",
    "0",
    "-i",
    id + ".txt",
    "-f",
    "s16le",
    "-ar",
    String(rate),
    "-ac",
    "1",
    "-i",
    id + ".raw",
    "-vf",
    "fps=30,format=yuv420p",
    "-c:v",
    "libx264",
    "-threads",
    "4",
    "-preset",
    "fast",
    "-crf",
    "16",
    "-c:a",
    "aac",
    "-b:a",
    "144k",
    "-af",
    "volume=1.7",
    "-t",
    total.toFixed(4),
    output,
  );
  console.log(
    "Recorded",
    id,
    frames.length,
    "frames",
    total.toFixed(2),
    "seconds",
    audio.length,
    "audio blocks",
  );
  parts.push("file '" + output + "'");
}
module.exports = { record, video, parts, dir };
if (require.main === module)
  (async () => {
    const b = await chromium.launch({ channel: "chrome", headless: true });
    try {
      await record(b, "sail", rooms.timedSea, async (p, press) => {
        await press(".action-row [data-do=build]", 850);
        await press(".build-row[data-kind=ship]", 540);
        await press(".edgetarget", 1450);
        await press("#desk-hand .dev-button", 860);
        await press(".dev-row[data-kind=knight]", 1450);
        const v = await call(rooms.timedSea.url, null, rooms.timedSea.token);
        const target = v.state.legal.robber.find((x) => x[1].length === 1);
        await press('.hextarget[data-index="' + target[0] + '"]', 1750);
      });
      await record(b, "pirate", rooms.pirate, async (p, press) => {
        await press("#desk-hand .dev-button", 430);
        await press(".dev-row[data-kind=knight]", 1070);
        await press(".action-row [data-kind=pirate]", 550);
        const opts = await p.locator(".hextarget").evaluateAll((ns) =>
          ns.map((n) => {
            const b = n.getBoundingClientRect();
            return [n.dataset.index, Math.hypot(b.x - 898, b.y - 518)];
          }),
        );
        const target = opts.sort((a, b) => a[1] - b[1])[0][0];
        await press('.hextarget[data-index="' + target + '"]', 1820);
      });
      const f = rooms.timedClassic;
      await record(b, "classic", f, async (p, press) => {
        await press(".actions-toolbar button:has-text('交易')", 430);
        await press('[data-side="give"][data-resource="WOOD"] .order-resource', 320);
        await press('[data-side="take"][data-resource="SHEEP"] .order-resource', 450);
        await press(".order-primary", 1200);
        await press(".chat-trigger", 280);
        await p.locator(".chat-compose textarea").fill("下一轮想换两张木材");
        await delay(400);
        const v = await call(f.url, null, f.token);
        await call(
          f.url + "/actions",
          { state_index: v.state.state_index, action: [v.viewer, "END_TURN", null] },
          f.token,
        );
        await delay(780);
        await call(f.url + "/chat", { text: "我有木材，想换羊毛。" }, f.keys[(f.index + 1) % 3]);
        await delay(900);
        await p.locator(".chat-compose textarea").press("Enter");
        await delay(700);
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
