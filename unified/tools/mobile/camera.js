// A moving board may receive multiple server revisions within one gesture.
// Keep receiving them. Coalesce presentation only, never the underlying moves.
let activeMotion = null;
const pauseMs = 150;
export function deferVisual(key, paintLatest) {
  const motion = activeMotion;
  if (!motion) return false;
  motion.jobs.set(key, paintLatest);
  if (!motion.timer)
    motion.timer = setTimeout(motion.check, Math.max(0, motion.stamp + pauseMs - performance.now()));
  return true;
}
export function cancelVisual(key) {
  activeMotion?.jobs.delete(key);
}
function motionQueue() {
  const self = { jobs: new Map(), stamp: 0, timer: 0 };
  self.touch = () => {
    if (activeMotion && activeMotion !== self) activeMotion.flush();
    activeMotion = self;
    self.stamp = performance.now();
  };
  self.check = () => {
    const wait = pauseMs - (performance.now() - self.stamp);
    if (wait > 0) {
      self.timer = setTimeout(self.check, wait);
      return;
    }
    self.flush();
  };
  self.flush = () => {
    clearTimeout(self.timer);
    self.timer = 0;
    if (activeMotion === self) activeMotion = null;
    if (!self.jobs.size) return;
    const pending = Array.from(self.jobs.values());
    self.jobs.clear();
    for (const job of pending) job();
  };
  return self;
}

