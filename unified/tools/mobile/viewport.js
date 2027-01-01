import { mountCamera, deferVisual, cancelVisual } from "./camera.js";
import { boardSvg } from "./chart.js";
import { icon } from "./common.js";
import { current, renderTable } from "./table.js";

// Preserve the viewport and SVG across polls and control changes. Camera
// transforms are local UI state, never sent to the host or the replay log.
let live = null;
const groups = ["water", "land", "ports", "raised", "pieces", "buildings", "markers", "actions"];
const panels = [
  ".topbar",
  ".score",
  ".mission-bar",
  ".game-topline",
  ".action-row",
  ".hand-strip",
  ".feed",
  ".mobile-line",
];
export function reset() {
  live?.camera.reset();
}
export function zoom(factor) {
  live?.camera.zoom(factor);
}
export function disposeBoard() {
  if (!live) return;
  cancelVisual(live);
  live.clearTools?.disconnect();
  live.camera.destroy();
  live = null;
}
export function deferDuringDrag(u, render) {
  if (!live || (!u.review && !u.room?.state)) return false;
  const v = current(u);
  if (!live.camera.moving || v.match !== live.match || v.state?.winner != null) return false;
  // Keep network state current. Only defer drawing while both inputs would
  // otherwise compete for the main thread. Never replay stale snapshots.
  return deferVisual(live, render);
}
function init(view, match) {
  const plane = view.querySelector(".camera-plane");
  const instance = { view, match, plane, keys: {}, nodes: {}, light: [] };
  instance.camera = mountCamera(view, plane, { max: 4 });
  if (window.ResizeObserver) {
    instance.clearTools = new ResizeObserver(() => dockTools(instance));
    instance.clearTools.observe(view);
  }
  return instance;
}

