import { colors, types, resources, seats, ib, giftNames } from "./common.js";

const R = 54,
  SX = (Math.sqrt(3) * R) / 2,
  SY = R / 2;
const xyWide = ({ x, y }) => [x * SX, y * SY];
const at = ([x, y]) => `translate(${x.toFixed(3)} ${y.toFixed(3)})`;
const line = (a, b) => `M${a[0]},${a[1]}L${b[0]},${b[1]}`;
const horizontal = `0,-54 ${SX},-27 ${SX},27 0,54 -${SX},27 -${SX},-27`;
export function rose() {
  const marks = Array.from(
    { length: 48 },
    (_, i) => `<path d="M0 -41v${i % 3 ? 3 : 6}" transform="rotate(${i * 7.5})"/>`,
  ).join("");
  const tips = Array.from(
    { length: 8 },
    (_, i) =>
      `<g transform="rotate(${i * 45}) scale(${i % 2 ? 0.56 : 1})"><path d="M0 -38 -5 -4 0 0Z" fill="currentColor"/><path d="M0 -38 5 -4 0 0Z"/></g>`,
  ).join("");
  return `<svg class="rose" viewBox="-52 -61 104 113" fill="none" aria-hidden="true" stroke="currentColor" stroke-width=".9"><circle r="43"/><circle r="32"/><circle r="22"/>${marks}${tips}<circle r="4" fill="#0d3743"/><text y="-48" text-anchor="middle" stroke="none" fill="currentColor" font-size="14" font-family="Georgia">N</text></svg>`;
}

function sprite(atlas, slot, x, y, width, height) {
  const cols = atlas === "terrain" ? 3 : 4;
  const rows = atlas === "terrain" ? 2 : 3;
  return `<svg x="${x}" y="${y}" width="${width}" height="${height}" viewBox="${(slot % cols) * 100} ${Math.floor(slot / cols) * 100} 100 100" preserveAspectRatio="none" overflow="hidden"><use href="#${atlas}" width="${cols * 100}" height="${rows * 100}"/></svg>`;
}
function token(value) {
  const count = 6 - Math.abs(value - 7);
  return `<g class="number ${count === 5 ? "red" : ""}"><circle r="19.6" class="outer"/><circle r="17.3" class="inner"/><text y="5.4">${value}</text>${Array.from({ length: count }, (_, j) => `<circle cx="${(j - (count - 1) / 2) * 4.5}" cy="10.7" r="1.75" fill="currentColor"/>`).join("")}</g>`;
}
function boat(c, pirate = false) {
  return `<g class="little-boat ${pirate ? "pirate" : ""}" stroke-linejoin="round" stroke="#091c27" stroke-width="2">
 <path d="M-20 3Q0 6 21 2L14 12Q0 16-14 11Z" fill="${c}"/>
 <path d="M-15 7Q0 10 16 6" stroke="#fff4c9" stroke-width="1.8" fill="none"/>
 <path d="M0 3v-27" fill="none" stroke-width="3.5"/>
 <path d="M-2 -22Q-7 -12-17 0H-2Z" fill="${pirate ? "#231f26" : c}"/>
 <path d="M2 -17Q11 -14 15 0H2Z" fill="${pirate ? "#40353a" : "#fff0ca"}"/>
 <path d="M1 -24 13 -20 1 -16Z" fill="${pirate ? "#ff5940" : c}" stroke-width="1.5"/>
 ${pirate ? '<path d="m-10 -9 6 6m-6 0 6-6" stroke="white" stroke-width="2.3"/>' : ""}
 </g>`;
}
function hit(kind, n, label) {
  return `class="target ${kind}" data-do="map" data-index="${n}" role="button" tabindex="0" aria-label="${label} ${n + 1}"`;
}

