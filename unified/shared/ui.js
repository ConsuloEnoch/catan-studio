// Shared lobby toolbar. A guest listener never has access to local controls.
const sea = location.pathname.startsWith("/sea/");
const q = (s, root = document) => root.querySelector(s);
const txt = (zh, en) => (document.documentElement.lang.startsWith("en") && !sea ? en : zh);
const esc = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (m) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[m],
  );
const icons = {
  classic: "M12 2 3 7v10l9 5 9-5V7L12 2ZM4 16l5-7 4 6 3-4 4 5",
  sail: "M3 16h18l-4 5H7l-4-5ZM12 3v10H5l7-10ZM15 6v7h5l-5-7Z",
  local: "M3 4h18v12H3zM8 20h8M12 16v4",
  lan: "M2 8Q12-1 22 8M5 12q7-6 14 0M9 16q3-2.5 6 0M12 20h.1",
  online: "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM2 12h20M12 2c-6 4-6 16 0 20M12 2c6 4 6 16 0 20",
  folder: "M3 6V4h6l2 3h10v12H3V6Zm0 4h18",
  close: "M6 6l12 12M6 18 18 6",
  done: "m4 12 5 5L20 6",
  open: "M5 12h14m-6-6 6 6-6 6",
  left: "M19 12H5m6-6-6 6 6 6",
  down: "m6 9 6 6 6-6",
  load: "M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5",
  players: "M16 20v-2c0-3-3-5-7-5s-7 2-7 5v2M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM17 4q5 3 0 6M18 14q4 1 4 6",
  copy: "M9 9h11v12H9zM5 16H3V3h11v2",
};
const icon = (name, size = 18) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="${icons[name]}"/></svg>`;
const get = async (path, options = {}) => {
  const res = await fetch("/studio/" + path, { cache: "no-store", ...options });
  const obj = await res.json().catch(() => null);
  if (!res.ok || !obj)
    throw new Error(
      obj?.error || txt("无法连接工作台。请确认 EXE 仍在运行。", "Studio is offline. Check the launcher."),
    );
  return obj;
};
let config = null;
async function status() {
  config = await get("state");
  return config;
}
async function send(path, data = {}) {
  const binary = data instanceof File;
  const r = await get(path, {
    method: "POST",
    headers: {
      "Content-Type": binary ? "application/octet-stream" : "application/json",
      "X-Studio-Control": config?.control || "",
    },
    body: binary ? data : JSON.stringify(data),
  });
  return r;
}
function record(room) {
  const code = room.code;
  if (room.type === "sea") {
    localStorage.setItem("sea1:seat:" + code, room.token);
    localStorage.setItem("sea1:nickname", room.name);
    location.assign("/sea/room/" + code);
  } else {
    localStorage.setItem("catan-studio.seat." + code, room.token);
    localStorage.setItem("catan-studio.nickname", room.name);
    const k = "catan-studio.recentRooms";
    localStorage.setItem(
      k,
      [code, ...(localStorage.getItem(k) || "").split(",").filter((x) => x && x !== code)]
        .slice(0, 6)
        .join(","),
    );
    location.assign("/rooms/" + code);
  }
}
if (location.pathname === "/studio/recover") {
  const secret = location.hash.slice(1);
  history.replaceState(null, "", location.pathname);
  const act = q("#recover");
  act.onclick = async () => {
    act.disabled = true;
    try {
      record(
        await get("redeem", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ticket: secret }),
        }),
      );
    } catch (err) {
      q("#problem").textContent = err.message;
      act.disabled = false;
    }
  };
}
const label = (m) =>
  ({
    local: txt("仅本机", "Local"),
    lan: txt("局域网", "LAN"),
    relay: txt("远程联机", "Online"),
    cloudflare: txt("远程联机", "Online"),
  })[m];
const netsym = (m) => (m === "lan" ? "lan" : m === "local" ? "local" : "online");
class StudioNav extends HTMLElement {
  static get observedAttributes() {
    return ["lang"];
  }
  connectedCallback() {
    this.paint();
  }
  attributeChangedCallback() {
    if (this.isConnected) this.paint();
  }
  paint() {
    const en = this.lang === "en";
    const host = config?.host;
    const localURL = host === false ? "/rooms" : "/";
    const m = config?.mode || "local";
    this.innerHTML = `<nav aria-label="${en ? "Edition" : "游戏版本"}">
    <a href="${localURL}" data-edition="classic" ${sea ? "" : 'aria-current="page"'}>${icon("classic")}${en ? "Classic" : "经典版"}</a>
    <a href="/sea/" data-edition="sea" ${sea ? 'aria-current="page"' : ""}>${icon("sail")}${en ? "Voyages" : "航海版"}</a>
   </nav>${
     host
       ? `<div class="studio-utils">
     <button type="button" data-studio-connect aria-haspopup="dialog" class="${m !== "local" ? "is-sharing" : ""}" title="${en ? "Connection settings" : "联机设置"}">${icon(netsym(m))}<span>${en ? { local: "Local", lan: "LAN" }[m] || "Online" : label(m)}</span>${icon("down", 13)}</button>
     <button type="button" data-studio-library aria-haspopup="dialog" title="${en ? "Manage and import saves" : "管理和导入存档"}">${icon("folder")}${en ? "Saves" : "存档"}</button>
   </div>`
       : ""
   }`;
  }
}
customElements.define("studio-nav", StudioNav);
function paint() {
  document.querySelectorAll("studio-nav").forEach((n) => n.paint());
}
if (location.pathname !== "/studio/recover")
  status()
    .then(paint)
    .catch(() => {});

// A native dialog traps focus and keeps lobby credentials out of game pages.
const pane = document.createElement("dialog");
pane.id = "studio-pane";
pane.setAttribute("aria-labelledby", "studio-title");
document.body.append(pane);
const footer = (buttons) => `<div class="u-footer">${buttons}</div>`;
const button = (key, text, solid = false, svg = "", attrs = "") =>
  `<button type="button" class="u-button${solid ? " u-main" : ""}" data-u="${key}" ${attrs}>${svg ? icon(svg) : ""}${text}</button>`;
let busy = false,
  preview = null,
  saveRows = [],
  selected = "all",
  target = null;
const busyText = () => txt("正在处理…", "Working…");
function draw(title, html, back = "") {
  pane.innerHTML = `<div class="u-head">${back ? button(back, "", false, "left", 'aria-label="返回"') : ""}<h2 id="studio-title">${title}</h2>${button("close", "", false, "close", 'aria-label="关闭"')}</div><div class="u-body">${html}</div><div class="u-feedback" role="status" aria-live="polite"></div>`;
  if (!pane.open) pane.showModal();
  q(".u-body", pane).scrollTop = 0;
  q(".u-head button", pane)?.focus({ preventScroll: true });
}
function note(text, fail = false) {
  const box = q(".u-feedback", pane);
  if (box) {
    box.textContent = text;
    box.classList.toggle("u-fail", fail);
  }
}
async function perform(fn) {
  if (busy) return;
  busy = true;
  pane.setAttribute("aria-busy", "true");
  const slow = setTimeout(() => note(busyText()), 520);
  try {
    await fn();
  } catch (e) {
    if (!pane.open) draw(txt("操作未完成", "Unable to continue"), "");
    note(e.message || txt("操作未完成，请重试。", "Please try again."), true);
  } finally {
    clearTimeout(slow);
    busy = false;
    pane.removeAttribute("aria-busy");
    if (q(".u-feedback", pane)?.textContent === busyText()) note("");
  }
}
async function discard() {
  if (preview) {
    const id = preview.id;
    preview = null;
    await send("discard", { id }).catch(() => {});
  }
}
pane.addEventListener("cancel", (e) => {
  if (busy) e.preventDefault();
});
pane.addEventListener("close", () => {
  void discard();
});
function network(then = null) {
  target = then;
  const picked = then && config.mode === "local" ? "lan" : config.mode;
  const option = (k, name, sub) => `<label class="u-choice">
 <input type="radio" name="connection" value="${k}" ${picked === k ? "checked" : ""}>
 ${icon(netsym(k), 23)}<span><b>${name}</b><small>${sub}</small></span>${icon("done", 20)}</label>`;
  draw(
    txt("联机设置", "Connection settings"),
    `<p class="u-copy">${txt("经典版与航海版共用此设置。联机时只开放好友房间，单机对局与存档管理保留在房主电脑。", "Both editions share these settings. Only friend rooms can be reached by guests.")}</p>
 <div class="u-choices">
 ${option("local", txt("仅本机", "Local only"), txt("单机与 AI 对战，关闭所有外部入口。", "Play against bots without sharing."))}
 ${option("lan", txt("局域网", "Local network"), txt("适合同一 Wi-Fi、网线或虚拟局域网内的朋友。", "For friends on the same Wi-Fi or private network."))}
 ${option("relay", txt("远程联机", "Remote play"), txt("通过 localhost.run 创建临时地址，需要 Windows OpenSSH。", "Temporary localhost.run address using Windows OpenSSH."))}
 ${option("cloudflare", txt("远程备用线路", "Alternate remote service"), txt("通过 Cloudflare 转发，首次可能下载 cloudflared。", "Cloudflare sharing. The first run may download cloudflared."))}
 </div>
 <p class="u-copy u-warning" id="connection-warning"></p>
 ${config.urls.length ? `<div class="u-endpoints"><small>${txt("当前入口", "Current connection")}</small>${config.urls.map((n) => `<div>${esc(n)}</div>`).join("")}</div>` : ""}
 ${footer(button("close", txt("取消", "Cancel")) + button("start", txt("应用设置", "Apply"), true, "done"))}`,
  );
  updateNet();
}
function updateNet() {
  const mode = q('[name="connection"]:checked', pane).value;
  let hint =
    mode === "local"
      ? txt("启动时默认仅限本机。", "Studio starts in local mode.")
      : mode === "lan"
        ? txt("请只在可信网络开启，保持 EXE 运行。", "Keep the launcher running on a trusted network.")
        : txt(
            "将通过第三方服务临时开放联机房间。只把房内的邀请链接发给朋友。",
            "A third party will forward room traffic. Share only the room invitation.",
          );
  if (mode !== config.mode && config.mode !== "local")
    hint += txt(" 切换后原邀请地址会失效。", " The current invitation address will stop working.");
  q("#connection-warning", pane).textContent = hint;
  const apply = q('[data-u="start"]', pane);
  apply.innerHTML =
    icon(mode === "local" ? "done" : "open") +
    (mode === config.mode
      ? txt("完成", "Done")
      : mode === "local"
        ? txt("关闭联机", "Stop sharing")
        : mode === "lan"
          ? txt("开启局域网", "Enable LAN")
          : txt("开启远程联机", "Enable remote play"));
}
async function enable() {
  const mode = q('[name="connection"]:checked', pane).value;
  if (mode === config.mode) {
    pane.close();
    if (target && mode !== "local") location.assign(target);
    return;
  }
  q('[data-u="start"]', pane).textContent = txt("正在切换…", "Connecting…");
  try {
    await send("share", { mode });
    await status();
    paint();
    pane.close();
    try {
      localStorage.setItem("cs-network-refresh", String(Date.now()));
    } catch {}
    if (target && mode !== "local") location.assign(target);
    else location.reload();
  } finally {
    if (pane.open) updateNet();
  }
}
window.addEventListener("storage", (e) => {
  if (e.key === "cs-network-refresh" && q("studio-nav") && !pane.open) location.reload();
});
window.addEventListener("studio-multiplayer", (e) =>
  perform(async () => {
    await status();
    if (!config.host) return;
    if (config.mode !== "local") location.assign(e.detail);
    else network(e.detail);
  }),
);
document.addEventListener("click", (e) => {
  const btn = e.target.closest?.("[data-studio-connect],[data-studio-library]");
  if (!btn) return;
  e.preventDefault();
  perform(async () => {
    await status();
    if (!config.host) return;
    if (btn.hasAttribute("data-studio-library")) {
      selected = "all";
      await library();
    } else network();
  });
});

function tabs() {
  const parts = [
    ["all", txt("全部", "All")],
    ["game", txt("经典单机", "Classic")],
    ["classic", txt("经典联机", "Rooms")],
    ["sea", txt("航海版", "Voyages")],
  ];
  return `<div class="u-tabs">${parts.map(([k, n]) => `<button type="button" data-u="filter" data-key="${k}" aria-pressed="${k === selected}">${n}</button>`).join("")}</div>`;
}
function gameText(r) {
  return `<span class="u-stamp">${icon(r.type === "sea" ? "sail" : r.type === "classic" ? "players" : "classic", 21)}</span>
   <span class="u-label"><b>${esc(r.title)}</b><small>${esc(r.detail)}${r.type === "game" ? " · " + esc(r.id.slice(0, 8)) : ""}</small></span>`;
}
function shelves() {
  const rows = saveRows
    .map((r, index) => {
      if (selected !== "all" && r.type !== selected) return "";
      return `<div class="u-row">${gameText(r)}
    <span class="u-row-actions">${r.guests?.length ? button("reissue", txt("补发座位", "Recover seat"), false, "", `data-pos="${index}"`) : ""}
    ${button("play", txt("打开", "Open"), false, "open", `data-pos="${index}"`)}</span></div>`;
    })
    .join("");
  return (
    rows ||
    `<div class="u-empty">${icon("folder", 42)}
 <b>${txt("这里还没有存档", "No saves yet")}</b>
 <span>${txt("开局后会自动保存，也可以导入之前的对局。", "Your games will appear here. You can also import an older save.")}</span></div>`
  );
}
async function library(message = "") {
  await discard();
  saveRows = (await send("list")).entries;
  draw(
    txt("我的存档", "Saved games"),
    `<div class="u-top">${tabs()}${button("picker", txt("导入旧存档", "Import"), true, "load")}</div>
 <div class="u-list" id="game-list">${shelves()}</div>
 <p class="u-copy">${txt("合并版使用独立存档。联机房间由房主打开，好友可以使用自己的续局凭证。", "This edition keeps its own saves. Friends rejoin a saved room with their own seat credentials.")}</p>`,
  );
  if (message) note(message);
}
async function pickup() {
  await discard();
  draw(
    txt("导入旧存档", "Import earlier games"),
    `<div class="u-upload">${icon("load", 32)}
 <b>${txt("选择旧版的 SQLite 存档", "Choose a SQLite save file")}</b>
 <p>${txt("先退出旧程序，再选择自己的存档文件。你可以预览并勾选要导入的对局。", "Close the old app first, then select a trusted save and review the games to copy.")}</p>
 <input type="file" id="legacy-db" hidden accept=".sqlite,.sqlite3,.db">
 <div class="u-buttons">${button("choose", txt("选择文件", "Browse files"), true, "folder")}${button("find", txt("查找本机存档", "Find local saves"))}</div></div>
 <div id="u-found"></div>
 <div class="u-help"><b>${txt("常见保存位置", "Typical locations")}</b>
 <p>${txt("经典版", "Classic")}　<code>%USERPROFILE%\\.catan-coach\\games.sqlite</code></p>
 <p>${txt("经典公网房", "Classic public rooms")}　<code>%USERPROFILE%\\.catan-coach\\public\\rooms.sqlite</code></p>
 <p>${txt("航海版目录", "Voyages folder")}　<code>saves\\voyage.sqlite3</code>　<code>saves\\remote.sqlite3</code></p></div>
 <p class="u-copy">${txt("文件只在本机读取，不会更改原件或覆盖已有对局。旧版的聊天和分析缓存不会复制。", "Files stay on this computer. Originals, current games and duplicate IDs are left untouched. Transient chat and analysis caches are not copied.")}</p>`,
    "library",
  );
}
async function find() {
  const files = (await send("find")).files;
  q("#u-found", pane).innerHTML =
    files
      .map(
        (f) =>
          `<button type="button" data-u="known" data-file="${esc(f.id)}">${icon("folder")}<span>${esc(f.name)}</span>${icon("open")}</button>`,
      )
      .join("") ||
    `<p class="u-copy">${txt("未找到默认目录中的旧存档。请用「选择文件」指定位置。", "No default saves found. Browse to the file instead.")}</p>`;
}
async function inspect(data) {
  await discard();
  note(txt("正在检查存档…", "Reading saves…"));
  preview = await send("preview", data);
  const list = preview.entries
    .map((r, j) => {
      const blocked = r.duplicate || !r.compatible;
      return `<label class="u-row ${blocked ? "u-skip" : ""}"><input type="checkbox" name="choose" value="${j}" ${blocked ? "disabled" : "checked"}>${gameText(r)}
      ${blocked ? `<span>${r.duplicate ? txt("已存在", "Already saved") : txt("模型不兼容", "Model unavailable")}</span>` : ""}</label>`;
    })
    .join("");
  draw(
    txt("选择要导入的对局", "Choose games to import"),
    `<div class="u-top"><b>${preview.kind === "classic" ? txt("经典版", "Classic") : txt("航海版", "Voyages")} · ${preview.entries.length} ${txt("条", "saves")}</b>${button("all", txt("全选 / 取消全选", "Select / deselect all"))}</div>
 <div class="u-list">${list}</div>
 <p class="u-copy">${txt("已有记录会自动跳过。导入的房间可从「我的存档」打开，朋友换了地址后可以补发座位。", "Existing records are skipped. Open imported rooms in Saves and issue a new seat link if needed.")}</p>
 ${footer(button("picker", txt("重新选择文件", "Choose another file")) + button("commit", txt("确认导入", "Import"), true, "load"))}`,
    "picker",
  );
  updateCount();
}
function checked() {
  return [...pane.querySelectorAll('[name="choose"]:checked:not(:disabled)')];
}
function updateCount() {
  const n = checked().length;
  const submit = q('[data-u="commit"]', pane);
  submit.innerHTML = icon("load") + txt("导入 " + n + " 条", "Import " + n);
  submit.disabled = !n;
}
async function commit() {
  if (!preview || !checked().length) return;
  const selectedKeys = checked().map((x) => preview.entries[Number(x.value)].key);
  const result = await send("import", { id: preview.id, selected: selectedKeys });
  preview = null;
  selected = "all";
  if (!sea) sessionStorage.setItem("studio-games-updated", "yes");
  await library(
    txt(
      "已导入 " + result.added.length + " 条，原文件保持不变。",
      "Imported " + result.added.length + " games. Originals were left untouched.",
    ),
  );
}
pane.addEventListener("close", () => {
  if (!sea && sessionStorage.getItem("studio-games-updated") === "yes") {
    sessionStorage.removeItem("studio-games-updated");
    location.reload();
  }
});
async function play(r) {
  if (r.type === "game") {
    location.assign("/games/" + encodeURIComponent(r.id));
    return;
  }
  const key = r.type === "sea" ? "sea1:seat:" : "catan-studio.seat.";
  const existing = localStorage.getItem(key + r.id) || "";
  record(await send("return", { type: r.type, code: r.id, existing }));
}
function guests(index) {
  const row = saveRows[index];
  const body =
    config.mode === "local"
      ? `<p class="u-copy">${txt("请先开启局域网或远程联机，再从存档中为朋友补发座位。", "Start sharing before sending a replacement link.")}</p>${footer(button("network", txt("联机设置", "Network"), true, "lan"))}`
      : `<p class="u-copy">${txt("只发给原来坐在该位置的朋友。对方确认后，之前的席位凭证会失效。", "Send the link only to the original player. Claiming it replaces their previous credential.")}</p>
 <div class="u-list">${row.guests.map((g) => `<div class="u-row"><span class="u-label"><b>${esc(g.name)}</b></span>${button("ticket", txt("生成一次性链接", "Create link"), false, "players", `data-pos="${index}" data-seat="${esc(g.id)}"`)}</div>`).join("")}</div>
 <div id="new-link"></div>`;
  draw(txt("补发好友座位", "Recover a guest seat") + " · " + esc(row.id), body, "library");
}
async function issue(r, id) {
  const { links } = await send("invite", { type: r.type, code: r.id, seat: id });
  q("#new-link", pane).innerHTML =
    `<p class="u-copy">${txt("限原玩家单次使用，10 分钟内有效。", "Only for the original player. Valid once for 10 minutes.")}</p>${links.map((url) => `<div class="u-link"><input readonly aria-label="单次链接" value="${esc(url)}">${button("copy", txt("复制", "Copy"), true, "copy")}</div>`).join("")}`;
}
pane.addEventListener("change", (e) => {
  const el = e.target;
  if (el.name === "connection") updateNet();
  if (el.name === "choose") updateCount();
  if (el.id === "legacy-db" && el.files[0]) {
    const file = el.files[0];
    el.value = "";
    perform(() => inspect(file));
  }
});
pane.addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-u]");
  if (!btn || busy) return;
  const { u: key, pos, seat, file } = btn.dataset;
  if (key === "choose") {
    q("#legacy-db", pane).click();
    return;
  }
  perform(async () => {
    note("");
    switch (key) {
      case "close":
        pane.close();
        break;
      case "start":
        await enable();
        break;
      case "network":
        network();
        break;
      case "library":
        await library();
        break;
      case "filter": {
        selected = btn.dataset.key;
        pane
          .querySelectorAll(".u-tabs button")
          .forEach((b) => b.setAttribute("aria-pressed", String(b === btn)));
        q("#game-list", pane).innerHTML = shelves();
        break;
      }
      case "picker":
        await pickup();
        break;
      case "find":
        await find();
        break;
      case "known":
        await inspect({ known: file });
        break;
      case "all": {
        const all = [...pane.querySelectorAll('[name="choose"]:not(:disabled)')];
        const value = checked().length !== all.length;
        all.forEach((input) => (input.checked = value));
        updateCount();
        break;
      }
      case "commit":
        await commit();
        break;
      case "play":
        await play(saveRows[pos]);
        break;
      case "reissue":
        guests(pos);
        break;
      case "ticket":
        await issue(saveRows[pos], seat);
        break;
      case "copy": {
        const input = btn.previousElementSibling;
        try {
          await navigator.clipboard.writeText(input.value);
          btn.textContent = txt("已复制", "Copied");
        } catch {
          input.select();
          note(txt("请手动复制已选中的链接", "Copy the selected link."));
        }
        break;
      }
    }
  });
});