// Plan the toolbar from the unzoomed chart when its viewport changes.
// It must never chase a pan, a changing legal menu or a moving pawn.
function dockTools(instance) {
  const { view, geometry } = instance;
  if (!geometry || !view.isConnected) return;
  const { svg, points } = geometry;
  const tools = view.querySelector(".map-tools");
  const w = view.clientWidth,
    h = view.clientHeight;
  if (!tools || !w || !h) return;
  const bounds = svg.viewBox.baseVal;
  const scale = Math.min(svg.clientWidth / bounds.width, svg.clientHeight / bounds.height);
  const px = (x) => w / 2 + (x - bounds.x - bounds.width / 2) * scale;
  const py = (y) => h / 2 + (y - bounds.y - bounds.height / 2) * scale;
  const bw = tools.firstElementChild.offsetWidth,
    bh = tools.firstElementChild.offsetHeight;
  const padding = w < 600 ? 5 : 10;
  let best = Infinity,
    placement = "br";
  for (const [index, code] of ["br", "br-h", "tr", "bl", "tr-h", "bl-h", "tl", "tl-h"].entries()) {
    const row = code.endsWith("-h");
    const width = (row ? 4 * bw + 3 : bw) + 6,
      height = (row ? bh : 4 * bh + 3) + 6;
    const x = code[1] === "r" ? w - width - padding : padding;
    const y = code[0] === "b" ? h - height - padding : padding;
    let cost = index * 0.005;
    for (const [cx, cy, radius] of points) {
      const dx = Math.max(0, x - px(cx), px(cx) - x - width),
        dy = Math.max(0, y - py(cy), py(cy) - y - height);
      const overlap = radius * scale - Math.hypot(dx, dy);
      if (overlap > 0) cost += overlap * overlap;
    }
    if (cost < best) {
      best = cost;
      placement = code;
    }
    if (!cost) break;
  }
  if (tools.dataset.dock !== placement) tools.dataset.dock = placement;
}
function patchBoard(instance, u, v, movePawn) {
  const b = v.board;
  const g = v.state;
  const tall = matchMedia("(max-width:700px) and (orientation:portrait)").matches;
  const theme = document.documentElement.dataset.theme;
  const matrix = [
    b,
    g.seq,
    u.modePick,
    u.source,
    u.hint,
    theme,
    tall,
    g.actor,
    v.me,
    !!u.review,
    Boolean(g.legal?.[u.modePick]),
  ];
  if (instance.last?.every((key, j) => matrix[j] === key)) return;
  instance.last = matrix;
  const next = boardSvg(b, g, u.modePick, u.source, u.hint, true);
  if (next.shell !== instance.shell) {
    instance.plane.innerHTML = next.shell;
    const svg = instance.plane.querySelector(".map-svg");
    for (const key of groups) {
      const node = document.createElementNS("http://www.w3.org/2000/svg", "g");
      node.setAttribute("data-layer", key);
      svg.appendChild(node);
      instance.nodes[key] = node;
    }
    instance.shell = next.shell;
    instance.camera.fit({
      width: svg.viewBox.baseVal.width,
      height: svg.viewBox.baseVal.height,
      tall,
    });
    const harbourTiles = new Set(b.ports.map((p) => p.tile));
    const points = b.tiles.map((t, i) => {
      const xy = tall ? [-t.y * 27, t.x * 27 * Math.sqrt(3)] : [t.x * 27 * Math.sqrt(3), t.y * 27];
      const radius = t.kind === "fog" || t.island ? 67 : harbourTiles.has(i) ? 46 : 24;
      return [...xy, radius];
    });
    instance.geometry = { svg, points };
    dockTools(instance);
    instance.keys = {};
    instance.light = [];
  }
  for (const key of groups) {
    if (instance.keys[key] === next[key]) continue;
    const node = instance.nodes[key];
    node.innerHTML = next[key];
    instance.keys[key] = next[key];
    if (key === "land") instance.light = [];
  }
  const previous = instance.lastPieces;
  const offsetOf = (kind) =>
    instance.nodes.raised
      .querySelector('[data-pawn="' + kind + '"]')
      ?.dataset.offset?.split(",")
      .map(Number) || [0, 0];
  const offsets = { robber: offsetOf("robber"), pirate: offsetOf("pirate") };
  const current = {
    seq: g.seq,
    review: !!u.review,
    tall,
    robber: g.robber,
    pirate: g.pirate,
    offsets,
  };
  if (
    previous &&
    !u.review &&
    !previous.review &&
    previous.tall === tall &&
    g.seq === previous.seq + 1
  ) {
    const xy = (t) =>
      tall ? [-t.y * 27, t.x * 27 * Math.sqrt(3)] : [t.x * 27 * Math.sqrt(3), t.y * 27];
    for (const kind of ["robber", "pirate"]) {
      if (previous[kind] === current[kind] || !b.tiles[previous[kind]] || !b.tiles[current[kind]])
        continue;
      const marker = instance.nodes.raised.querySelector('[data-pawn="' + kind + '"]');
      if (!marker) continue;
      const [a, beforeY] = xy(b.tiles[previous[kind]]);
      const [x, y] = xy(b.tiles[current[kind]]);
      const dx = previous.offsets[kind][0] - offsets[kind][0];
      const dy = previous.offsets[kind][1] - offsets[kind][1];
      movePawn(marker, a - x + dx, beforeY - y + dy, 54, kind === "pirate");
    }
    if (g.last?.kind === "move") {
      const mid = (n) => {
        const edge = b.edges[n],
          p = xy(b.nodes[edge.a]),
          q = xy(b.nodes[edge.b]);
        return [(p[0] + q[0]) * 0.5, (p[1] + q[1]) * 0.5];
      };
      const [ax, ay] = mid(g.last.origin),
        [bx, by] = mid(g.last.at);
      const vessel = instance.nodes.pieces.querySelector(".placed .ship-model");
      if (vessel && !matchMedia("(prefers-reduced-motion: reduce)").matches)
        vessel.animate(
          [
            { transform: "translate(" + (ax - bx) + "px," + (ay - by) + "px)" },
            { transform: "translate(0px,0px)" },
          ],
          { duration: 580, easing: "cubic-bezier(.24,.74,.3,1)" },
        );
    }
  }
  instance.lastPieces = current;
  const land = instance.nodes.land;
  for (const idx of instance.light) {
    if (!next.light.includes(idx))
      land.querySelector('[data-hex="' + idx + '"]')?.classList.remove("produced");
  }
  for (const idx of next.light) {
    if (!instance.light.includes(idx))
      land.querySelector('[data-hex="' + idx + '"]')?.classList.add("produced");
  }
  instance.light = next.light;
}
export function displayBoard(app, u, movePawn) {
  const v = current(u);
  const html = renderTable(u);
  if (!live || live.match !== v.match || !live.view.isConnected) {
    disposeBoard();
    app.innerHTML = html;
    live = init(app.querySelector(".play-map"), v.match);
    live.panels = Object.fromEntries(panels.map((s) => [s, app.querySelector(s).outerHTML]));
  } else {
    cancelVisual(live);
    const template = document.createElement("template");
    template.innerHTML = html;
    const shell = app.querySelector(".table-shell");
    const next = template.content.firstElementChild;
    if (shell.className !== next.className) shell.className = next.className;
    // Leave the drawing subtree attached. In particular, never remove the
    // node that currently owns pointer capture.
    live.panels ??= {};
    for (const selector of panels) {
      const prev = shell.querySelector(selector);
      const updated = next.querySelector(selector);
      // Compare server markup, not portal children managed by React.
      const markup = updated.outerHTML;
      if (live.panels[selector] !== markup) {
        live.panels[selector] = markup;
        if (!prev.isEqualNode(updated)) {
          // Preserve portal identity. Updating a prompt must not retoss dice
          // or restart a hand/seat animation that is already in progress.
          for (const slot of updated.querySelectorAll('[id^="desk-"]')) {
            const anchor = prev.querySelector("#" + slot.id);
            if (anchor) slot.replaceWith(anchor);
          }
          prev.replaceWith(updated);
        }
      }
    }
  }
  if (live.expanded !== Boolean(u.expanded)) {
    const expand = live.view.querySelector('.map-tools [data-do="expand"]');
    live.expanded = Boolean(u.expanded);
    expand.setAttribute("aria-pressed", String(live.expanded));
    expand.title = live.expanded ? "收起大图" : "展开海图";
    expand.setAttribute("aria-label", expand.title);
    expand.innerHTML = icon(live.expanded ? "collapse" : "expand");
  }
  patchBoard(live, u, v, movePawn);
}
export function gestures() {
  document.addEventListener("keydown", (e) => {
    if ((e.key === "Enter" || e.key === " ") && e.target.matches("svg [data-do]")) {
      e.preventDefault();
      e.target.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    }
  });
}
