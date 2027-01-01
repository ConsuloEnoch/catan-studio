import {
  $,
  button,
  ib,
  esc,
  show,
  dismiss,
  safeGet,
  safePut,
  scenes,
  names,
  resources,
  themeNames,
  toast,
  clearNotice,
  syncNotice,
  zero,
  describe,
} from "./common.js";
import { homePage, waiting, inviteLink } from "./lobby.js";
import { current, prepare } from "./table.js";
import { reset, displayBoard, deferDuringDrag, disposeBoard, gestures, zoom } from "./viewport.js";
import { chapterArt, prepareIslands } from "./nautical.js";
import { boardSvg } from "./chart.js";
import { scales } from "./common.js";
import {
  activeMap,
  missionPanel,
  previewKey,
  scenarioPicker,
  keyPicker,
  rulesFor,
} from "./missions.js";
import { syncDesk, savedSeconds, alignClock, movePawn } from "#table";
import { generic, updateForm, increment, pickCards, attack, monopoly } from "./forms.js";

const hostFragment = new URLSearchParams(location.hash.slice(1)).get("owner");
if (hostFragment) {
  sessionStorage.setItem("sea-owner", hostFragment);
  history.replaceState(null, "", location.pathname);
}
const owner = sessionStorage.getItem("sea-owner") || "";
function entries() {
  try {
    return JSON.parse(safeGet("rooms", "[]")).filter(
      (x) => /^[A-Z0-9]{8}$/.test(x.code) && Object.hasOwn(scenes, x.scene),
    );
  } catch {
    return [];
  }
}
let u = {
  info: null,
  room: null,
  review: null,
  previews: {},
  scene: "SC_NSHO",
  size: "medium",
  chart_key: null,
  mode: "solo",
  code: "",
  name: safeGet("nickname", ""),
  levels: ["cadet", "sailor", "sailor"],
  recents: entries(),
  token: "",
  show: safeGet("odds", "1") === "1",
  fast: safeGet("fast", "0") === "1",
  modePick: "",
  source: null,
  hint: null,
  form: null,
  expanded: false,
  capacity: safeGet("capacity", "4") === "3" ? 3 : 4,
  seconds: savedSeconds(),
  order: null,
  timer: 0,
  address: 0,
  offline: false,
};
const app = $("#app"),
  modal = $("#modal");
let busy = false,
  checking = false,
  serial = 0,
  failed = 0;
