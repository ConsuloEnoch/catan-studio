// The slot order in the artwork is explicit. Neither server ordering nor
// localised titles should change the picture for a voyage or cargo.
export const atlasRoot = "/sea/assets/art/naval-23/";
const chapters = [
  "SC_NSHO",
  "SC_4ISL",
  "SC_FOG",
  "SC_TTD",
  "SC_FTRI",
  "SC_CLVI",
  "SC_PIRI",
  "SC_WOND",
  "SC_NEW",
];
export const fleet = Object.freeze({
  pirate: 4,
  anchor: 5,
  fort: 6,
  weaver: 7,
  gold: 8,
  silk: 9,
  chest: 10,
  palm: 11,
});
export const cargo = Object.freeze({ medal: 5, frigate: 6, project: 7 });
export const teamInk = ["#ed352f", "#168aff", "#ff9e14", "#fff7e8"];
export function chapterArt(scene) {
  const slot = chapters.indexOf(scene);
  if (slot < 0) return "";
  return `<i class="voyage-print" aria-hidden="true" data-illustration="${chapters[slot]}" style="background-position:${(slot % 3) * 50}% ${Math.floor(slot / 3) * 50}%"></i>`;
}
export function emblem(group, slot, skin) {
  const art = skin ? `--chart-fleet:url('${atlasRoot}${skin}/fleet.webp');` : "";
  return `<i class="nautical-icon ${group}-icon" aria-hidden="true" data-slot="${slot}" style="${art}background-position:${((slot % 4) * 100) / 3}% ${Math.floor(slot / 4) * 50}%"></i>`;
}
// Decode the neutral-island painting while the player reads the picker.
// The browser shares the URL with the SVG image. Hold at most one theme
// and leave low-data mode and actual table updates completely unblocked.
let pendingIsland;
export function prepareIslands(scene = null) {
  if (scene != null && !Object.hasOwn(shoreScene, scene)) return;
  if (navigator.connection?.saveData) return;
  const theme = document.documentElement.dataset.theme;
  const url = atlasRoot + theme + "/outposts.webp";
  if (pendingIsland?.getAttribute("src") === url) return;
  const picture = new Image();
  pendingIsland = picture;
  picture.fetchPriority = "low";
  picture.decoding = "async";
  picture.onerror = () => {
    if (pendingIsland === picture) pendingIsland = null;
  };
  picture.src = url;
  picture.decode?.().catch(() => {});
}
export function atlasDefs(theme, polygon, board, playing) {
  const scene = board.scene;
  const exploration =
    scene === "SC_FTRI" || board.tiles.some((t) => t.kind === "gold" || t.kind === "fog");
  const base = `/sea/assets/art/${theme}/`;
  const skin = atlasRoot + theme + "/";
  return `<defs>
    <clipPath id="cut"><polygon points="${polygon}"/></clipPath>
    <image id="terrain" width="300" height="200" href="${base}terrain.webp"/>
    ${scene === "SC_FTRI" ? `<image id="cards" width="400" height="300" href="${base}cards.webp"/>` : ""}
    ${playing ? `<image id="pieces" width="400" height="300" href="${base}pieces.webp"/>` : ""}
    <image id="fleet" width="400" height="300" href="${skin}fleet.webp"/>
    <image id="cargo" width="400" height="300" href="${atlasRoot}cargo.webp"/>
    ${exploration ? `<image id="exploration" width="300" height="100" href="${skin}exploration.webp"/>` : ""}
    ${shoreScene[scene] != null ? `<image id="outposts" width="450" height="300" href="${skin}outposts.webp"/>` : ""}
    <linearGradient id="number-rim" x2=".24" y2="1">
      <stop stop-color="var(--coin-rim-light)" /><stop offset=".48" stop-color="var(--coin-rim)" />
      <stop offset="1" stop-color="var(--coin-rim-dark)" />
    </linearGradient>
    <linearGradient id="number-face" x2="0" y2="1">
      <stop stop-color="var(--coin-top)"/><stop offset="1" stop-color="var(--coin-bottom)"/>
    </linearGradient>
  </defs>`;
}
// Effects go on a wrapper group so Chromium keeps the nested SVG clipped.
export function sprite(atlas, slot, x, y, width, height = width) {
  const cols = atlas === "terrain" || atlas === "exploration" ? 3 : 4;
  const rows = atlas === "exploration" ? 1 : atlas === "terrain" ? 2 : 3;
  const left = (slot % cols) * 100,
    top = Math.floor(slot / cols) * 100;
  // A small inset on full-bleed texture sheets avoids colour bleeding with
  // linear filtering. Transparent icons already have a gutter on every side.
  const d = atlas === "terrain" || atlas === "exploration" ? 1 : 0;
  return `<svg x="${x}" y="${y}" width="${width}" height="${height}" viewBox="${left + d} ${top + d} ${100 - 2 * d} ${100 - 2 * d}" preserveAspectRatio="none" overflow="hidden" aria-hidden="true"><use href="#${atlas}" width="${cols * 100}" height="${rows * 100}"/></svg>`;
}
export function numberToken(value) {
  const pips = 6 - Math.abs(value - 7);
  const row = Array.from(
    { length: pips },
    (_, j) => `<circle cx="${(j - (pips - 1) / 2) * 4.65}" cy="11" r="1.7" fill="currentColor"/>`,
  ).join("");
  return `<g class="number ${pips === 5 ? "red" : ""}" data-roll="${value}">
    <circle r="20.6" cy="1.7" class="token-under"/>
    <circle r="20.2" class="outer"/><circle r="17.4" class="inner"/>
    <text y="5.4">${value}</text>${row}</g>`;
}

