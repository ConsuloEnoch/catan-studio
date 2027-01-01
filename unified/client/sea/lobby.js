import { button, esc, ib, icon, identity, levels, scenes, colors } from "./common.js";
import { chapterArt } from "./nautical.js";
import { boardSvg, rose } from "./chart.js";
import { previewKey, mapOptions } from "./missions.js";
import { scales, goalLabel } from "./common.js";

export const badges = { local: "仅本机", lan: "局域网", public: "远程联机" };
export function header(u, content = "", extra = "", game = false) {
  return `<header class="topbar">
  <div class="brandset">${game || u.room ? ib("home", "back", "返回大厅") : ""}<button class="brand" data-do="home" aria-label="航海版大厅"><img src="/sea/assets/mark.svg" alt=""><span>卡坦岛工作台</span>${game || u.room ? "<strong>航海版</strong>" : ""}</button></div>
  <div class="top-center">${!game && !u.room ? '<studio-nav lang="zh"></studio-nav>' : content}</div>
  <nav class="top-tools" aria-label="工具">${extra}
  ${game || !u.room ? "" : `<span class="network ${u.offline ? "bad" : ""}">${icon("network", 16)}${u.offline ? "重连中" : badges[u.info.network]}</span>`}
  ${u.room ? '<span id="desk-tools"></span>' : ""}
  ${ib("theme", "theme", "切换棋盘主题")}${button("rules", "玩法", "book", "small ghost rules-btn")}
  </nav>
 </header>`;
}
export function chartPanel(u) {
  const s = u.room?.scene || u.scene;
  const label = scenes[s];
  const active = u.room || u;
  const board = u.previews[previewKey(active)];
  const size = active.size || "medium";
  return `<section class="chart-panel ocean">
   <div class="chart-top">${chapterArt(s)}<div class="chart-heading"><h1>${label.title}</h1>
    <div class="chart-meta"><span>${icon("users", 17)}${active.capacity || 4} 人</span><span>${icon("flag", 17)}${goalLabel(s)}</span><span>${[7, 9, 11][Object.keys(scales).indexOf(size)]} 个港口</span></div></div>${rose()}</div>
   <div class="preview-chart">${board ? boardSvg(board) : "正在准备海图…"}</div>
   <div class="chart-bottom">
    ${mapOptions(u)}
   </div></section>`;
}
function levelOptions(level, empty = false) {
  return (
    (empty ? `<option value="" ${!level ? "selected" : ""}>等待朋友</option>` : "") +
    Object.keys(levels)
      .map((k) => `<option value="${k}" ${k === level ? "selected" : ""}>${levels[k]} AI</option>`)
      .join("")
  );
}
export function toggle(name, text, on, extra = "") {
  return `<label class="switch"><input type="checkbox" data-setting="${name}" ${on ? "checked" : ""} ${extra}><span>${text}</span><b></b></label>`;
}
function setups(u) {
  return `<div class="form-block"><button type="button" class="adjust-ai" data-do="adjust-ai" aria-expanded="${!!u.adjust}">${icon("bot", 17)} ${u.capacity - 1} 位 AI 对手<span>调整难度 ${icon(u.adjust ? "minus" : "plus", 14)}</span></button><div class="ai-list ${u.adjust ? "active" : ""}"><div class="row-label">对手席位<button type="button" class="linkbtn" data-do="explain-ai">难度说明</button></div>
  <div class="setup-seats">${u.levels
    .slice(0, u.capacity - 1)
    .map(
      (
        level,
        j,
      ) => `<label style="--seat:${colors[j + 1]}"><span class="playericon">${icon("bot", 18)}</span>
    <span>${["青屿", "晚霞", "白帆"][j]}</span>
    <select class="level-select" data-bot="${j + 1}" aria-label="第 ${j + 2} 席 AI 难度">${levelOptions(level)}</select></label>`,
    )
    .join("")}
  </div></div></div>`;
}
function recents(u) {
  if (!u.recents.length) return "";
  return `<section class="recents"><h2>${icon("clock", 18)}最近的房间</h2><div class="recent-list">${u.recents
    .slice(0, 4)
    .map(
      (r) =>
        `<div class="recent"><button data-do="resume" data-code="${r.code}"><span class="rec-icon">${chapterArt(r.scene)}<i class="rec-type">${icon(r.mode === "solo" ? "person" : "users", 14)}</i></span><span><b>${scenes[r.scene]?.title} · ${esc(r.name)}</b><small>${r.code} · ${esc(r.status)}</small></span>${icon("next", 15)}</button>${ib("forget", "close", "移除本机记录", `data-code="${r.code}"`)}</div>`,
    )
    .join("")}</div>
  ${u.recents.length > 4 ? button("all-saves", "全部记录", "clock", "ghost small") : ""}</section>`;
}
export function homePage(u) {
  const solo = u.mode === "solo",
    join = u.mode === "join",
    local = u.info.network === "local";
  const form = `<form id="start-form" class="setup">
  <h2>${join ? "加入房间" : solo ? "新建对局" : "邀请朋友"}</h2>
  <div class="tabs modes">${(u.info.can_create
    ? [
        ["solo", "单机", "person"],
        ["friends", "联机", "users"],
        ["join", "加入", "link"],
      ]
    : [["join", "加入好友的房间", "link"]]
  )
    .map(
      ([id, title, sym]) =>
        `<button type="button" aria-pressed="${u.mode === id}" data-do="mode" data-value="${id}">${icon(sym, 16)}${title}</button>`,
    )
    .join("")}</div>
  <label class="field">你的昵称<input id="nickname" maxlength="14" autocomplete="nickname" required placeholder="输入昵称" value="${esc(u.name)}"></label>
  ${join ? "" : '<div id="table-settings"></div>'}
  ${
    join
      ? `<label class="field">房间号<input id="join-code" maxlength="8" required minlength="8" autocomplete="off" autocapitalize="characters" placeholder="8 位房间号" value="${esc(u.code)}"></label><p class="note">请使用房主提供的邀请链接，或在同一房主的服务中输入房间号。地图以房间设置为准。</p>`
      : solo
        ? setups(u)
        : `<div class="explain"><h3>${icon("network")}${local ? "开启好友联机" : u.capacity + " 人好友桌"}</h3><p>${local ? "在顶部选择局域网或远程联机，开启后即可邀请朋友。" : "房主和至少一位朋友即可开局。开局前可以单独选择 AI，空位会自动补齐。"}</p></div>`
  }
  ${!join && u.capacity === 3 ? '<p class="note">三人局按公开胜利点占比估算，AI 使用航海策略。</p>' : ""}
  ${!join ? `<div class="setup-options">${toggle("show", solo ? "提示与实时胜率" : "全桌显示公开胜率", u.show)}${toggle("fast", "加快 AI 行动", u.fast)}</div>` : ""}
  <button type="submit" id="start-btn" class="btn main primary" ${!solo && !join && local ? "disabled" : ""}>${icon(solo ? "ship" : join ? "link" : "users", 21)}<span>${solo ? "开始单机对局" : join ? "加入房间" : "创建联机房间"}</span>${icon("arrow", 20)}</button>
  <button type="button" data-do="recover" class="linkbtn restore-link">凭个人续局码恢复座位</button>
 </form>`;
  return `${header(u)}<main class="lobby"><div class="home-grid ${join ? "joining" : ""}">${chartPanel(u)}${form}</div>${recents(u)}</main>`;
}

