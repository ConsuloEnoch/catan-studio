import { types, resources, seats, ib, giftNames } from "./common.js";
import {
  fleet,
  teamInk,
  sprite,
  atlasDefs,
  numberToken,
  shoreline,
  harbor,
  routeShip,
  corsair,
  panoramas,
  patrolLine,
  giftMarker,
  weaverMarker,
  fortMarker,
  portObstacles,
} from "./nautical.js";

const R = 54,
  SX = (Math.sqrt(3) * R) / 2,
  SY = R / 2;
const xyWide = ({ x, y }) => [x * SX, y * SY];
const at = ([x, y]) => `translate(${x.toFixed(3)} ${y.toFixed(3)})`;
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

function road(c, angle, glory, ship) {
  const y = { mucha: "243 100 14", minimal: "235 100 30", futurism: "238 100 24" }[
    document.documentElement.dataset.theme
  ];
  return `<g transform="rotate(${angle})">
    ${glory ? '<rect x="-25" y="-8" rx="7" width="50" height="16" fill="#ffc446"/>' : ""}
    ${
      ship
        ? `<path d="M-24 0H24" stroke="#061c2a" stroke-width="8" stroke-linecap="round"/>
      <path d="M-24 0H24" stroke="${c}" stroke-width="5" stroke-linecap="round" stroke-dasharray="8 5"/>`
        : `<rect x="-23" y="-5.5" width="46" height="11" rx="3" fill="#132631" stroke="#fff5d580" stroke-width="1.4"/>
     <svg class="road-piece" x="-22" y="-4.5" width="44" height="9" viewBox="300 ${y}" preserveAspectRatio="none" overflow="hidden" style="isolation:isolate">
       <use href="#pieces" width="400" height="300"/>
       <rect x="300" y="220" width="100" height="60" fill="${c}" style="mix-blend-mode:multiply"/>
     </svg>`
    }
  </g>`;
}
function hit(kind, n, label) {
  return `class="target ${kind}" data-do="map" data-index="${n}" role="button" tabindex="0" aria-label="${label} ${n + 1}"`;
}