// Use the public, currently revealed topology. A fog tile never contributes
// coastline or near-shore colours until its terrain is actually known.
export function shoreline(edges, tiles, points) {
  const path = [];
  const shallow = new Set();
  for (const edge of edges) {
    if (edge.tiles.length !== 2) continue;
    const [a, b] = edge.tiles;
    if (tiles[a].kind === "fog" || tiles[b].kind === "fog") continue;
    if (Boolean(tiles[a].island) === Boolean(tiles[b].island)) continue;
    shallow.add(tiles[a].island ? b : a);
    const [x, y] = points[edge.a],
      [u, v] = points[edge.b];
    path.push(`M${x.toFixed(2)} ${y.toFixed(2)}L${u.toFixed(2)} ${v.toFixed(2)}`);
  }
  const d = path.join("");
  const coast = d
    ? `<g class="shoreline" fill="none" stroke-linecap="round" aria-hidden="true">
    <path class="shelf" d="${d}"/>
    <path class="shallows" d="${d}"/>
    <path class="whitewater" d="${d}"/>
    <path class="strand" d="${d}"/>
    </g>`
    : "";
  return { coast, shallow };
}

function wake(x, y, span) {
  return `<g transform="translate(${x} ${y}) scale(${span})" fill="none" stroke-linecap="round">
    <path d="M-20 0Q-15-2-10 0T0 0T10 0T20 0" stroke="#092c40" stroke-width="4"/>
    <path d="M-20 0Q-15-2-10 0T0 0T10 0T20 0M-13 4q4-2 9 0M1 4q5 2 12-1" stroke="#d4ffff" stroke-width="1.7"/>
  </g>`;
}

function shipPose(edge, points, houses) {
  const a = points[edge.a],
    z = points[edge.b];
  const left = !!houses[edge.a],
    right = !!houses[edge.b];
  const direction = (Number(left) - Number(right)) * 0.15;
  const dx = (z[0] - a[0]) * direction,
    dy = (z[1] - a[1]) * direction;
  const scale = left && right ? 0.64 : left || right ? 0.86 : 1;
  return { dx, dy, scale };
}

export function routeShip(edge, points, houses, index, theme) {
  const { dx, dy, scale } = shipPose(edge, points, houses);
  const y = theme === "futurism" ? 12 : 18;
  // Keep the animation's transform on the outer group, in map units.
  return `<g class="ship-model" data-fleet="${index}"><g transform="translate(${dx} ${dy}) scale(${scale})">
    <ellipse cy="${y - 3}" rx="19" ry="5" fill="#00131f80"/>
    <g class="vessel-body">${sprite("fleet", index, -23, -25, 46)}</g>${wake(0, y, 1)}
  </g></g>`;
}