// One recognizer is shared by both boards. All pointer coordinates, pan bounds
// and translations are in unscaled CSS pixels relative to the viewport centre.
export function mountCamera(view, plane, options = {}) {
  const { max = 4, skip = ".map-tools, .board-zoom", wheel = true } = options;
  const motion = motionQueue();
  const points = new Map();
  let width = 0,
    height = 0,
    cx = 0,
    cy = 0,
    s = 1,
    x = 0,
    y = 0;
  let world = options.world,
    unit = 0,
    tall = false;
  let start = null,
    drag = false,
    blockTap = false,
    blockedAt = 0,
    frame = 0,
    idle = 0,
    destroyed = false;
  let lastCSS = "";
  const listeners = [];
  function listen(node, name, handler, opts) {
    node.addEventListener(name, handler, opts);
    listeners.push(() => node.removeEventListener(name, handler, opts));
  }
  const clamp = (v, r) => Math.max(-r, Math.min(r, v));
  const clampScale = (v) => Math.min(max, Math.max(1, v));
  function limit() {
    // On a very wide phone the board only occupies part of the viewport.
    // Limit by the fitted board too, so the whole island cannot leave view.
    const xMax = ((s - 1) * width) / 2,
      yMax = ((s - 1) * height) / 2;
    x = clamp(x, unit ? Math.min(xMax, s * world.width * unit * 0.48) : xMax);
    y = clamp(y, unit ? Math.min(yMax, s * world.height * unit * 0.48) : yMax);
  }
  function write() {
    frame = 0;
    if (destroyed) return;
    // CSS performs one composited transform for the whole board. No layout
    // reads are interleaved with writes and no React game state is changed.
    const css = s === 1 ? "none" : `translate(${x}px, ${y}px) scale(${s})`;
    if (css !== lastCSS) {
      plane.style.transform = css;
      lastCSS = css;
    }
  }
  function paint() {
    if (!frame) frame = requestAnimationFrame(write);
  }
  function animate() {
    clearTimeout(idle);
    if (!plane.classList.contains("is-moving")) plane.classList.add("is-moving");
  }
  function settle() {
    clearTimeout(idle);
    idle = setTimeout(() => {
      if (!destroyed && !drag) plane.classList.remove("is-moving");
    }, 140);
  }
  function measure() {
    const r = view.getBoundingClientRect();
    if (!r.width || !r.height) return;
    if (world?.width > 0 && world?.height > 0) {
      const zoomUnit = Math.min(r.width / world.width, r.height / world.height);
      if (unit) {
        // Keep the same spot in the centre through browser bar changes,
        // full-screen changes and the maritime portrait quarter-turn.
        const ratio = zoomUnit / unit;
        if (tall !== !!world.tall) [x, y] = world.tall ? [-y, x] : [y, -x];
        x *= ratio;
        y *= ratio;
      }
      unit = zoomUnit;
      tall = !!world.tall;
    } else if (width && height) {
      x *= r.width / width;
      y *= r.height / height;
    }
    width = r.width;
    height = r.height;
    cx = r.left + width / 2;
    cy = r.top + height / 2;
    limit();
  }
  // Rebase on every pointer-count transition. The content point under the
  // fingers remains fixed even when their midpoint and separation both move.
  function rebase() {
    if (!points.size) {
      start = null;
      return;
    }
    const it = points.values();
    const a = it.next().value,
      b = it.next().value;
    if (!b) {
      start = { a, x, y, px: a.x, py: a.y };
      return;
    }
    start = {
      a,
      b,
      s,
      dist: Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)),
      fx: ((a.x + b.x) / 2 - cx - x) / s,
      fy: ((a.y + b.y) / 2 - cy - y) / s,
    };
  }
  function capture(id) {
    try {
      view.setPointerCapture(id);
    } catch {
      /* Document listeners keep the drag alive. */
    }
  }
  function take() {
    if (drag) return;
    drag = true;
    blockTap = true;
    motion.touch();
    animate();
    for (const id of points.keys()) capture(id);
  }
  function down(e) {
    if (destroyed || e.button !== 0 || e.target.closest?.(skip)) return;
    if (points.has(e.pointerId)) return;
    if (!points.size) {
      // Read once per gesture. A fresh press must never inherit a time-based
      // click lock from an earlier pan.
      measure();
      blockTap = false;
    }
    points.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (drag) capture(e.pointerId);
    if (points.size > 1) take();
    rebase();
  }
  function move(e) {
    const finger = points.get(e.pointerId);
    if (!finger || !start) return;
    finger.x = e.clientX;
    finger.y = e.clientY;
    const { a, b } = start;
    if (b) {
      s = clampScale((start.s * Math.hypot(b.x - a.x, b.y - a.y)) / start.dist);
      x = (a.x + b.x) / 2 - cx - start.fx * s;
      y = (a.y + b.y) / 2 - cy - start.fy * s;
    } else {
      const dx = finger.x - start.px,
        dy = finger.y - start.py;
      if (!drag) {
        const slop = e.pointerType === "mouse" ? 3 : 6;
        if (dx * dx + dy * dy <= slop * slop) return;
        take();
      }
      x = start.x + dx;
      y = start.y + dy;
    }
    limit();
    motion.touch();
    if (!b) {
      // Reverse immediately after meeting an edge; don't accumulate overscroll.
      start.px = finger.x;
      start.py = finger.y;
      start.x = x;
      start.y = y;
    }
    paint();
  }
  function finish() {
    const wasDrag = drag;
    start = null;
    drag = false;
    if (wasDrag) {
      blockedAt = performance.now();
      settle();
    }
    motion.flush();
  }
  function up(e) {
    if (!points.has(e.pointerId)) return;
    if (e.type === "pointerup" && drag) {
      const p = points.get(e.pointerId);
      if (e.clientX !== p.x || e.clientY !== p.y) move(e);
    }
    if (e.type !== "pointerup") {
      blockTap = true;
      blockedAt = performance.now();
    }
    points.delete(e.pointerId);
    if (points.size) rebase();
    else finish();
  }
  function cancel() {
    if (!points.size) return;
    const ids = Array.from(points.keys());
    points.clear();
    blockTap = true;
    blockedAt = performance.now();
    for (const id of ids) {
      try {
        if (view.hasPointerCapture(id)) view.releasePointerCapture(id);
      } catch {}
    }
    finish();
  }
  function resize() {
    if (destroyed) return;
    measure();
    rebase();
    paint();
  }
  function zoom(factor, px = 0, py = 0, measured = false) {
    if (destroyed) return;
    if (!measured && !points.size) measure();
    const scale = clampScale(s * factor);
    if (s === scale) return;
    x = px + ((x - px) * scale) / s;
    y = py + ((y - py) * scale) / s;
    s = scale;
    limit();
    rebase();
    animate();
    paint();
    settle();
  }
  function reset() {
    s = 1;
    x = y = 0;
    rebase();
    paint();
    settle();
  }
  function click(e) {
    if (
      blockTap &&
      e.detail > 0 &&
      !e.target.closest?.(skip) &&
      (drag || performance.now() - blockedAt < 720)
    ) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  }
  function scroll(e) {
    if (points.size || e.target.closest?.(skip)) return;
    e.preventDefault();
    measure();
    zoom(e.deltaY > 0 ? 0.87 : 1.15, e.clientX - cx, e.clientY - cy, true);
  }
  // Handle only the local camera controls on touchend. Mobile browsers may
  // omit a compatibility click immediately after panning or cancelling. Leave
  // game actions, keyboard activations and all buttons outside the map alone.
  const tools = options.tools || view.querySelector(".map-tools");
  if (tools) {
    let press = null;
    listen(
      tools,
      "touchstart",
      (e) => {
        const btn = e.target.closest("button");
        const t = e.touches[0];
        press =
          btn && !btn.disabled && e.touches.length === 1 && btn.dataset.do !== "expand"
            ? { btn, x: t.clientX, y: t.clientY, id: t.identifier }
            : null;
      },
      { passive: true },
    );
    listen(
      tools,
      "touchmove",
      (e) => {
        const t = e.touches[0];
        if (press && (e.touches.length !== 1 || Math.hypot(t.clientX - press.x, t.clientY - press.y) > 8))
          press = null;
      },
      { passive: true },
    );
    listen(
      tools,
      "touchcancel",
      () => {
        press = null;
      },
      { passive: true },
    );
    listen(
      tools,
      "touchend",
      (e) => {
        const old = press;
        press = null;
        const t = e.changedTouches[0];
        if (
          !old ||
          !e.cancelable ||
          e.touches.length ||
          !t ||
          old.id !== t.identifier ||
          Math.hypot(t.clientX - old.x, t.clientY - old.y) > 8
        )
          return;
        e.preventDefault();
        old.btn.click();
      },
      { passive: false },
    );
  }
  listen(view, "pointerdown", down, { passive: true, capture: true });
  const tracking = { passive: true, capture: true };
  listen(document, "pointermove", move, tracking);
  listen(document, "pointerup", up, tracking);
  listen(document, "pointercancel", up, tracking);
  listen(
    view,
    "lostpointercapture",
    (e) => {
      if (e.target === view) up(e);
    },
    tracking,
  );
  listen(view, "click", click, true);
  listen(view, "dragstart", (e) => e.preventDefault());
  listen(view, "contextmenu", (e) => {
    if (drag) e.preventDefault();
  });
  // Older WebKit also delivers gesture events. Do not disable page zoom
  // outside the actual playing surface.
  listen(view, "gesturestart", (e) => e.preventDefault(), { passive: false });
  listen(view, "gesturechange", (e) => e.preventDefault(), { passive: false });
  if (wheel) listen(view, "wheel", scroll, { passive: false });
  listen(window, "blur", cancel);
  listen(document, "visibilitychange", () => {
    if (document.hidden) cancel();
  });
  let observer;
  if (typeof ResizeObserver !== "undefined") {
    observer = new ResizeObserver(resize);
    observer.observe(view);
  } else listen(window, "resize", resize);
  return {
    zoom,
    reset,
    resize,
    fit(next) {
      world = next;
      resize();
    },
    get active() {
      return points.size !== 0;
    },
    get moving() {
      return drag;
    },
    destroy() {
      destroyed = true;
      motion.jobs.clear();
      motion.flush();
      observer?.disconnect();
      for (const remove of listeners) remove();
      points.clear();
      start = null;
      if (frame) cancelAnimationFrame(frame);
      clearTimeout(idle);
      plane.classList.remove("is-moving");
    },
  };
}