export function boardSvg(b, g = null, mode = "", from = null, hint = null, split = false) {
  const light = [];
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
  const quest = g?.quest || b.markers || {};
  const revealed = quest.revealed || {};
  let land = "",
    water = "",
    raised = "",
    ports = "",
    buildings = "",
    pieces = "",
    actions = "";
  const tiles = b.tiles.map((cell, t) => {
    if (!revealed[t]) return cell;
    const [kind, number, island] = revealed[t];
    return { ...cell, kind, number, island };
  });
  const { coast, shallow } = shoreline(b.edges, tiles, pts);
  const painted = panoramas(b, tiles, xy, poly, tall);
  water += painted.mist;
  land += painted.coasts;
  const harbors = new Set(b.ports.map((p) => p.tile));
  const patrol = !!quest.track;
  const pirateAt = g?.pirate ?? quest.track?.[0];
  tiles.forEach((cell, t) => {
    const tr = at(xy(cell));
    if (cell.kind === "fog") {
      water += `<g class="mist-cell" transform="${tr}" role="img" aria-label="未探明的海格">
        <title>迷雾 · 将航线延伸至这里以探明地形</title>
        <polygon points="${poly}" class="mist-rim"/>
        <circle class="fog-sign" r="15"/><text y="8">?</text>
      </g>`;
      return;
    }
    if (!cell.island) {
      water += `<g transform="${tr}"><polygon points="${poly}" class="watercell ${shallow.has(t) ? "coastal" : ""}"/></g>`;
      if (t === pirateAt) raised += corsair(tr, harbors.has(t), patrol, poly);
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
      if (lit) light.push(t);
      const tile = gold
        ? sprite("exploration", 0, -55, -55, 110)
        : sprite("terrain", band === -1 ? 5 : band, -55, -55, 110);
      const detail =
        (cell.oasis ? "东岸绿洲 · " : cell.ridge ? "沙脊 · " : "") +
        label +
        (cell.number ? " · " + cell.number + " 点" : "");
      land += `<g data-hex="${t}" data-resource="${band}" data-terrain="${cell.neutral ? "neutral" : cell.kind}"
        class="land ${!split && lit ? "produced" : ""} ${gold ? "goldtile" : ""}" transform="${tr}" role="img" aria-label="${detail}">
        <title>${detail}</title>
        ${cell.neutral || cell.ridge ? "" : `<polygon points="${poly}" class="landbase"/><g clip-path="url(#cut)">${tile}</g>`}
        <polygon points="${poly}" class="landrim"/>
        ${cell.number ? numberToken(cell.number) : ""}
        ${cell.ridge ? '<g class="ridge-badge" transform="translate(0 30)"><rect x="-19" y="-10" width="38" height="18" rx="5"/><text y="4">沙脊</text></g>' : ""}
        ${
          cell.oasis
            ? `<g class="oasis-mark" transform="translate(0 -30)">
          <rect x="-21" y="-10" width="42" height="21" rx="7"/>
          ${sprite("fleet", fleet.palm, -20, -12, 22)}<text x="10" y="5">东</text></g>`
            : ""
        }
        ${
          gold
            ? `<g class="ore-sign" transform="translate(0 29)">
          <rect x="-21" y="-10" width="42" height="21" rx="7"/>
          ${sprite("fleet", fleet.gold, -21, -12, 24)}<text x="10" y="5">金</text></g>`
            : ""
        }
       </g>`;
      if (robber)
        raised += `<g transform="${tr}"><title>强盗 · 这块地暂停生产</title>
         ${cell.number ? '<circle class="blockade" r="20" stroke="#c0341e" stroke-width="2.8" stroke-dasharray="6 3" fill="#74271224"/>' : ""}
         <circle data-loot="robber" r="1" fill="none"/><g data-pawn="robber" data-offset="${cell.number ? "-26,9" : cell.ridge ? "0,-7" : "0,-1"}">
          ${cell.number ? sprite("pieces", 8, -44, -9, 36, 36) : sprite("pieces", 8, -25, cell.ridge ? -32 : -26, 50, 50)}
         </g></g>`;
    }
    if ((mode === "pirate" || mode === "robber") && allowed.has(t)) {
      actions += `<g transform="${tr}" ${hit("hextarget", t, mode === "pirate" ? "移动海盗到海域" : "移动强盗到地块")}><polygon points="${poly}" transform="scale(.92)" class="target-face ${hint?.at === t ? "hinted" : ""}"/></g>`;
    }
  });
  water += coast;
  if (quest.track) water += patrolLine(quest.track.map((i) => xy(tiles[i])));
  let markers = "";
  quest.gifts?.forEach((gift, j) => {
    markers += giftMarker(gift, j, at(pts[gift.n]), giftNames, seats);
  });
  quest.villages?.forEach((v, j) => {
    markers += weaverMarker(v, j, at(pts[v.n]));
  });
  quest.forts?.forEach((n, i) => {
    markers += fortMarker(i, at(pts[n]), g?.players[i]?.fort ?? 3, seats[i]);
  });
  const obstacles = portObstacles(b, g, quest, pts);
  for (const p of b.ports)
    ports += harbor(
      p,
      b.edges[p.edge],
      pts,
      xy(tiles[p.tile]),
      g?.links[p.edge] < 0,
      pirateAt === p.tile,
      resources,
      types,
      obstacles,
    );
  b.edges.forEach((edge, e) => {
    const a = pts[edge.a],
      z = pts[edge.b],
      mid = [(a[0] + z[0]) / 2, (a[1] + z[1]) / 2];
    const angle = (Math.atan2(z[1] - a[1], z[0] - a[0]) * 180) / Math.PI;
    const tr = at(mid),
      link = g?.links[e];
    if (link) {
      const i = Math.abs(link) - 1,
        c = teamInk[i];
      const active = flash?.at === e && ["road", "ship", "move"].includes(flash.kind);
      pieces += `<g transform="${tr}" data-edge="${e}" class="edge-piece ${active ? "placed" : ""}">
        <circle r="1" fill="none" data-hand-source="edge"/><title>${seats[i]}方 · ${link < 0 ? "船只" : "道路"}</title>
        ${road(c, angle, roadGlory.has(e), link < 0)}
        ${link < 0 ? routeShip(edge, pts, g.houses, i, theme) : ""}</g>`;
    }
    if (mode === "move" && from === e) actions += `<circle transform="${tr}" class="origin" r="22"/>`;
    if (["ship", "road", "move"].includes(mode) && allowed.has(e)) {
      const selected =
        (hint?.at === e && hint?.kind === mode) ||
        (mode === "move" && from == null && hint?.from === e);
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
      buildings += `<g transform="${tr}" data-node="${n}" class="house ${flash?.at === n && ["town", "city"].includes(flash.kind) ? "placed" : ""}">
       <circle r="1" fill="none" data-hand-source="site"/><title>${seats[i]}方 · ${city ? "城市" : "村庄"}</title>
       <g class="house-model">${city ? sprite("pieces", i + 4, -22, -22, 44, 44) : sprite("pieces", i, -17, -17, 34, 34)}</g>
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
  const shell = `<svg class="map-svg" viewBox="${x} ${y} ${width} ${height}" role="group" aria-label="群岛棋盘">
  ${atlasDefs(theme, poly, b, !!g)}
  ${split ? "" : water + land + ports + raised + pieces + buildings + markers + actions}
 </svg>`;
  return split
    ? { shell, water, land, ports, raised, pieces, buildings, markers, actions, light }
    : shell;
}

export function mapTools() {
  return `<div class="map-tools">${ib("zoom-in", "plus", "放大海图")}${ib("zoom-out", "minus", "缩小海图")}${ib("recenter", "cross", "复位海图")}${ib("expand", "expand", "切换大图")}</div>`;
}