export function corsair(tr, hasPort, patrol, poly) {
  const y = hasPort ? 15 : 0,
    size = hasPort ? 48 : 61;
  const ring = hasPort
    ? `<polygon class="blockade" points="${poly}" transform="scale(.94)"/>`
    : '<circle class="blockade" r="33"/>';
  const label = patrol ? "海盗舰队 · 随较小骰点沿箭头巡航" : "海盗 · 周围六条边禁止造船和移船";
  return `<g transform="${tr}" class="corsair" role="img" aria-label="${label}">
     <title>${label}</title>${ring}<circle data-loot="pirate" r="1" fill="none"/>
     <g data-pawn="pirate" data-offset="0,${y}">
      <g transform="translate(0 ${y})" class="ship-model">
       <g class="raider-body">${sprite("fleet", fleet.pirate, -size / 2, -size / 2 - 2, size)}</g>
       ${wake(0, size * 0.4, hasPort ? 0.96 : 1.22)}
      </g>
     </g></g>`;
}
function point(v) {
  return v.map((c) => c.toFixed(2)).join(" ");
}
// Resolve label collisions in map units at render time, never by measuring
// an unclipped SVG atlas in screen space. Only the label and its piers move.
export function portObstacles(board, game, quest, points) {
  const obstacles = [];
  const insert = (pos, width, height = width) => obstacles.push([pos[0], pos[1], width, height]);
  for (const item of quest.gifts || []) insert(points[item.n], 23);
  for (const item of quest.villages || []) insert(points[item.n], 26);
  for (const node of quest.forts || []) insert(points[node], 24);
  if (game) {
    game.houses.forEach((piece, i) => {
      if (piece) insert(points[i], piece < 0 ? 22 : 17);
    });
    game.links.forEach((link, i) => {
      if (link >= 0) return;
      const edge = board.edges[i],
        a = points[edge.a],
        b = points[edge.b];
      const pose = shipPose(edge, points, game.houses);
      insert(
        [(a[0] + b[0]) / 2 + pose.dx, (a[1] + b[1]) / 2 + pose.dy - 2 * pose.scale],
        23 * pose.scale,
      );
    });
  }
  return obstacles;
}
function anchorPort(target, center, obstacles, pirate) {
  const nearby = obstacles.filter(
    ([x, y]) => Math.abs(center[0] - x) < 86 && Math.abs(center[1] - y) < 78,
  );
  if (!nearby.length) return target;
  let lowest = Infinity,
    point = target;
  const score = (x, y) => {
    let cost = (x - target[0]) ** 2 + (y - target[1]) ** 2;
    for (const [ox, oy, w, h] of nearby) {
      const overlapX = Math.max(0, 33 + w - Math.abs(ox - x));
      const overlapY = Math.max(0, 17 + h - Math.abs(oy - y));
      cost += overlapX * overlapY * 38;
    }
    if (cost < lowest) {
      lowest = cost;
      point = [x, y];
    }
  };
  score(...target);
  if (lowest === 0) return target;
  // Except for a port sharing the tile with the pirate, keep every corner
  // comfortably inside its sea hex. Prevent large jumps to neighbouring ports.
  for (let u = -12; u <= 12; u += 3) {
    if (pirate) {
      score(center[0] + u, target[1]);
      continue;
    }
    for (let v = -15; v <= 15; v += 3) {
      if (Math.abs(u) * 0.65 + Math.abs(v) > 18) continue;
      score(center[0] + u, center[1] + v);
    }
  }
  return point;
}
export function harbor(p, edge, points, center, occupied, pirate, resources, kinds, obstacles) {
  const a = points[edge.a],
    z = points[edge.b],
    m = [(a[0] + z[0]) / 2, (a[1] + z[1]) / 2];
  const length = occupied ? 1.13 : 0.91;
  const target = pirate ? [center[0], center[1] - 23] : m.map((v, j) => v + (center[j] - v) * length);
  const h = anchorPort(target, center, obstacles, pirate);
  obstacles.push([h[0], h[1], 32, 16]);
  const n = kinds.indexOf(p.kind);
  const ratio = n < 0 ? "3:1" : "2:1";
  const name = (n < 0 ? "通用港" : resources[n] + "专港") + " " + ratio;
  const icon = n < 0 ? sprite("fleet", fleet.anchor, -31, -15, 30) : sprite("cargo", n, -31, -15, 30);
  const trail = [a, z]
    .map((pt) => {
      const start = h.map((v, j) => v + (pt[j] - m[j]) * 0.33);
      const end = m.map((v, j) => v + (pt[j] - v) * 0.78);
      return "M" + point(start) + "L" + point(end);
    })
    .join(" ");
  return `<g class="port" data-type="${p.kind}" role="img" aria-label="${name}"><title>${name}</title>
    <path d="${trail}" class="pier-bed"/><path d="${trail}" class="pier-timber"/><path d="${trail}" class="pier-planks"/>
    <g class="harbor-board" transform="translate(${point(h)})">
      <rect x="-32" y="-15" width="64" height="33" rx="9" class="port-edge"/>
      <rect x="-32" y="-16" width="64" height="32" rx="9" class="port-face"/>
      ${icon}<text x="13.6" y="6.6">${ratio}</text>
    </g></g>`;
}