export function boardSvg(b, g = null, mode = "", from = null, hint = null) {
  const theme = document.documentElement.dataset.theme;
  const tall = !!g && matchMedia("(max-width:700px) and (orientation:portrait)").matches;
  const xy = tall ? ({ x, y }) => [-y * SY, x * SX] : xyWide;
  const poly = tall ? `54,0 27,${SX} -27,${SX} -54,0 -27,-${SX} 27,-${SX}` : horizontal;
  const pts = b.nodes.map(xy),
    xs = pts.map((p) => p[0]),
    ys = pts.map((p) => p[1]);
  const x = Math.min(...xs) - 6,
    y = Math.min(...ys) - 8;
  const width = Math.max(...xs) - x + 6,
    height = Math.max(...ys) - y + 9;
  const menu = g?.legal ?? {};
  const moves =
    mode === "move"
      ? from == null
        ? Object.keys(menu.move || {}).map(Number)
        : menu.move?.[from]
      : menu[mode];
  const allowed = new Set(Array.isArray(moves) ? moves.map((p) => (Array.isArray(p) ? p[0] : p)) : []);
  const flash = g?.last,
    roadGlory = new Set(g?.lead_path || []);
  const roll = g?.dice?.reduce((a, c) => a + c, 0);
  const prefix = `/assets/art/${theme}/`;
  const quest = g?.quest || b.markers || {};
  const revealed = quest.revealed || {};
  let land = "",
    water = "",
    raised = "",
    ports = "",
    buildings = "",
    pieces = "",
    actions = "";
  b.tiles.forEach((cell, t) => {
    if (revealed[t]) {
      const [kind, number, island] = revealed[t];
      cell = { ...cell, kind, number, island };
    }
    const tr = at(xy(cell));
    const pirate = g ? g.pirate === t : false;
    if (cell.kind === "fog") {
      water += `<g class="mist-cell" transform="${tr}"><title>迷雾 · 将航线延伸至这里以探明地形</title>
      <polygon points="${poly}" fill="url(#mist)" stroke="#a9c7d3" stroke-width="2" stroke-dasharray="5 4"/>
      <path d="M-30 -14q15-6 30 0t30 0M-26 16q13-6 26 0t26 0" stroke="#ecfffa77" stroke-width="3" fill="none"/>
      <text y="8" font-size="28" font-family="Georgia" font-weight="bold" fill="#fff4cc">?</text></g>`;
      return;
    }
    if (!cell.island) {
      water += `<g transform="${tr}"><polygon points="${poly}" class="watercell"/></g>`;
      if (pirate)
        raised += `<g transform="${tr}"><title>海盗 · 周围六条边禁止造船和移船</title><circle r="24" class="danger"/>${boat("#332b32", true)}</g>`;
    } else {
      const band = types.indexOf(cell.kind),
        gold = cell.kind === "gold";
      const label = cell.neutral
        ? "中立岛"
        : gold
          ? "金矿"
          : cell.kind === "desert"
            ? "沙漠"
            : resources[band];
      const robber = g?.robber === t;
      const lit = roll && roll === cell.number && !robber && flash?.kind === "roll";
      const tile = sprite(
        gold ? "cards" : "terrain",
        gold ? 6 : band === -1 ? 5 : band,
        ...(tall ? [-55, -48, 110, 96] : [-48, -55, 96, 110]),
      );
      land += `<g class="land ${lit ? "produced" : ""} ${gold ? "goldtile" : ""}" transform="${tr}"><title>${label}${cell.number ? " · " + cell.number + " 点" : ""}</title>
         <polygon points="${poly}" class="landbase"/>
         <g clip-path="url(#cut)">${tile}</g>
         <polygon points="${poly}" class="landrim"/>
         ${cell.number ? token(cell.number) : ""}
         ${cell.ridge ? '<text y="6" class="ridge-label">沙</text>' : ""}
         ${cell.oasis ? '<g class="oasis-mark"><circle cy="-31" r="11"/><text y="-25">东</text></g>' : ""}
         ${cell.neutral ? ' <polygon points="' + poly + '" fill="#562f1559"/>' : ""}
         ${gold ? '<path d="M-16 23h32l-3 14h-26z" fill="#7a410c"/><text class="goldmark" y="34">金矿</text>' : ""}
         </g>`;
      if (robber)
        raised += `<g transform="${tr}"><title>强盗 · 这块地暂停生产</title><circle r="21" class="danger"/>${sprite("pieces", 8, -25, -26, 50, 52)}${cell.number ? `<text class="blockednum" y="32">${cell.number}</text>` : ""}</g>`;
    }
    if ((mode === "pirate" || mode === "robber") && allowed.has(t)) {
      actions += `<g transform="${tr}" ${hit("hextarget", t, mode === "pirate" ? "移动海盗到海域" : "移动强盗到地块")}><polygon points="${poly}" transform="scale(.92)" class="target-face ${hint?.at === t ? "hinted" : ""}"/></g>`;
    }
  });
  const badge = (n, face, label, fill, ink = "#102833") =>
    `<g class="mission-marker" transform="${at(pts[n])}"><title>${label}</title><circle r="20" fill="${fill}" stroke="#0c2631" stroke-width="3"/><circle r="16.8" fill="none" stroke="${ink}" stroke-width="1.2"/><text fill="${ink}" font-size="17" font-weight="bold" y="6">${face}</text></g>`;
  let markers = "";
  quest.gifts?.forEach((gift, j) => {
    const taken = gift.owner != null;
    const title = giftNames[gift.kind];
    const mark = taken ? "已" : { port: "港", card: "卡", seal: "分" }[gift.kind];
    markers += badge(
      gift.n,
      mark + (j + 1),
      "礼物 " + (j + 1) + " · " + title + (taken ? " · " + seats[gift.owner] + "方已领取" : ""),
      taken ? colors[gift.owner] : "#fbe19c",
    );
  });
  quest.villages?.forEach((v, j) => {
    markers += `<g transform="${at(pts[v.n])}" class="mission-marker">
     <title>织村 ${j + 1} 号 · 掷出 ${v.number} 时产布 · 余 ${v.left} 匹</title>
     <rect x="-22" y="-23" width="44" height="46" rx="9" stroke="#23132d" stroke-width="3" fill="${v.left ? "#9756a2" : "#415966"}"/>
     <text y="-4" font-size="16" fill="white">${j + 1} 号</text><text y="16" font-size="20" fill="#ffe8ad">${v.number}</text>
     ${v.partners.map((i, k) => `<circle r="5" fill="${colors[i]}" stroke="#12232d" cx="${k * 10 - 14}" cy="22"/>`).join("")}</g>`;
  });
  if (quest.track) {
    const waypoints = quest.track.map((n) => xy(b.tiles[n]));
    water += `<g class="patrol-path"><path d="M${waypoints.map((p) => p.join(",")).join(" L")}Z" fill="none" stroke="#ffa77c" stroke-dasharray="5 6" stroke-width="3.2"/>${waypoints
      .map((p, j) => {
        const a = waypoints[(j + 1) % waypoints.length];
        return `<path d="M-6-6 7 0-6 6Z" transform="translate(${(p[0] + a[0]) / 2} ${(p[1] + a[1]) / 2}) rotate(${(Math.atan2(a[1] - p[1], a[0] - p[0]) * 180) / Math.PI})" fill="#ffad73"/>`;
      })
      .join("")}</g>`;
  }
  quest.forts?.forEach((n, i) => {
    const hp = g?.players[i]?.fort ?? 3;
    markers += `<g transform="${at(pts[n])}" class="fort-mark">
    <title>${seats[i]}方要塞 · ${hp ? "还需命中 " + hp + " 次" : "已攻克"}</title>
    <path d="M-23 20v-39h10v8h7v-8H6v8h7v-8h10v39Z" fill="${colors[i]}" stroke="#102431" stroke-width="3"/>
    <text y="12" font-size="19" fill="#0b1d26">${hp ? "×" + hp : "胜"}</text></g>`;
  });
  b.ports.forEach((p) => {
    const e = b.edges[p.edge],
      a = pts[e.a],
      z = pts[e.b],
      s = xy(b.tiles[p.tile]);
    const m = [(a[0] + z[0]) / 2, (a[1] + z[1]) / 2];
    const h = [m[0] + (s[0] - m[0]) * 0.73, m[1] + (s[1] - m[1]) * 0.73];
    const resource = types.indexOf(p.kind);
    const trail = [a, z]
      .map((n) =>
        line(
          [h[0] + (n[0] - m[0]) * 0.32, h[1] + (n[1] - m[1]) * 0.32],
          [m[0] + (n[0] - m[0]) * 0.58, m[1] + (n[1] - m[1]) * 0.58],
        ),
      )
      .join(" ");
    ports += `<g class="port"><title>${resource < 0 ? "通用港 3:1" : resources[resource] + "专港 2:1"}</title><path d="${trail}" stroke="#5b3823" stroke-width="8"/><path d="${trail}" stroke="#e7b978" stroke-width="4.5" stroke-dasharray="3 1"/>
   <g transform="${at(h)}"><rect x="-27" y="-13" width="54" height="26" rx="10" fill="#0a2833" stroke="#efcf88" stroke-width="2"/>
   ${resource < 0 ? sprite("pieces", 9, -24, -11, 22, 22) : sprite("cards", resource, -24, -10, 20, 20)}
   <text x="9" y="5">${resource < 0 ? "3:1" : "2:1"}</text></g></g>`;
  });
  b.edges.forEach((edge, e) => {
    const a = pts[edge.a],
      z = pts[edge.b],
      mid = [(a[0] + z[0]) / 2, (a[1] + z[1]) / 2];
    const angle = (Math.atan2(z[1] - a[1], z[0] - a[0]) * 180) / Math.PI;
    const tr = at(mid),
      link = g?.links[e];
    if (link) {
      const i = Math.abs(link) - 1,
        c = colors[i];
      const active = flash?.at === e && ["road", "ship", "move"].includes(flash.kind);
      pieces += `<g transform="${tr}" class="edge-piece ${active ? "placed" : ""}">
        <title>${seats[i]}方 · ${link < 0 ? "船只" : "道路"}</title>
        <g transform="rotate(${angle})">
          ${roadGlory.has(e) ? '<rect x="-24" y="-8" rx="7" width="48" height="16" fill="#ffc446"/>' : ""}
          <rect x="-23" y="-5.5" width="46" height="11" rx="4" fill="${c}" stroke="#132631" stroke-width="2.7"/>
          <path d="M-19 -2h38" stroke="#ffffff80" stroke-width="1.6"/>
        </g>
        ${link < 0 ? `<g transform="translate(0 -4) scale(.86)">${boat(c)}</g>` : ""}</g>`;
    }
    if (mode === "move" && from === e) actions += `<circle transform="${tr}" class="origin" r="22"/>`;
    if (["ship", "road", "move"].includes(mode) && allowed.has(e)) {
      const selected =
        (hint?.at === e && hint?.kind === mode) || (mode === "move" && from == null && hint?.from === e);
      actions += `<g transform="${tr} rotate(${angle})" ${hit("edgetarget", e, mode === "road" ? "道路" : mode === "ship" ? "船位" : "移船")}>
         <rect x="-23" width="46" y="-21" height="42" rx="12" fill="transparent"/>
         <rect class="target-face ${selected ? "hinted" : ""}" x="-20" width="40" y="-7" height="14" rx="6"/>
         <path d="M-9 0H9" fill="none" stroke="#183128" stroke-width="2.4" pointer-events="none"/>
       </g>`;
    }
  });
  b.nodes.forEach((node, n) => {
    const tr = at(pts[n]),
      v = g?.houses[n];
    if (v) {
      const i = Math.abs(v) - 1,
        city = v < 0;
      buildings += `<g transform="${tr}" class="house ${flash?.at === n && ["town", "city"].includes(flash.kind) ? "placed" : ""}">
       <title>${seats[i]}方 · ${city ? "城市" : "村庄"}</title>
       <circle r="${city ? 20 : 16}" fill="#0a1a20" stroke="${colors[i]}" stroke-width="2"/>
       ${city ? sprite("pieces", i + 4, -25, -27, 50, 47) : sprite("pieces", i, -19, -21, 38, 38)}
       </g>`;
    }
    if ((mode === "town" || mode === "city") && allowed.has(n)) {
      const around = node.tiles.map((t) => revealed[t] || [b.tiles[t].kind, b.tiles[t].number]);
      const production = around.reduce((sum, [, num]) => sum + (num ? 6 - Math.abs(num - 7) : 0), 0);
      const coast = around.some(([kind]) => kind === "sea");
      actions += `<g transform="${tr}" ${hit("sitetarget", n, mode === "town" ? "建村交叉口" : "升级节点")}>
        <title>${production} 个产出点${coast ? " · 沿海" : ""}</title>
        <circle r="26" fill="transparent"/><circle class="target-face ${hint?.at === n && hint?.kind === mode ? "hinted" : ""}" r="${mode === "city" ? 17 : tall ? 15 : 11.8}"/>
        <path d="M-5 0H5M0-5V5" stroke="#08382f" stroke-width="3"/></g>`;
    }
  });
  return `<svg class="map-svg" viewBox="${x} ${y} ${width} ${height}" role="group" aria-label="群岛棋盘">
  <defs>
  <linearGradient id="mist" x2="0" y2="1"><stop stop-color="#92afc6"/><stop offset="1" stop-color="#47677b"/></linearGradient>
  <clipPath id="cut"><polygon points="${poly}"/></clipPath>
  <image id="terrain" width="300" height="200" href="${prefix}terrain.webp"/>
  <image id="cards" width="400" height="300" href="${prefix}cards.webp"/>
  <image id="pieces" width="400" height="300" href="${prefix}pieces.webp"/>
  </defs>
  ${water}${land}${ports}${raised}${pieces}${buildings}${markers}${actions}
 </svg>`;
}

