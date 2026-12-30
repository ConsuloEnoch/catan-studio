import { mountCamera, deferVisual, cancelVisual } from "./camera.js";
import { boardSvg } from "./chart.js";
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
  return instance;
}

function patchBoard(instance, u, v) {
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
    instance.camera.fit({ width: svg.viewBox.baseVal.width, height: svg.viewBox.baseVal.height, tall });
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
export function displayBoard(app, u) {
  const v = current(u);
  const html = renderTable(u);
  if (!live || live.match !== v.match || !live.view.isConnected) {
    disposeBoard();
    app.innerHTML = html;
    live = init(app.querySelector(".play-map"), v.match);
  } else {
    cancelVisual(live);
    const template = document.createElement("template");
    template.innerHTML = html;
    const shell = app.querySelector(".table-shell");
    const next = template.content.firstElementChild;
    if (shell.className !== next.className) shell.className = next.className;
    // Leave the drawing subtree attached. In particular, never remove the
    // node that currently owns pointer capture.
    for (const selector of panels) {
      const prev = shell.querySelector(selector);
      const updated = next.querySelector(selector);
      if (!prev.isEqualNode(updated)) prev.replaceWith(updated);
    }
  }
  patchBoard(live, u, v);
}
export function gestures() {
  document.addEventListener("keydown", (e) => {
    if ((e.key === "Enter" || e.key === " ") && e.target.matches("svg [data-do]")) {
      e.preventDefault();
      e.target.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    }
  });
}