const giftSlots = { port: ["fleet", fleet.anchor], card: ["cards", 11], seal: ["cargo", cargo.medal] };
export function giftMarker(gift, j, tr, labels, names) {
  const [sheet, slot] = giftSlots[gift.kind];
  const taken = gift.owner != null;
  const title =
    "礼物 " +
    (j + 1) +
    " · " +
    labels[gift.kind] +
    (taken ? " · " + names[gift.owner] + "方已领取" : "");
  return `<g class="mission-marker prize ${taken ? "claimed" : ""}" transform="${tr}" role="img" aria-label="${title}">
    <title>${title}</title>
    <circle r="21" class="medal-setting" stroke="${taken ? teamInk[gift.owner] : "#ffe1a0"}"/>
    ${
      taken
        ? `<path d="M-11 -1l7 8 14-16" stroke="${teamInk[gift.owner]}" stroke-linejoin="round" stroke-linecap="round" stroke-width="5.5" fill="none"/>`
        : gift.kind === "card"
          ? sprite(sheet, slot, -13, -13, 26)
          : sprite(sheet, slot, -18, -18, 36)
    }
    <circle cx="13" cy="14" r="10.2" class="post-id"/>
    <text x="13" y="19" class="post-no">${j + 1}</text>
    </g>`;
}
export function weaverMarker(v, j, tr) {
  const title = `织村 ${j + 1} 号 · 掷出 ${v.number} 点产布 · ${v.left ? "余 " + v.left + " 匹" : "已售罄"}`;
  return `<g transform="${tr}" class="mission-marker weaver ${!v.left ? "empty-stock" : ""}" role="img" aria-label="${title}">
    <title>${title}</title>
    <g class="workshop">${sprite("fleet", fleet.weaver, -25, -31, 50)}</g>
    <circle cx="13" cy="8" r="13.4" class="village-die"/>
    <text x="13" y="14" class="village-roll">${v.number}</text>
    <circle cx="-14" cy="9" r="10" class="post-id"/>
    <text x="-14" y="14" class="post-no">${j + 1}</text>
    ${v.partners.map((i, k) => `<circle r="4.4" fill="${teamInk[i]}" stroke="#0a1a27" stroke-width="1.8" cx="${(k - (v.partners.length - 1) / 2) * 10}" cy="23.7"/>`).join("")}
    </g>`;
}
export function fortMarker(i, tr, hp, seat) {
  const title = `${seat}方要塞 · ${hp ? "还需命中 " + hp + " 次" : "已攻克"}`;
  return `<g class="fort-mark ${hp ? "" : "liberated"}" transform="${tr}" role="img" aria-label="${title}" data-hp="${hp}">
    <title>${title}</title>
    <circle r="23" stroke="${teamInk[i]}" stroke-width="3" fill="#0b2132"/>
    <g class="ramparts">${sprite("fleet", fleet.fort, -23, -28, 46)}</g>
    <rect x="-21" y="9" width="42" height="14" rx="4.5" fill="#071521" stroke="${teamInk[i]}" stroke-width="1.8"/>
    ${
      hp
        ? [0, 1, 2]
            .map(
              (k) =>
                `<rect x="${-17.5 + k * 12}" y="12.4" width="10.6" height="7" rx="1.5" fill="${k < hp ? teamInk[i] : "#394750"}"/>`,
            )
            .join("")
        : `<path d="M-7 15l5 5 9-9" fill="none" stroke="${teamInk[i]}" stroke-linecap="round" stroke-width="4"/>`
    }
    </g>`;
}
function chevron(a, z) {
  const x = (a[0] + z[0]) / 2,
    y = (a[1] + z[1]) / 2;
  const angle = (Math.atan2(z[1] - a[1], z[0] - a[0]) * 180) / Math.PI;
  return `<path d="M-5-5 6 0-5 5-2 0Z" transform="translate(${x} ${y}) rotate(${angle})"/>`;
}
export function patrolLine(waypoints) {
  const d = "M" + waypoints.map(point).join("L") + "Z";
  return `<g class="patrol-path"><title>海盗舰队巡航方向</title>
    <path d="${d}" fill="none" stroke="#291f2c" stroke-opacity=".8" stroke-width="5.2"/>
    <path d="${d}" fill="none" stroke="#ffb488" stroke-dasharray="5 6" stroke-width="2.4"/>
    <g fill="#ffba8d" stroke="#291e26" stroke-width="1.35">${waypoints.map((p, j) => chevron(p, waypoints[(j + 1) % waypoints.length])).join("")}</g>
  </g>`;
}

// Slot per outer island, in the published chart order. A null slot is the
// sandy cove from the exploration sheet. Island 1 is the home island.
const shoreScene = {
  SC_FTRI: [0, null, 3],
  SC_CLVI: [1, 4],
  SC_PIRI: [2, 6, 7, 8],
  SC_TTD: [5],
};
// A single landscape spans each neutral island. The fog has a fixed frame
// calculated from its original public footprint, so revealing one tile does
// not move or rescale the pattern on any remaining hidden tiles.
export function panoramas(board, tiles, xy, poly, tall) {
  const groups = new Map();
  board.tiles.forEach((base, i) => {
    const mist = base.kind === "fog";
    if (!mist && !base.neutral && !base.ridge) return;
    const key = mist ? "mist" : base.ridge ? "ridge" : base.island;
    if (!groups.has(key)) groups.set(key, { centers: [], shape: [] });
    const g = groups.get(key),
      pos = xy(base);
    g.centers.push(pos);
    if (mist && tiles[i].kind !== "fog") return;
    g.shape.push(`<polygon points="${poly}" transform="translate(${point(pos)}) scale(1.002)"/>`);
  });
  let mist = "",
    coasts = "";
  for (const [key, group] of groups) {
    if (!group.shape.length) continue;
    const fog = key === "mist";
    const xs = group.centers.map((c) => c[0]),
      ys = group.centers.map((c) => c[1]);
    const w = Math.max(...xs) - Math.min(...xs) + (tall ? 109 : 94);
    const h = Math.max(...ys) - Math.min(...ys) + (tall ? 94 : 109);
    const x = (Math.min(...xs) + Math.max(...xs)) / 2;
    const y = (Math.min(...ys) + Math.max(...ys)) / 2;
    const id = "archipelago-" + key;
    const ridge = key === "ridge";
    const slot = shoreScene[board.scene]?.[ridge ? 0 : key - 2];
    // Each outpost keeps its own illustration across replays, zooms and
    // device rotations. The dunes turn with the entire strip of desert.
    const reversed = !fog && !ridge && (board.scene === "SC_PIRI" && tall ? key > 3 : key % 2 === 1);
    const turn = ridge && tall;
    const width = Math.max(turn ? h : w, (turn ? w : h) * 0.94),
      height = Math.max(turn ? w : h, (turn ? h : w) / 1.7);
    const image = fog
      ? sprite("exploration", 1, -w / 2, -h / 2, w, h)
      : slot == null
        ? sprite("exploration", 2, -width / 2, -height / 2, width, height)
        : `<svg x="${-width / 2}" y="${-height / 2}" width="${width}" height="${height}" viewBox="${(slot % 3) * 150 + 1} ${Math.floor(slot / 3) * 100 + 1} 148 98" preserveAspectRatio="none" overflow="hidden"><use href="#outposts" width="450" height="300"/></svg>`;
    // The first paint remains legible on a slow connection. Keep the
    // silhouette, hex outlines and numbers visible before the raster arrives.
    const base = fog
      ? "#586b84"
      : ridge
        ? "#d89047"
        : { SC_FTRI: "#8c995e", SC_CLVI: "#a37598", SC_PIRI: "#965e48" }[board.scene] || "#c6a16a";
    const panel = `<g class="island-painting" data-landscape="${fog ? "fog" : (slot ?? "beach")}" aria-hidden="true">
      <defs><clipPath id="${id}">${group.shape.join("")}</clipPath></defs>
      <g clip-path="url(#${id})">
       <rect x="${x - w / 2}" y="${y - h / 2}" width="${w}" height="${h}" fill="${base}"/>
       <g transform="translate(${x} ${y}) scale(${reversed ? -1 : 1} 1)${turn ? " rotate(90)" : ""}">${image}</g></g>
      </g>`;
    if (fog) mist += panel;
    else coasts += panel;
  }
  return { mist, coasts };
}