export function inviteLink(u) {
  const base = u.info.urls[u.address] || u.info.urls[0] || location.origin;
  return base + "/sea/join/" + u.room.code;
}
export function sharing(u) {
  const addresses = u.info.urls;
  return `<div class="share-box">
  <div class="row-label">房间号 <button data-do="copy-code" type="button" class="linkbtn">${icon("copy", 15)}复制号码</button></div>
  <strong class="roomcode">${u.room.code}</strong>
  ${addresses.length > 1 ? `<label class="field">房主网络地址<select id="address">${addresses.map((address, k) => `<option value="${k}" ${u.address === k ? "selected" : ""}>${esc(address)}</option>`).join("")}</select></label>` : ""}
  <div class="urlbox"><input readonly id="inviteurl" aria-label="好友邀请链接" value="${esc(inviteLink(u))}">${button("copy", "复制邀请", "link", "small outline")}${ib("qr", "qr", "扫描二维码加入")}</div>
  <p class="note">${u.info.network === "lan" ? "朋友连接同一网络后，扫码或打开邀请链接加入。" : "只分享上方邀请链接。房主请保持启动窗口和网络连接。"}</p>
 </div>`;
}
export function waiting(u) {
  const r = u.room,
    owner = r.me === 0,
    solo = r.mode === "solo",
    people = r.seats.filter((s) => s?.kind === "human").length;
  const rows = r.seats
    .map((s, i) => {
      const editable = owner && i > 0 && s?.kind !== "human";
      return `<div class="waiting-row" style="--seat:${colors[i]}">
     <span class="playericon">${icon(s?.kind === "bot" ? "bot" : s ? "person" : "plus")}</span>
     <span class="seat-label"><b>${s ? esc(s.name) : "空位"} ${r.me === i ? "· 你" : ""}</b>
     <small>${s?.kind === "human" ? (i === 0 ? "房主 · " : "") + (r.online[i] ? "在线" : "离线") : s ? levels[s.level] + " AI" : solo ? "自动补齐" : "开局自动补齐"}</small></span>
     ${
       editable
         ? `<select data-bot="${i}" class="level-select" aria-label="第 ${i + 1} 席">${levelOptions(s?.level, !solo)}</select>`
         : owner && i > 0 && s?.kind === "human"
           ? ib("vacate", "close", "移出房间", `data-seat="${i}"`)
           : ""
     }
    </div>`;
    })
    .join("");
  return `${header(u, `<strong>等待开局</strong>`, button("recovery", "续局码", "link", "small ghost"))}
 <main class="lobby"><div class="home-grid">
 ${chartPanel(u)}
 <section class="setup waiting"><h2>${solo ? "再来一局" : "好友房间"} <small>${people} 位真人 · ${r.think_seconds ? r.think_seconds + " 秒 / 步" : "不限时"}</small></h2>
 ${solo ? "" : sharing(u)}
 <div class="waiting-seats">${rows}</div>
 ${
   owner
     ? `<div class="setup-options">${toggle("show", solo ? "提示与实时胜率" : "全桌显示公开胜率", r.show)}${toggle("fast", "加快 AI 行动", r.fast)}</div>
 ${button("start", solo || people > 1 ? "开始对局" : "等待至少一位朋友", "ship", "primary main", !solo && people < 2 ? "disabled" : "")}`
     : `<p class="note">已入座。房主开始后会自动进入棋盘。</p>`
 }
 <div class="settings-foot">${!solo ? button("chat", "聊天", "chat", "small ghost") : ""}${r.history?.length ? button("history", "上局复盘", "stats", "small ghost") : ""}${button(owner ? "close-room" : "leave", owner ? "解散房间" : "离开房间", "", "small ghost danger-text")}</div>
 </section></div></main>`;
}
export function historyList(r) {
  return `<div class="past">${r.history.map((h) => `<button data-do="review" data-value="${h.match}"><span>${icon("trophy")}${esc(h.names[h.winner])} 获胜</span><small>${scenes[h.scene].title} · ${scales[h.size || "medium"]}${h.chart_key != null ? " #" + h.chart_key : ""} · ${h.turns} 回合 · ${new Date(h.started * 1000).toLocaleString("zh-CN")}</small>${icon("next")}</button>`).join("")}</div>`;
}
export function summary(r) {
  return r.seats.map((s, i) => identity(i, s?.name || "空位")).join("");
}