export function mapTools() {
  return `<div class="map-tools">${ib("zoom-in", "plus", "放大海图")}${ib("zoom-out", "minus", "缩小海图")}${ib("recenter", "cross", "复位海图")}${ib("expand", "expand", "切换大图")}</div>`;
}

export const camera = { s: 1, x: 0, y: 0 };
export function transform() {
  const img = document.querySelector(".play-map .map-svg");
  if (!img) return;
  const r = img.parentElement.getBoundingClientRect();
  const x = r.width * (camera.s - 1) * 0.5,
    y = r.height * (camera.s - 1) * 0.5;
  camera.x = Math.max(-x, Math.min(x, camera.x));
  camera.y = Math.max(-y, Math.min(y, camera.y));
  img.style.transform = `translate(${camera.x}px,${camera.y}px) scale(${camera.s})`;
}
export function zoom(factor, cx = 0, cy = 0) {
  const next = Math.min(4, Math.max(1, camera.s * factor));
  camera.x = cx + ((camera.x - cx) * next) / camera.s;
  camera.y = cy + ((camera.y - cy) * next) / camera.s;
  camera.s = next;
  transform();
}
export function reset() {
  camera.x = 0;
  camera.y = 0;
  camera.s = 1;
  transform();
}
export function gestures() {
  const fingers = new Map();
  let start = null,
    moved = false,
    ignored = 0;
  function onMap(e) {
    return e.target.closest(".play-map") && !e.target.closest(".map-tools");
  }
  document.addEventListener(
    "click",
    (e) => {
      if (onMap(e) && e.detail > 0 && performance.now() < ignored) {
        e.preventDefault();
        e.stopPropagation();
      }
    },
    true,
  );
  document.addEventListener(
    "wheel",
    (e) => {
      if (!onMap(e)) return;
      const box = e.target.closest(".play-map").getBoundingClientRect();
      e.preventDefault();
      zoom(
        e.deltaY > 0 ? 0.87 : 1.15,
        e.clientX - box.x - box.width / 2,
        e.clientY - box.y - box.height / 2,
      );
    },
    { passive: false },
  );
  document.addEventListener("pointerdown", (e) => {
    if (!onMap(e)) return;
    fingers.set(e.pointerId, [e.clientX, e.clientY]);
    if (fingers.size === 1) {
      start = [e.clientX, e.clientY, camera.x, camera.y];
      moved = false;
    } else moved = true;
  });
  document.addEventListener("pointermove", (e) => {
    const last = fingers.get(e.pointerId);
    if (!last) return;
    const next = [e.clientX, e.clientY];
    if (fingers.size === 2) {
      const second = [...fingers.entries()].find((a) => a[0] !== e.pointerId)[1];
      const d = (p) => Math.hypot(p[0] - second[0], p[1] - second[1]);
      const box = document.querySelector(".play-map")?.getBoundingClientRect();
      if (box && d(last) > 4)
        zoom(
          d(next) / d(last),
          (next[0] + second[0] - box.width) / 2 - box.x,
          (next[1] + second[1] - box.height) / 2 - box.y,
        );
    } else if (start && Math.hypot(next[0] - start[0], next[1] - start[1]) > 6) {
      moved = true;
      camera.x = start[2] + next[0] - start[0];
      camera.y = start[3] + next[1] - start[1];
      transform();
    }
    fingers.set(e.pointerId, next);
  });
  for (const event of ["pointerup", "pointercancel"])
    document.addEventListener(event, (e) => {
      if (!fingers.delete(e.pointerId)) return;
      if (moved) ignored = performance.now() + 320;
      if (fingers.size === 1) start = [...[...fingers.values()][0], camera.x, camera.y];
    });
  document.addEventListener("keydown", (e) => {
    if ((e.key === "Enter" || e.key === " ") && e.target.matches("svg [data-do]")) {
      e.preventDefault();
      e.target.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    }
  });
  window.addEventListener("resize", transform);
}