const path = () => "/sea/api/rooms/" + u.room.code;
function theme(name) {
  const key = Object.hasOwn(themeNames, name) ? name : "mucha";
  document.documentElement.dataset.theme = key;
  document.documentElement.dataset.boardTheme = key;
  // All card uses in this tab share the same URL, including the React hand.
  document.documentElement.style.setProperty("--card-art", "var(--cards-art)");
  document.documentElement.style.setProperty(
    "--chart-ocean",
    "url('/sea/assets/art/naval-23/" + key + "/waters.webp')",
  );
  document.documentElement.style.setProperty(
    "--chart-fleet",
    "url('/sea/assets/art/naval-23/" + key + "/fleet.webp')",
  );
  for (const art of ["cards", "terrain", "pieces"])
    document.documentElement.style.setProperty(
      "--" + art + "-art",
      "url('/sea/assets/art/" + key + "/" + art + ".webp')",
    );
}
try {
  theme(localStorage.getItem("catan-studio.board-theme") || safeGet("theme", "mucha"));
} catch {
  theme("mucha");
}
const tokenKey = (code) => "seat:" + code;
function remember() {
  const r = u.room;
  const status = r.state
    ? r.state.winner != null
      ? "已结束 · 可复盘"
      : r.state.turn
        ? "第 " + r.state.turn + " 回合"
        : "开局布置"
    : "等待开局";
  const existing = entries();
  const row = {
    code: r.code,
    mode: r.mode,
    scene: r.scene,
    name: r.seats[r.me].name,
    status: scales[r.size || "medium"] + " · " + status,
  };
  if (JSON.stringify(row) !== JSON.stringify(existing[0])) {
    u.recents = [row, ...existing.filter((a) => a.code !== r.code)].slice(0, 40);
    safePut("rooms", JSON.stringify(u.recents));
  }
  safePut(tokenKey(r.code), u.token);
}
function forget(code) {
  u.recents = entries().filter((a) => a.code !== code);
  safePut("rooms", JSON.stringify(u.recents));
  safePut(tokenKey(code), "");
}
async function api(url, data, token = u.token) {
  const retryable = (!data && !url.includes("since=")) || (url.endsWith("/join") && data?.claim);
  try {
    return await requestOnce(url, data, token);
  } catch (error) {
    if (!retryable || (error.status && ![502, 503, 504].includes(error.status))) throw error;
    await new Promise((done) => setTimeout(done, 900));
    return requestOnce(url, data, token);
  }
}
async function requestOnce(url, data, token) {
  const controller = new AbortController(),
    timeout = setTimeout(
      () => controller.abort(),
      u.info?.network === "public" || !u.info ? 40000 : 15000,
    );
  try {
    const headers = { Accept: "application/json" };
    if (owner && (url === "/sea/api/rooms" || url === "/sea/api/info" || url.endsWith("/fork")))
      headers["X-Table-Owner"] = owner;
    if (token) headers["Authorization"] = "Bearer " + token;
    if (data !== undefined) headers["Content-Type"] = "application/json";
    const response = await fetch(url, {
      method: data === undefined ? "GET" : "POST",
      headers,
      cache: "no-store",
      signal: controller.signal,
      body: data === undefined ? undefined : JSON.stringify(data),
    });
    const obj = await response.json().catch(() => null);
    if (!response.ok || !obj) {
      let err = new Error(obj?.error || "连接暂不可用，请稍后重试");
      err.status = response.status;
      throw err;
    }
    return obj;
  } catch (e) {
    if (!e.status) throw new Error("网络连接中断，正在尝试重连");
    throw e;
  } finally {
    clearTimeout(timeout);
  }
}
let loadingTimer;
function markLoading(on) {
  clearTimeout(loadingTimer);
  if (on) loadingTimer = setTimeout(() => document.body.classList.add("long-request"), 800);
  else document.body.classList.remove("long-request");
  busy = on;
  document.documentElement.classList.toggle("sending", on);
  app.setAttribute("aria-busy", String(on));
}
function restoreScroll() {
  for (const el of document.querySelectorAll(".entries")) el.scrollTop = el.scrollHeight;
}
const pendingCharts = new Set();
async function preview() {
  const chosen = activeMap(u);
  const tag = previewKey(chosen);
  if (u.previews[tag] || pendingCharts.has(tag)) return;
  pendingCharts.add(tag);
  prepareIslands(chosen.scene);
  try {
    const url =
      "/sea/api/charts/" +
      chosen.scene +
      "?size=" +
      (chosen.size || "medium") +
      "&capacity=" +
      (chosen.capacity || 4) +
      (chosen.scene === "SC_NEW" ? "&chart_key=" + chosen.chart_key : "");
    const b = await api(url, undefined, "");
    u.previews[tag] = b;
    if (Object.keys(u.previews).length > 24) delete u.previews[Object.keys(u.previews)[0]];
    if (tag === previewKey(activeMap(u)) && $(".preview-chart"))
      $(".preview-chart").innerHTML = boardSvg(b);
  } catch {
    if (tag === previewKey(activeMap(u)) && $(".preview-chart"))
      $(".preview-chart").innerHTML = button(
        "reload-preview",
        "预览加载失败，重试",
        "refresh",
        "outline",
      );
  } finally {
    pendingCharts.delete(tag);
  }
}
function randomChartKey() {
  return crypto.getRandomValues(new Uint32Array(1))[0] % 1000000000;
}
async function chartChange(change) {
  dismiss();
  const m = activeMap(u);
  const scene = change.scene || m.scene;
  const size = change.size || m.size || "medium";
  const chart_key = scene === "SC_NEW" ? (change.chart_key ?? m.chart_key ?? randomChartKey()) : null;
  if (u.room) {
    const selection = { scene, size, chart_key };
    const original = previewKey(m);
    try {
      return await command("settings", selection);
    } catch (err) {
      // A guest can join between the host's last poll and confirming a new
      // chart. Retry once only within the same lobby and same old selection.
      if (err.status !== 409 || u.room?.code !== m.code || m.state || m.me !== 0) throw err;
      const latest = await api(path());
      receive(latest);
      if (
        latest.me !== 0 ||
        latest.state ||
        latest.round !== m.round ||
        u.room?.code !== m.code ||
        u.room.revision !== latest.revision
      )
        throw err;
      if (previewKey(latest) === previewKey({ ...selection, capacity: latest.capacity })) return;
      if (previewKey(latest) !== original) throw err;
      return command("settings", selection);
    }
  }
  Object.assign(u, { scene, size, chart_key });
  render();
}
function render() {
  if (deferDuringDrag(u, render)) return;
  if (!u.room && u.mode !== "join")
    safePut("chart-config", JSON.stringify([u.scene, u.size, u.chart_key]));
  const feed = $(".entries", app);
  const fromBottom = feed ? feed.scrollHeight - feed.scrollTop - feed.clientHeight : 0;
  if (u.review || u.room?.state) displayBoard(app, u, movePawn);
  else {
    disposeBoard();
    app.innerHTML = u.room ? waiting(u) : homePage(u);
  }
  if (!u.review && !u.room?.state) preview();
  syncNotice();
  updateDesk();
  const list = $(".entries", app);
  if (list) list.scrollTop = list.scrollHeight - (fromBottom > 55 ? fromBottom : 0);

  document.title = u.room ? scenes[u.room.scene].title + " · " + u.room.code : "航海版 · Catan Studio";
}
function stopPlayback() {
  clearTimeout(u.timer);
  u.timer = 0;
}
function goHome() {
  clearNotice();
  serial++;
  stopPlayback();
  dismiss();
  reset();
  document.body.classList.remove("offline");
  Object.assign(u, {
    room: null,
    review: null,
    order: null,
    capacity: safeGet("capacity", "4") === "3" ? 3 : 4,
    expanded: false,
    token: "",
    form: null,
    recents: entries(),
    code: "",
    offline: false,
  });
  if (!u.info?.can_create) u.mode = "join";
  history.replaceState(null, "", "/sea/");
  render();
}

