export const $ = (s, el = document) => el.querySelector(s);
export const esc = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch],
  );
export const sum = (nums) => nums.reduce((a, b) => a + b, 0);
export const zero = () => [0, 0, 0, 0, 0];
export const colors = ["#ed6158", "#46acf7", "#ffa336", "#f6f0de"];
export const seats = ["红", "蓝", "橙", "白"];
export const resources = ["木材", "砖块", "羊毛", "小麦", "矿石"];
export const types = ["wood", "clay", "wool", "grain", "ore"];
export const names = {
  town: "建村",
  road: "修路",
  ship: "造船",
  move: "移船",
  city: "升级城市",
  buy: "买发展卡",
  roll: "掷骰",
  bank: "港口交易",
  offer: "发起报价",
  end: "结束回合",
  gold: "选择资源",
  discard: "弃牌",
  knight: "骑士",
  monopoly: "垄断",
  paths: "筑路",
  plenty: "丰收",
  vp: "胜利点",
  pirate: "海盗",
  robber: "强盗",
  confirm: "成交",
  cancel: "撤回报价",
  deliver: "护送商队",
  weave: "订购布匹",
  arm: "改装战船",
  attack: "进攻要塞",
  license: "选择商港",
  commission: "认领奇观",
  construct: "修建奇观",
  accept: "接受",
  decline: "拒绝",
  finish_paths: "结束免费建造",
};
export const dev = ["knight", "paths", "plenty", "monopoly", "vp"];
export const devSlot = [5, 8, 7, 6, 9];
export const levels = { cadet: "见习水手", sailor: "航海士", captain: "船长" };
export const scenes = {
  SC_NSHO: {
    symbol: "ship",
    start: "初始村庄须建在主岛",
    title: "海岬远航",
    goal: 13,
    desc: "从主岛出发，驶向三座外岛。抢先登岸，在金矿自由选择资源。",
    short: "一片主岛 · 三座外岛",
  },
  SC_4ISL: {
    symbol: "compass",
    start: "可在四座岛中任选起点",
    title: "四岛航线",
    goal: 12,
    desc: "起点可分布在四座岛上。连接海峡两岸，在关键航道争夺最长商路。",
    short: "四岛分立 · 自由选点",
  },
  SC_FOG: {
    title: "雾海寻踪",
    goal: 12,
    symbol: "eye",
    start: "从迷雾两侧的已知岛屿起步",
    short: "揭开未知地块",
    desc: "从两岸向迷雾延伸。揭开陆地可得资源，每探明三块获 1 分。",
  },
  SC_TTD: {
    title: "穿越沙脊",
    goal: 14,
    symbol: "road",
    start: "初始村庄须在沙脊西侧",
    short: "穿越沙漠，抵达绿洲",
    desc: "从西岸徒步穿过沙脊，或沿岸绕行。首次在东部绿洲建村可得 2 分。",
  },
  SC_FTRI: {
    title: "遗珠部落",
    goal: 13,
    symbol: "anchor",
    start: "从主岛出发，派船前往礼物点",
    short: "寻找礼物与商港",
    desc: "用船触及外岛信标，领取徽记、发展卡或商港许可。护送商队可继续得分。",
  },
  SC_CLVI: {
    title: "织湾商路",
    goal: 14,
    symbol: "trade",
    start: "从主岛出发，与织村建立商路",
    short: "通商织村，交换布匹",
    desc: "用航线连接中立织村，按骰点领取布匹，也可主动订购。每两匹布计 1 分。",
  },
  SC_PIRI: {
    title: "海盗要塞",
    goal: 10,
    symbol: "flag",
    start: "第一座村庄须临海，随后布置船只",
    short: "改装战船，夺回要塞",
    desc: "巡航舰队随骰子移动。武装船只，攻破本色要塞，达 10 分才能获胜。",
  },
  SC_WOND: {
    title: "海上奇观",
    goal: 10,
    symbol: "city",
    start: "初始村庄须建在主岛",
    short: "五项工程，四阶段竞赛",
    desc: "认领一座独有奇观。率先建完四层，或达到 10 分且建造进度独占领先。",
  },
  SC_NEW: {
    title: "自由新世界",
    goal: 12,
    symbol: "refresh",
    start: "在任意有陆地的岛屿落脚",
    short: "随机群岛，可按编号复现",
    desc: "随机生成海岸与海峡。相同规模和编号可以复现地形、数字与港口。",
  },
};
export const scales = { small: "小型", medium: "中型", large: "大型" };
export function goalLabel(id) {
  if (id === "SC_PIRI") return "夺堡且达 10 分";
  if (id === "SC_WOND") return "4 层或 10 分领先";
  if (id === "SC_CLVI") return "14 分或售罄结算";
  return scenes[id].goal + " 分获胜";
}
export function modelVersion(info, board) {
  if (!board) return null;
  return !board.size ? (info.model ? "V1" : null) : info.forecasts?.[board.scene + "/" + board.size];
}
export const projectNames = ["潮声灯塔", "山间水渠", "跨海长桥", "群星学宫", "远洋船坞"];
export const giftNames = { seal: "徽记 +1 分", port: "商港许可", card: "发展卡" };
export const themeNames = { mucha: "穆夏", futurism: "未来主义", minimal: "极简" };
const symbols = {
  qr: "M3 3h6v6H3zM15 3h6v6h-6zM3 15h6v6H3zM13 13h4v4h-4zM21 13v3m0 4v1h-4m-4 0h1",
  home: "M3 11 12 3l9 8v10h-6v-7H9v7H3z",
  users:
    "M3 20v-2a5 5 0 0 1 5-5h3a5 5 0 0 1 5 5v2M9.5 3a4 4 0 1 0 0 8 4 4 0 1 0 0-8M16 4a3.5 3.5 0 0 1 0 7M18 14q4 1 4 6",
  person: "M12 3a4 4 0 1 0 .01 0M4 21v-2q0-5 8-5t8 5v2",
  bot: "M12 2v4M5 6h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2M8 11v2m8-2v2M9 17h6M1 11v4m22-4v4",
  close: "m6 6 12 12M6 18 18 6",
  plus: "M4 12h16M12 4v16",
  minus: "M4 12h16",
  arrow: "M3 12h17m-6-6 6 6-6 6",
  back: "M21 12H4m7-7-7 7 7 7",
  prev: "m15 5-7 7 7 7",
  next: "m9 5 7 7-7 7",
  check: "m4 12 5 5L20 6",
  link: "M10 13a4 4 0 0 0 6 0l4-4a4 4 0 0 0-6-6l-3 3m3 5a4 4 0 0 0-6 0l-4 4a4 4 0 0 0 6 6l3-3",
  copy: "M9 9h11v12H9zM14 6V3H3v12h3",
  sound: "M3 9v6h4l5 4V5L7 9zM16 8q4 4 0 8m3-11q6 7 0 14",
  mute: "M3 9v6h4l5 4V5L7 9zM16 9l6 6m0-6-6 6",
  theme: "M12 3a9 9 0 1 0 1 18c3-1-1-4 2-6 1.5-1 6 1 6-4q-1-8-9-8M7 10h.5M11 7h.5M16 8h.5M7 15h.5",
  book: "M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14",
  network: "M3 8q9-8 18 0M6 12q6-6 12 0M9 16q3-3 6 0M12 20h.01",
  compass: "M12 2a10 10 0 1 0 .001 0M16.5 7.5l-3 6-6 3 3-6z",
  ship: "M3 16h18l-4 4H7zM12 3v10H5zM15 6l4 7h-4z",
  anchor: "M12 2a2.5 2.5 0 1 0 .001 0M12 7v14M8 10h8M3 14q1 7 9 7t9-7M2 17l1-4 4 2m15 2-1-4-4 2",
  road: "M6 21 10 3h4l4 18M2 21h20M12 7v2m0 6v2",
  town: "m3 11 9-8 9 8-1 10h-6v-7h-4v7H4z",
  city: "M3 21V7h6v5h6V4h6v17H3ZM6 4v3m12-6v3m-8 17v-4h4v4",
  move: "M3 7h17l-4-4m5 14H4l4 4M20 7l-4 4M4 17l4-4",
  cards: "M8 5h12v16H8zM5 18l-3-14 12-2M12 13l2-3 2 3-2 3z",
  dice: "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2M7.8 8h.4m7.6 8h.4m-4.4-4h.4m3.6-4h.4m-8.4 8h.4",
  trade: "M2 7h18l-4-4m4 4-4 4M22 17H4l4-4m-4 4 4 4",
  settings: "M4 6h6m4 0h6M4 12h10m4 0h2M4 18h2m4 0h10M10 4v4m6 2v4m-8 2v4",
  log: "M5 3h14v18H5zM9 8h6M9 12h6m-6 4h3",
  chat: "M5 4h14q2 0 2 2v10q0 2-2 2h-9l-6 4v-4q-1 0-1-2V6q0-2 2-2M8 9h8m-8 4h5",
  send: "M3 3l18 9-18 9 3-9zM6 12h15",
  stats: "M4 4v16h17M8 16v-4m5 4V7m5 9V4",
  expand: "M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5",
  collapse: "M9 4v5H4m11-5v5h5M9 20v-5H4m11 5v-5h5",
  cross: "M3 12h4m10 0h4M12 3v4m0 10v4M12 5a7 7 0 1 0 .01 0",
  clock: "M12 2a10 10 0 1 0 .01 0M12 6v6l4 2",
  refresh: "M4 12a8 8 0 1 0 2-5l-2 3M3 4l1 6 6-1",
  trophy: "M6 3h12v5c0 11-12 11-12 0zM6 5H2q0 8 5 8m11-8h4q0 8-5 8m-5 3v4m-5 1h10",
  eye: "M2 12Q12-3 22 12 12 27 2 12zM12 9a3 3 0 1 0 .01 0",
  crown: "m3 6 5 4 4-6 4 6 5-4-2 12H5zM6 21h12",
  tip: "M9 17c0-4-4-4-4-9a7 7 0 1 1 14 0c0 5-4 5-4 9zM9 21h6",
  play: "M6 4v16l14-8z",
  pause: "M8 4v16m8-16v16",
  flag: "M5 22V3c4-4 9 4 15 0v11c-6 4-11-4-15 0",
  more: "M4 12h1m6 0h1m6 0h1",
};
export function icon(k, size = 19) {
  return `<svg class="ico" aria-hidden="true" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${k === "dice" ? 2.4 : 1.75}" stroke-linecap="round" stroke-linejoin="round"><path d="${symbols[k] || symbols.compass}"/></svg>`;
}
export function ib(action, key, label, extra = "") {
  return `<button type="button" data-do="${action}" class="iconbutton" title="${label}" aria-label="${label}" ${extra}>${icon(key)}</button>`;
}
export function button(action, text, symbol = "", cls = "", extras = "") {
  return `<button type="button" data-do="${action}" class="btn ${cls}" ${extras}>${symbol ? icon(symbol) : ""}<span>${text}</span></button>`;
}
export function card(j) {
  return `<span class="art" aria-hidden="true" style="background-position:${((j % 4) / 3) * 100}% ${Math.floor(j / 4) * 50}%"></span>`;
}
export function materials(pile, words = false) {
  return pile
    .map((n, i) =>
      n
        ? `<span class="material" title="${resources[i]}">${card(i)}${words ? resources[i] : ""}${n}</span>`
        : "",
    )
    .join("");
}
export function safeGet(k, d = "") {
  try {
    return localStorage.getItem("sea1:" + k) ?? d;
  } catch {
    return d;
  }
}
export function safePut(k, v) {
  try {
    localStorage.setItem("sea1:" + k, v);
  } catch {}
}
export function identity(i, name) {
  return `<span class="who" style="--seat:${colors[i]}"><b></b>${esc(name || seats[i])}</span>`;
}
let inlineNotice = "";
export function syncNotice() {
  document.querySelectorAll(".game-notice").forEach((el) => {
    el.textContent = inlineNotice;
    el.title = inlineNotice;
  });
}
export function clearNotice() {
  clearTimeout(toast.timer);
  inlineNotice = "";
  syncNotice();
  const el = $("#toast");
  el.classList.remove("visible");
  el.textContent = "";
}
export function toast(text) {
  clearNotice();
  const el = $("#toast");
  const modal = $("#modal");
  if (!modal.open && $(".table-shell")) {
    inlineNotice = text;
    syncNotice();
  } else {
    (modal.open ? modal : document.body).appendChild(el);
    el.textContent = text;
    el.classList.add("visible");
  }
  toast.timer = setTimeout(clearNotice, 3400);
}
export function show(title, body, type = "") {
  const el = $("#modal");
  const opened = el.open;
  if ($("#toast", el)) document.body.appendChild($("#toast"));
  el.className = type;
  el.innerHTML = `<header><h2 id="dialog-title">${esc(title)}</h2><span id="form-clock"></span>${ib("dismiss", "close", "关闭")}</header><section class="modalbody">${body}</section>`;
  if (!opened) el.showModal();
  window.dispatchEvent(new Event("studio-dialog"));
}
export function dismiss() {
  if ($("#toast", $("#modal"))) document.body.appendChild($("#toast"));
  if ($("#modal").open) $("#modal").close();
}
export function textPile(pile) {
  return (
    pile
      ?.map((n, i) => (n ? resources[i] + " ×" + n : ""))
      .filter(Boolean)
      .join("、") || ""
  );
}
export function describe(e, people, short = false) {
  if (!e) return "所有席位已就绪";
  const k = e.kind;
  const dest = people[e.target]?.name;
  const data = {
    roll: () => `掷出 ${sum(e.dice)} 点`,
    town: () =>
      `建造村庄${e.island_bonus ? "，新岛奖励 +" + e.island_bonus + " 分" : e.oasis ? "，绿洲开拓 +2 分" : ""}`,
    road: () => "修建道路",
    ship: () => "建造船只",
    move: () => "调整航线，移动一艘船",
    city: () => "升级城市",
    gold: () => "选择了" + textPile(e.cards),
    buy: () => (e.own?.draw != null ? "抽到" + names[dev[e.own.draw]] : "购买发展卡"),
    robber: () => "移动强盗" + (dest ? "，抢夺 " + dest : ""),
    pirate: () => "移动海盗" + (dest ? "，抢夺 " + dest : ""),
    discard: () => `弃置 ${e.count} 张牌`,
    monopoly: () => `垄断${resources[e.resource]}，收取 ${e.count} 张`,
    plenty: () => "使用丰收，获得" + textPile(e.cards),
    knight: () => (e.armed ? "骑士改装一艘战船" : "打出骑士"),
    license: () => (e.at === 5 ? "获得 3:1 通用商港" : "获得" + resources[e.at] + "专港"),
    weave: () => "向 " + (e.at + 1) + " 号织村订购一匹布",
    deliver: () => "完成商队护送，获得 1 分",
    arm: () => "改装一艘战船",
    attack: () =>
      e.die
        ? `攻堡掷出 ${e.die} 点，${e.hit ? (e.remaining ? "命中，剩 " + e.remaining + " 层" : "夺回要塞 +2 分") : "未命中"}`
        : "进攻要塞",
    commission: () => "认领" + projectNames[e.at],
    construct: () => (e.stage ? `${projectNames[e.at]} 建至第 ${e.stage} 层` : "修建奇观"),
    paths: () => "打出筑路卡",
    finish_paths: () => (e.returned ? "收回筑路卡" : "结束免费建造"),
    bank: () => `用${textPile(e.give)}换${textPile(e.take)}`,
    offer: () => `报价：${textPile(e.give)}换${textPile(e.take)}`,
    confirm: () => `与 ${dest} 成交`,
    accept: () => "接受报价",
    decline: () => "拒绝报价",
    cancel: () => "撤回报价",
    end: () => "结束回合",
  };
  let text = data[k]?.() || names[k] || k;
  if (e.explored)
    text +=
      "，探明" +
      e.explored
        .map(
          ([, kind, r]) =>
            (kind === "sea" ? "海域" : kind === "gold" ? "金矿" : resources[types.indexOf(kind)]) +
            (r != null ? " +1 " + resources[r] : ""),
        )
        .join("、");
  if (e.gifts) text += "，获得" + e.gifts.map((v) => giftNames[v]).join("、");
  if (e.gifts && e.own?.draw != null) text += "（" + names[dev[e.own.draw]] + "）";
  if (e.cloth_link) text += "，织村通商 +1 布";
  if (Array.isArray(e.cloth))
    text +=
      "，" +
      e.cloth
        .map((n, i) => (n ? (people[i]?.name || "") + " +" + n + " 布" : ""))
        .filter(Boolean)
        .join("、");
  if (e.took_cloth || (e.kind === "pirate" && e.cloth === true)) text += "，夺取一匹布";
  if (e.patrol)
    text +=
      "，舰队前进 " +
      e.patrol.strength +
      " 格" +
      e.patrol.results
        .map(([j, n]) => "，" + (people[j]?.name || "") + (n > 0 ? " +1 木材" : " 失去一张资源"))
        .join("");
  if (e.own?.lost != null) text += "，你失去一张" + resources[e.own.lost];
  if (e.own?.took != null) text += "，你获得一张" + resources[e.own.took];
  return (
    (e.timed_out ? "超时自动操作 · " : "") + (short ? "" : (people[e.seat]?.name || "") + " ") + text
  );
}