function inChat() {
  return (
    !!document.querySelector(".room-chat") ||
    !!document.activeElement?.matches("textarea,[contenteditable=true]")
  );
}
window.addEventListener("studio-dialog", () => {
  if (u.room?.state) updateDesk();
});
function openOrder(kind) {
  dismiss();
  u.form = null;
  u.order = kind;
  updateDesk();
}
function mergeMessages(r, incoming) {
  if (!incoming) return;
  const byId = new Map(r.chat.map((line) => [line.id, line]));
  for (const line of incoming) byId.set(line.id, line);
  r.chat = [...byId.values()].sort((x, y) => x.id - y.id).slice(-80);
}
function updateDesk() {
  const r = u.room,
    v = current(u);
  const code = r?.code;
  const match = v?.match,
    seq = v?.state?.seq;
  const live = () =>
    u.room?.code === code && current(u)?.match === match && current(u)?.state?.seq === seq;
  syncDesk({
    v: v?.state ? v : null,
    room: r,
    review: !!u.review,
    offline: u.offline,
    seconds: u.seconds,
    capacity: u.capacity,
    order: u.order,
    costs: u.info?.costs,
    setSeconds(seconds) {
      u.seconds = seconds;
      updateDesk();
    },
    setSeats(count) {
      u.capacity = count;
      safePut("capacity", String(count));
      render();
    },
    close() {
      u.order = null;
      updateDesk();
    },
    pick(kind) {
      if (live()) select(kind);
    },
    act(action) {
      if (live()) run(() => act(action));
    },
    inspect(k, index) {
      if (live()) run(() => interaction({ dataset: { do: k, index, seat: index } }));
    },
    async send(text) {
      const data = await api(path() + "/chat", { text });
      if (u.room?.code !== code) return;
      mergeMessages(u.room, data.chat);
      updateDesk();
    },
    async react(kind) {
      try {
        const data = await api(path() + "/reactions", { kind });
        if (u.room?.code !== code) return;
        u.room.reactions = data.reactions;
        updateDesk();
      } catch (err) {
        toast(err.message);
      }
    },
  });
}
function receive(r, enter = false) {
  let old = u.room;
  alignClock(r.clock);
  if (!enter && (!old || r.code !== old.code || r.revision < old.revision)) return;
  if (!enter && r.chat && old?.chat?.length) {
    mergeMessages(old, r.chat);
    r.chat = old.chat;
  }
  if (r.unchanged) {
    const newMessages = !!r.chat;
    const newBubbles =
      (r.reactions ?? []).map((b) => b.id).join() !== (old.reactions ?? []).map((b) => b.id).join();
    if (!r.chat) r.chat = old.chat;
    const changed =
      old.online.join() != r.online.join() ||
      old.away.join() != r.away.join() ||
      old.error !== r.error;
    Object.assign(old, r);
    delete old.unchanged;
    if (!u.review && changed) render();
    else if (newMessages || newBubbles) updateDesk();
    return;
  }
  if (!enter && r.revision === old.revision) {
    receive({
      code: r.code,
      revision: r.revision,
      chat: r.chat,
      reactions: r.reactions,
      online: r.online,
      away: r.away,
      error: r.error,
      unchanged: true,
    });
    return;
  }
  if (enter) {
    clearNotice();
    serial++;
    stopPlayback();
    dismiss();
    u.token = r.token || u.token;
    delete r.token;
    history.replaceState(null, "", "/sea/room/" + r.code);
    u.review = null;
    u.expanded = false;
    reset();
    u.fast = r.fast;
    u.address = 0;
  }
  const oldGame = old?.state,
    s = r.state;
  if (s && !r.board && r.match === old?.match) r.board = old.board;
  if (s && !r.board) {
    toast("正在重新获取海图");
    return;
  }
  const advanced =
    enter ||
    r.match !== old?.match ||
    s?.seq !== oldGame?.seq ||
    old?.seats?.[r.me]?.auto !== r.seats[r.me]?.auto;
  u.room = r;
  u.capacity = r.capacity || r.seats.length;
  u.scene = r.scene;
  u.size = r.size || "medium";
  u.chart_key = r.chart_key ?? null;
  remember();
  if (u.review) {
    updateDesk();
    return;
  }
  if (!advanced && u.form && u.form.rev !== r.revision) u.form.rev = r.revision;
  if (advanced) {
    u.order = null;
    if (
      modal.open &&
      ["game-form", "picker", "offer-view", "result"].some((c) => modal.classList.contains(c))
    )
      dismiss();
    if (r.match !== old?.match) {
      clearNotice();
      reset();
      u.expanded = false;
      dismiss();
    }
    const previousPick = u.modePick;
    u.form = null;
    prepare(u);
    if (!enter && oldGame?.phase === "free" && s?.phase === "free" && s.legal[previousPick])
      u.modePick = previousPick;
    if (s && s.last && !enter) {
      const e = r.events.at(-1);
      if (e.own?.draw != null || e.own?.took != null || e.own?.lost != null || e.island_bonus)
        toast(describe(e, r.seats));
    }
  }
  render();
  if (!advanced) return;
  if (s?.winner != null) {
    clearNotice();
    if (!inChat()) generic(u, "result");
    return;
  }
  if (!s || modal.open || inChat() || r.seats[r.me].auto) return;
  const a = s.legal;
  if (a.discard || a.gold) pickCards(u, a.gold ? "gold" : "discard");
  else if (s.phase === "trade" && (a.accept || a.decline || a.cancel)) openOrder("trade");
}
let ticker;
async function poll() {
  clearTimeout(ticker);
  if (u.room && !checking && !busy && (!u.review || u.room.mode === "friends")) {
    checking = true;
    const old = serial;
    try {
      const r = await api(
        path() +
          "?since=" +
          u.room.revision +
          "&known=" +
          (u.room.match || "") +
          "&chat_since=" +
          (u.room.chat.at(-1)?.time || 0),
      );
      if (old === serial && u.room) {
        if (u.offline) {
          toast("连接已恢复");
          u.offline = false;
          updateDesk();
          document.body.classList.remove("offline");
        }
        failed = 0;
        if (!busy) receive(r);
      }
    } catch (e) {
      if (old === serial && u.room) {
        if (e.status === 404 || e.status === 403) {
          forget(u.room.code);
          goHome();
          toast(e.message);
        } else {
          failed++;
          u.offline = true;
          updateDesk();
          document.body.classList.add("offline");
          if (failed === 1) toast(e.message);
        }
      }
    } finally {
      checking = false;
    }
  }
  const speed = failed
    ? Math.min(7500, 1000 * failed)
    : document.hidden
      ? 3500
      : u.room?.state?.winner != null
        ? 1300
        : u.room?.fast
          ? 310
          : 720;
  ticker = setTimeout(poll, speed);
}
async function run(task) {
  if (busy) return;
  markLoading(true);
  try {
    return await task();
  } catch (e) {
    if (e.status === 409 && u.room) {
      try {
        receive(await api(path()));
      } catch {}
    }
    toast(e.message || "操作失败，请重试");
  } finally {
    markLoading(false);
  }
}
async function command(command, data = {}) {
  const r = await api(path() + "/command?known=" + (u.room.match || ""), {
    command,
    revision: u.room.revision,
    match: u.room.match,
    ...data,
  });
  if (r.left) {
    forget(u.room.code);
    goHome();
    return;
  }
  receive(r);
}
async function act(action) {
  if (!u.room?.state || u.review) return;
  if (u.form && u.form.rev !== u.room.revision) {
    dismiss();
    u.form = null;
    toast("局面已更新，请重新选择");
    return;
  }
  await command("act", { action });
}
async function resume(code, token = safeGet(tokenKey(code))) {
  if (!token) {
    u.mode = "join";
    u.code = code;
    render();
    return;
  }
  const r = await api("/sea/api/rooms/" + code, undefined, token);
  u.token = token;
  receive(r, true);
}
async function openFromLocation() {
  const route = location.pathname.slice(4).match(/^\/(join|room)\/([a-zA-Z0-9]{8})\/?$/);
  if (!route) {
    render();
    return;
  }
  u.code = route[2].toUpperCase();
  u.mode = "join";
  try {
    if (!safeGet(tokenKey(u.code))) {
      const brief = await api("/sea/api/rooms/" + u.code + "/brief", undefined, "");
      Object.assign(u, {
        scene: brief.scene,
        size: brief.size,
        chart_key: brief.chart_key,
        capacity: brief.capacity || 4,
      });
    }
    await resume(u.code);
  } catch (e) {
    if (e.status === 403 || e.status === 404) forget(u.code);
    toast(e.message);
    render();
  }
}
async function newMatch() {
  u.name = $("#nickname").value.trim();
  if (!u.name) {
    toast("请输入昵称");
    return;
  }
  safePut("nickname", u.name);
  if (u.mode === "join") {
    const code = $("#join-code").value.trim().toUpperCase();
    if (!/^[A-Z0-9]{8}$/.test(code)) {
      toast("请输入 8 位房间号");
      return;
    }
    if (safeGet(tokenKey(code))) {
      await resume(code);
      return;
    }
    const pending = "joining-" + code;
    let claim = safeGet(pending);
    if (!/^[A-Za-z0-9_-]{43}$/.test(claim)) {
      const bytes = crypto.getRandomValues(new Uint8Array(32));
      claim = btoa(String.fromCharCode(...bytes))
        .replaceAll("+", "-")
        .replaceAll("/", "_")
        .slice(0, 43);
      safePut(pending, claim);
    }
    const seat = await api("/sea/api/rooms/" + code + "/join", { name: u.name, claim }, "");
    receive(seat, true);
    safePut(pending, "");
  } else {
    const data = {
      name: u.name,
      scene: u.scene,
      size: u.size,
      chart_key: u.chart_key,
      mode: u.mode,
      show: u.show,
      fast: u.fast,
    };
    data.capacity = u.capacity;
    data.think_seconds = u.seconds;
    if (u.mode === "solo") data.bots = u.levels.slice(0, u.capacity - 1);
    receive(await api("/sea/api/rooms", data, ""), true);
  }
}
function confirmation(title, message, action, label, extra = "") {
  show(
    title,
    `<p class="note">${esc(message)}</p><div class="modal-actions">${button("dismiss", "取消", "", "outline")}${button(action, label, "", "primary", extra)}</div>`,
  );
}
async function copy(value, field = null) {
  try {
    if (!navigator.clipboard?.writeText) throw new Error();
    await navigator.clipboard.writeText(value);
    toast("已复制");
    return;
  } catch {
    let el = field || document.createElement("textarea");
    if (!field) {
      el.value = value;
      (modal.open ? modal : document.body).appendChild(el);
    }
    el.focus();
    el.select();
    el.setSelectionRange(0, value.length);
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {}
    if (!field) el.remove();
    toast(ok ? "已复制" : "请长按选中的文字复制");
  }
}
let frameRequest = 0;
async function reviewFrame(index) {
  const r = u.review;
  if (!r) return;
  const req = ++frameRequest;
  index = Math.min(r.timeline.length - 1, Math.max(0, index));
  const data = await api(path() + "/matches/" + r.match + "?seq=" + index);
  if (!u.review || u.review !== r || req !== frameRequest) return;
  Object.assign(r, data);
  if (index === r.timeline.length - 1) stopPlayback();
  prepare(u);
  render();
}
async function startReplay(id) {
  clearNotice();
  const data = await api(path() + "/matches/" + id);
  dismiss();
  stopPlayback();
  u.review = data;
  reset();
  u.expanded = false;
  try {
    await reviewFrame(0);
  } catch (e) {
    u.review = null;
    throw e;
  }
}
function playback() {
  if (u.timer) {
    stopPlayback();
    render();
    return;
  }
  const play = async () => {
    if (!u.timer || !u.review) return;
    try {
      await reviewFrame(
        u.review.state.seq === u.review.timeline.length - 1 ? 0 : u.review.state.seq + 1,
      );
      if (u.timer) u.timer = setTimeout(play, 480);
    } catch (e) {
      stopPlayback();
      toast(e.message);
    }
  };
  u.timer = setTimeout(play, 30);
  render();
}

function select(kind) {
  dismiss();
  u.form = null;
  const actions = current(u).state?.legal;
  if (!actions?.[kind]) return;
  if (u.modePick === kind && current(u).state.phase === "main" && u.source == null) u.modePick = "";
  else u.modePick = kind;
  u.source = null;
  render();
}
async function mapAction(n) {
  const k = u.modePick,
    s = u.room.state;
  if (!k || u.review) return;
  if (k === "move") {
    if (u.source == null) {
      u.source = n;
      render();
      return;
    }
    return act({ kind: k, at: n, from: u.source });
  }
  if (k === "robber" || k === "pirate") {
    const victims = s.legal[k].find((row) => row[0] === n)?.[1] || [];
    if (victims.length > 1 || (k === "pirate" && victims.some((i) => s.players[i].cloth))) {
      attack(u, k, n, victims);
      return;
    }
    return act({ kind: k, at: n, target: victims[0] ?? null });
  }
  return act({ kind: k, at: n });
}
async function hint() {
  const h = await api(path() + "/hint", { revision: u.room.revision });
  if (h.revision !== u.room.revision) return;
  const a = h.action;
  const marked = ["town", "city", "road", "ship", "move", "pirate", "robber"].includes(a.kind);
  if (marked) {
    u.hint = a;
    u.modePick = a.kind;
    u.source = a.from ?? null;
    render();
    toast("建议" + names[a.kind] + "，请看金色标记");
    return;
  }
  const detail = a.cards
    ?.map((n, j) => (n ? resources[j] + " ×" + n : ""))
    .filter(Boolean)
    .join("、");
  const desc =
    {
      discard: "弃置 " + detail,
      gold: "选择 " + detail,
      plenty: "使用丰收，获得" + detail,
      monopoly: "垄断" + resources[a.resource],
      roll: "掷骰",
      confirm: "与 " + (u.room.seats[a.target]?.name || "报价玩家") + " 成交",
    }[a.kind] || describe(a, u.room.seats, true);
  show(
    "行动提示",
    `<p class="note">建议${esc(desc)}。先按航海策略筛选，使用胜率模型比较相近的建设选择。</p>
 <div class="modal-actions">${button("dismiss", "继续考虑", "", "ghost")}${button("follow-hint", "采用提示", "check", "primary")}</div>`,
    "game-form",
  );
  u.hint = a;
}
async function hands(k, d) {
  if (k === "pick") {
    select(d.kind);
    return;
  }
  if (k === "cancel-pick") {
    u.modePick = "";
    u.source = null;
    u.hint = null;
    render();
    return;
  }
  if (k === "action") {
    return act({ kind: d.kind });
  }
  if (k === "map") return mapAction(Number(d.index));
  if (k === "dev") {
    if (d.kind === "plenty") return pickCards(u, "plenty");
    if (d.kind === "monopoly") return monopoly(u);
    return act({ kind: d.kind });
  }
  if (k === "trade" || k === "build") return openOrder(k);
  if (k === "take-all") return act({ kind: "monopoly", resource: +d.index });
  if (k === "victim")
    return act({ kind: u.form.piece, at: u.form.at, target: +d.seat, cloth: d.loot === "cloth" });
  if (k === "delta") return increment(u, d.key, +d.index, +d.step);
  if (k === "clear-form") {
    u.form.picked = zero();
    return updateForm(u);
  }
  if (k === "submit-pile") return act({ kind: u.form.kind, cards: u.form.picked });

  if (k === "choose-cards") return pickCards(u, u.room.state.phase);
  if (k === "hint") return hint();
  if (k === "follow-hint") return act(u.hint);
  if (k === "seat") return (await import("./forms.js")).seatInfo(u, +d.seat);
  if (k === "zoom-in" || k === "zoom-out") return zoom(k === "zoom-in" ? 1.24 : 1 / 1.24);
  if (k === "recenter") return reset();
  if (k === "expand") {
    u.expanded = !u.expanded;
    render();
    return;
  }
  if (k === "chat" || k === "mobile-chat") {
    window.dispatchEvent(new Event("studio-open-chat"));
    return;
  }
  if (k === "auto") {
    const enabled = !u.room.seats[u.room.me].auto;
    dismiss();
    return command("auto", { enabled });
  }
  if (k === "cover") {
    dismiss();
    return command("cover", { seat: +d.seat });
  }
  if (k === "retry") {
    dismiss();
    return command("retry");
  }
  if (k === "review") return startReplay(d.value);
  if (k === "prev" || k === "next") {
    stopPlayback();
    return reviewFrame(u.review.state.seq + (k === "next" ? 1 : -1));
  }
  if (k === "playback") return playback();
  if (k === "exit-review") {
    stopPlayback();
    u.review = null;
    reset();
    receive(await api(path()), true);
    return;
  }
  if (k === "fork") {
    const data = await api(path() + "/matches/" + u.review.match + "/fork", {
      seq: u.review.state.seq,
    });
    receive(data, true);
    toast("已创建独立试走对局");
    return;
  }
  if (k === "rematch") {
    dismiss();
    return command("rematch");
  }
}
async function interaction(el) {
  const d = el.dataset,
    k = d.do;
  if (k === "dismiss") {
    dismiss();
    u.form = null;
    return;
  }
  if (k === "home") {
    goHome();
    return;
  }
  if (k === "reload") {
    location.reload();
    return;
  }
  if (k === "material") {
    const g = current(u).state,
      j = Number(d.index),
      i = current(u).me,
      p = g.players[i],
      ratio = g.costs[j];
    show(
      resources[j],
      `<div class="text-list"><h3>手中有 ${p.hand[j]} 张${resources[j]}</h3>
    <p>目前的银行兑换比例为 ${ratio}:1。${p.hand[j] >= ratio ? "可以用这类资源换取其他资源。" : "还差 " + (ratio - p.hand[j]) + " 张可以向银行兑换。"}</p>
    <div class="prices">${Object.keys(u.info.costs)
      .filter((key) => u.info.costs[key][j] > 0)
      .map(
        (key) =>
          `<div class="price"><b>${names[key]}</b><span>需要 ${u.info.costs[key][j]} 张${resources[j]}</span></div>`,
      )
      .join("")}</div>
    <div class="modal-actions">${button("build", "建造费用", "book", "ghost")}${g.legal?.bank || g.legal?.offer ? button("trade", "交易", "trade", "primary") : ""}</div></div>`,
      "game-form",
    );
    return;
  }
  if (k === "set-theme") {
    theme(d.value);
    safePut("theme", d.value);
    try {
      localStorage.setItem("catan-studio.board-theme", d.value);
    } catch {}
    dismiss();
    render();
    return;
  }
  if (k === "adjust-ai") {
    u.adjust = !u.adjust;
    render();
    return;
  }
  if (k === "qr") {
    const { default: QR } = await import("./qr-code.js");
    const address = inviteLink(u),
      qr = new QR(0, 0);
    qr.addData(address);
    qr.make();
    const size = qr.getModuleCount();
    let path = "";
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) if (qr.isDark(y, x)) path += "M" + x + " " + y + "h1v1h-1Z";
    show(
      "扫码加入房间",
      `<div class="invitation"><svg viewBox="-4 -4 ${size + 8} ${size + 8}" shape-rendering="crispEdges" role="img" aria-label="好友邀请二维码"><rect x="-4" y="-4" width="${size + 8}" height="${size + 8}" fill="white"/><path fill="#071720" d="${path}"/></svg>
    <strong class="roomcode">${u.room.code}</strong><p class="note">${u.info.network === "lan" ? "连接房主所在的网络后，使用手机扫码。" : "扫码后在浏览器打开远程邀请。"}</p>
    ${button("copy", "复制邀请链接", "copy", "outline")}</div>`,
    );
    return;
  }
  if (k === "mode") {
    if (d.value === "friends" && u.info.network === "local") {
      window.dispatchEvent(new CustomEvent("studio-multiplayer", { detail: "/sea/" }));
      return;
    }
    u.mode = d.value;
    if (!u.room) u.show = d.value === "solo" ? safeGet("odds", "1") === "1" : false;
    render();
    return;
  }
  if (k === "picker") {
    prepareIslands();
    return scenarioPicker(u);
  }
  if (k === "details") {
    const m = activeMap(u);
    return show(
      scenes[m.scene].title,
      `<div class="voyage-intro">${chapterArt(m.scene)}<p>${rulesFor[m.scene]}</p></div>`,
    );
  }
  if (k === "mission") return missionPanel(u, current(u));
  if (k === "mission-act") return act({ kind: d.kind, ...(d.at == null ? {} : { at: +d.at }) });
  if (k === "reload-preview") return preview();
  if (k === "scale") return chartChange({ size: d.value });
  if (k === "chart-key") return keyPicker(u);
  if (k === "random-key") return chartChange({ chart_key: randomChartKey() });
  if (k === "scene-prev" || k === "scene-next") {
    const ids = Object.keys(scenes),
      idx = ids.indexOf(activeMap(u).scene);
    return chartChange({
      scene: ids[(idx + (k === "scene-next" ? 1 : -1) + ids.length) % ids.length],
    });
  }
  if (k === "scene") return chartChange({ scene: d.value });
  if (k === "start") return command("start");
  if (k === "vacate")
    return confirmation(
      "移出玩家",
      "要将这名玩家移出，重新开放席位吗？",
      "vacate-confirm",
      "移出",
      `data-seat="${d.seat}"`,
    );
  if (k === "vacate-confirm") {
    dismiss();
    return command("vacate", { seat: +d.seat });
  }
  if (k === "close-room")
    return confirmation(
      "解散房间",
      "本房间所有对局和复盘都会从房主电脑删除，无法撤销。",
      "close-now",
      "解散并删除",
    );
  if (k === "close-now") return command("close");
  if (k === "leave") return command("leave");
  if (k === "resume") {
    dismiss();
    return resume(d.code);
  }
  if (k === "all-saves")
    return show(
      "最近的房间",
      `<div class="option-stack">${u.recents.map((a) => button("resume", esc(a.name) + " · " + a.code + " · " + esc(a.status), "clock", "", `data-code="${a.code}"`)).join("")}</div>`,
    );
  if (k === "forget")
    return confirmation(
      "移除本机记录",
      "此设备将忘记该席位。没有个人续局码时无法恢复，房主电脑上的存档仍保留。",
      "forget-confirm",
      "移除",
      `data-code="${d.code}"`,
    );
  if (k === "forget-confirm") {
    forget(d.code);
    dismiss();
    render();
    return;
  }
  if (k === "copy-code") return copy(u.room.code);
  if (k === "copy") return copy(inviteLink(u), $("#inviteurl"));
  if (k === "recovery") {
    show(
      "个人续局码",
      `<p class="note">用于换设备或远程网址变化后恢复本席位。请私下保存，持有码的人可以代你操作。请勿把它当作邀请链接。</p>
     <div class="urlbox"><input id="backup-code" readonly aria-label="续局码" value="${u.room.code}.${esc(u.token)}">${ib("copy-backup", "copy", "复制个人续局码")}</div>`,
    );
    return;
  }
  if (k === "copy-backup") return copy($("#backup-code").value, $("#backup-code"));
  if (k === "recover")
    return show(
      "恢复座位",
      `<form id="restore-form"><label class="field">个人续局码<input name="recovery" autocomplete="off" maxlength="80" required></label><p class="note">在同一房主的服务中使用，只恢复你自己的席位。</p><button class="btn primary main">恢复座位</button></form>`,
    );
  if (generic(u, k)) {
    if (k === "development") modal.classList.add("game-form");
    restoreScroll();
    return;
  }
  return hands(k, d);
}
document.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-do]");
  if (!btn || btn.disabled) return;
  e.preventDefault();
  if (["zoom-in", "zoom-out", "recenter"].includes(btn.dataset.do)) {
    void hands(btn.dataset.do, btn.dataset);
    return;
  }
  run(() => interaction(btn));
});
document.addEventListener("submit", (e) => {
  e.preventDefault();
  const form = e.target;
  if (form.id === "key-form")
    return run(() => chartChange({ chart_key: Number(new FormData(form).get("key")) }));
  if (form.id === "start-form") return run(newMatch);
  if (form.id === "restore-form")
    return run(async () => {
      const v = new FormData(form).get("recovery").trim();
      if (!/^[A-Z0-9]{8}\.[A-Za-z0-9_-]{43}$/.test(v)) throw new Error("个人续局码格式不完整");
      const [code, token] = v.split(".");
      await resume(code, token);
    });
});
document.addEventListener("input", (e) => {
  const t = e.target;
  if (t.id === "nickname") u.name = t.value;
  if (t.id === "join-code") u.code = t.value = t.value.toUpperCase();
  if (t.id === "scrub") {
    $("#step-label").textContent = `${t.value} / ${t.max} 步`;
  }
});
document.addEventListener("change", (e) => {
  const t = e.target,
    d = t.dataset;
  if (t.id === "address") {
    u.address = Number(t.value);
    $("#inviteurl").value = inviteLink(u);
    return;
  }
  if (t.id === "scrub") {
    stopPlayback();
    run(() => reviewFrame(Number(t.value)));
    return;
  }
  if (d.bot) {
    if (!u.room) u.levels[+d.bot - 1] = t.value;
    else run(() => command("bot", { seat: +d.bot, level: t.value || null }));
  }
  if (d.setting) {
    if (!u.room) {
      u[d.setting] = t.checked;
      safePut(d.setting, t.checked ? "1" : "0");
    } else
      run(async () => {
        await command("settings", { [d.setting]: t.checked });
        if (modal.open) generic(u, "settings");
      });
  }
});
document.addEventListener("keydown", (e) => {
  if (
    modal.open ||
    u.order ||
    inChat() ||
    e.isComposing ||
    e.target.matches("input,select,textarea,[contenteditable=true]")
  )
    return;
  if (e.key === "Escape") {
    if (u.expanded) {
      u.expanded = false;
      render();
    } else if (u.room?.state?.phase === "main") {
      u.modePick = "";
      u.hint = null;
      u.source = null;
      render();
    }
  }
  if (u.review) {
    if (["ArrowLeft", "ArrowRight"].includes(e.key)) {
      e.preventDefault();
      stopPlayback();
      run(() => reviewFrame(u.review.state.seq + (e.key === "ArrowLeft" ? -1 : 1)));
    } else if (e.code === "Space" && !e.target.matches("button")) {
      e.preventDefault();
      playback();
    }
  }
});
modal.addEventListener("close", () => {
  if (!modal.open && $("#toast", modal)) {
    clearNotice();
    document.body.appendChild($("#toast"));
  }
});
modal.addEventListener("cancel", () => {
  u.form = null;
});
modal.addEventListener("click", (e) => {
  if (e.target === modal) {
    const r = modal.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) {
      dismiss();
      u.form = null;
    }
  }
});
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) poll();
});
window.addEventListener("online", poll);
matchMedia("(max-width:700px) and (orientation:portrait)").addEventListener("change", () => {
  if (u.room?.state || u.review) {
    render();
  }
});
gestures();
async function init() {
  try {
    const [info, first, second] = await Promise.all([
      api("/sea/api/info"),
      api("/sea/api/charts/SC_NSHO"),
      api("/sea/api/charts/SC_4ISL"),
    ]);
    u.info = info;
    try {
      const [scene, size, key] = JSON.parse(safeGet("chart-config", "[]"));
      if (
        Object.hasOwn(scenes, scene) &&
        Object.hasOwn(scales, size) &&
        (scene !== "SC_NEW" || (Number.isInteger(key) && key >= 0 && key <= 999999999))
      )
        Object.assign(u, { scene, size, chart_key: scene === "SC_NEW" ? key : null });
    } catch {}
    u.previews = { "SC_NSHO/medium/": first, "SC_4ISL/medium/": second };
    if (!info.can_create) u.mode = "join";
    else if (info.network !== "local") {
      u.mode = "friends";
      u.show = false;
    }
    if (!u.name && info.can_create && !location.pathname.startsWith("/sea/join/")) u.name = "领航者";
    await openFromLocation();
    poll();
  } catch (e) {
    app.innerHTML = `<main class="loading"><img src="/sea/assets/mark.svg" width="68" alt=""><p>无法连接房主，请确认启动窗口保持开启。</p>${button("reload", "重试", "refresh", "primary")}</main>`;
  }
}
init();
