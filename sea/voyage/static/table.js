import {
  button,
  esc,
  ib,
  icon,
  identity,
  resources,
  levels,
  scenes,
  colors,
  dev,
  devSlot,
  names,
  card,
  materials,
  sum,
  describe,
} from "./common.js";
import { header } from "./lobby.js";
import { boardSvg, mapTools } from "./chart.js";
import { missionLine } from "./missions.js";
import { scales, goalLabel, modelVersion } from "./common.js";

export function current(u) {
  return u.review || u.room;
}
export function prepare(u) {
  const s = current(u).state;
  u.modePick = "";
  u.source = null;
  u.hint = null;
  u.focus = null;
  const a = s?.legal || {};
  if (s?.phase === "open_town" && a.town) u.modePick = "town";
  if (["open_link", "free"].includes(s?.phase)) u.modePick = a.road ? "road" : a.ship ? "ship" : "";
  if (s?.phase === "raid" && a.robber) u.modePick = "robber";
}
function die(d) {
  const spots = [[], [4], [0, 8], [0, 4, 8], [0, 2, 6, 8], [0, 2, 4, 6, 8], [0, 2, 3, 5, 6, 8]];
  return `<svg class="die" viewBox="0 0 26 26" aria-label="${d} 点" role="img"><rect width="26" height="26" rx="6" fill="#ffedc7"/>${spots[d].map((k) => `<circle cx="${6 + (k % 3) * 7}" cy="${6 + Math.floor(k / 3) * 7}" r="2.3" fill="${d === 1 || d === 4 ? "#b84029" : "#392719"}"/>`).join("")}</svg>`;
}
export function rolls(s) {
  return s.dice
    ? `<span class="rolls" title="本回合掷出 ${sum(s.dice)} 点">${s.dice.map(die).join("")}</span>`
    : "";
}

function goalText(v) {
  return v.state.turn ? `第 ${v.state.turn} 回合` : "开局布置";
}
export function phaseText(u) {
  const v = current(u),
    g = v.state,
    a = g.legal,
    me = v.me;
  if (u.review) return "复盘 · " + describe(g.last, v.seats);
  if (g.winner != null) return v.seats[g.winner].name + " 获胜";
  if (u.room.error) return "AI 暂停，房主可在设置中重试";
  const who = v.seats[g.actor].name;
  if (v.seats[me].auto) return "你正在托管，可随时接管";
  if (g.phase === "trade")
    return me === g.active
      ? "选择同意交易的玩家，或撤回报价"
      : g.trade.replies[me] === 0
        ? "请回应 " + v.seats[g.active].name + " 的报价"
        : "等待报价方确认交易";
  if (!Object.keys(a).length) {
    const info = {
      open_town: "选村庄位置",
      open_link: "铺设起始路线",
      roll: "掷骰",
      gold: "选择黄金资源",
      main: "行动",
      discard: "弃牌",
      raid: "移动强盗或海盗",
      free: "免费修建路线",
    };
    return "等待 " + who + " " + (info[g.phase] || "行动");
  }
  if (g.phase === "open_town")
    return g.houses.filter((h) => h === me + 1).length
      ? "选择第二座村庄，获得相邻资源"
      : scenes[g.scene].start + "，点亮起的交叉口建村";
  if (g.phase === "open_link" || g.phase === "free")
    return (
      (g.phase === "free" ? "还可免费建 " + g.free + " 段 · " : "") +
      "选择亮起的边" +
      (u.modePick === "ship" ? "造船" : "修路")
    );
  if (g.phase === "roll") return "轮到你了，掷骰或使用发展卡";
  if (g.phase === "discard") return `请选择 ${a.discard} 张资源弃掉`;
  if (g.phase === "gold") return `金矿产出，任选 ${a.gold} 张资源`;
  if (g.phase === "raid")
    return u.modePick === "pirate"
      ? "点击海面放置海盗"
      : a.pirate
        ? "点击陆地放置强盗"
        : "点击陆地放强盗，通商后可用海盗";
  if (u.modePick)
    return (
      {
        town: "在亮起的交叉口建村",
        road: "选择一段亮起的边修路",
        ship: "选择一段亮起的边造船",
        city: "选择要升级的村庄",
        move: u.source == null ? "选择一艘可移动的端船" : "选择船只的新位置",
      }[u.modePick] || "选择落点"
    );
  if (g.phase === "main")
    return Object.keys(a).length === 1 ? "没有其他行动，可以结束回合" : "可以建造、交易、用卡或结束回合";
  return "等待行动";
}
export function seatPanel(u) {
  const v = current(u),
    g = v.state;
  return v.seats
    .map((s, i) => {
      const p = g.players[i],
        online = u.room.online[i],
        me = v.me === i;
      const tags = [
        p.cloth ? p.cloth + " 匹布" : "",
        p.arms ? p.arms + " 艘战船" : "",
        p.stage ? "奇观 " + p.stage + "/4" : "",
        p.bonus ? "任务 +" + p.bonus : "",
        g.route === i ? "最长商路" : "",
        g.army === i ? "最大军队" : "",
        p.special ? "岛屿 +" + p.special : "",
      ].filter(Boolean);
      const score = p.actual ?? p.vp;
      const status =
        s.kind === "bot"
          ? levels[s.level] + " AI"
          : u.review
            ? ""
            : !online
              ? "离线"
              : s.auto
                ? "托管中"
                : "在线";
      return `<button type="button" class="seat ${i === g.active ? "active" : ""}" data-do="seat" data-seat="${i}" style="--seat:${colors[i]}">
    <div class="seattop"><span class="playericon">${icon(s.kind === "bot" ? "bot" : "person", 18)}</span><span class="playername"><b>${esc(s.name)}${me ? " · 你" : ""}</b><small>${status}${i === g.actor && g.winner == null ? " · 行动中" : ""}</small></span><span class="vp">${score}<small>/${g.target}</small></span></div>
    <div class="seatstats"><span title="资源牌">${card(10)}${p.resources}</span><span title="发展卡">${card(11)}${p.devs}</span><span title="最长商路">${icon("road", 15)}${p.route}</span><span title="船只">${icon("ship", 16)}${p.ships}</span><span title="已出骑士">${card(5)}${p.knights}</span></div>
    ${tags.length ? `<div class="tags">${tags.map((x) => `<span>${x}</span>`).join("")}</div>` : ""}
    ${g.odds ? `<div class="seat-rate"><i style="width:${Math.max(0, g.odds[i] * 100)}%"></i><span>${(100 * g.odds[i]).toFixed(1)}%</span></div>` : ""}
   </button>`;
    })
    .join("");
}
export function logList(u) {
  const v = current(u);
  return (
    (v.events || [])
      .map(
        (e) => `<div class="event" style="--seat:${colors[e.seat]}">
 <div><b>${esc(v.seats[e.seat].name)}</b><small>${e.turn ? "第 " + e.turn + " 回合" : "布置"}</small></div>
 <span>${esc(describe(e, v.seats, true))}</span>
 ${e.gain && sum(e.gain[v.me]) ? `<div class="gain">你获得 ${materials(e.gain[v.me])}</div>` : ""}
 </div>`,
      )
      .join("") || `<p class="empty">每一步行动都会记录在这里。</p>`
  );
}
export function chatList(u) {
  return (
    u.room.chat
      .map(
        (l) =>
          `<div class="event" style="--seat:${colors[l.i]}"><div><b>${esc(l.name)}</b><small>${new Date(l.time).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}</small></div><span>${esc(l.text)}</span></div>`,
      )
      .join("") || `<p class="empty">和同桌朋友打个招呼吧。</p>`
  );
}
export function chatForm() {
  return `<form class="chat-form"><input aria-label="聊天内容" placeholder="发送消息…" name="message" maxlength="200" autocomplete="off"><button type="submit" class="iconbutton" title="发送" aria-label="发送">${icon("send")}</button></form>`;
}
function recordPanel(u) {
  const chat = !u.review && u.room.mode === "friends";
  const active = chat && u.panel === "chat";
  return `<aside class="feed"><nav class="tabs">${button("feed", "动态", "log", "", `aria-pressed="${!active}"`)}${chat ? button("chat", "聊天", "chat", "", `aria-pressed="${active}"`) : ""}</nav>
 <div class="game-notice" role="status"></div>
 <div class="entries ${active ? "chats" : "logs"}">${active ? chatList(u) : logList(u)}</div>${active ? chatForm() : ""}
 ${!u.review && u.room.mode === "solo" && u.room.show ? button("hint", "行动提示", "tip", "outline suggest", Object.keys(u.room.state.legal).length ? "" : "disabled") : ""}
 </aside>`;
}

export function hand(v) {
  const g = v.state,
    p = g.players[v.me];
  return `<div class="hand-strip"><div class="hand">
 ${p.hand.map((n, i) => `<button type="button" data-do="material" data-index="${i}" class="hand-card ${n === 0 ? "none" : ""}" title="${resources[i]} · ${n} 张">${card(i)}<span>${resources[i]}</span><strong>${n}</strong></button>`).join("")}
 </div>
 <button type="button" class="dev-button" data-do="development" title="我的发展卡">${card(11)}<span>发展卡</span><b>${p.devs}</b>${Object.keys(g.legal).some((k) => dev.includes(k)) ? "<i></i>" : ""}</button>
 <div class="remaining">${["town", "city", "road", "ship"].map((k, j) => `<span title="剩余${names[k]}">${icon(k, 16)}${[5 - p.towns, 4 - p.cities, 15 - p.roads, 15 - p.ships][j]}</span>`).join("")}</div></div>`;
}
function actionBar(u) {
  const r = u.room,
    s = r.state,
    a = s.legal;
  if (s.winner != null)
    return `${button("result", "查看结算", "trophy", "primary")}${button("review", "逐步复盘", "stats", "outline", `data-value="${r.match}"`)}`;
  if (r.seats[r.me].auto) return button("auto", "接管我的座位", "person", "primary");
  if (r.error && r.me === 0) return button("retry", "重试 AI 行动", "refresh", "primary");
  const pick = (k, title) =>
    button(
      "pick",
      title || names[k],
      { robber: "person", pirate: "anchor" }[k] || k,
      "",
      `data-kind="${k}" aria-pressed="${u.modePick === k}" ${a[k] ? "" : "disabled"}`,
    );
  const command = (k, label, ico, primary = true) =>
    button("action", label, ico, primary ? "primary" : "", `data-kind="${k}"`);
  if (s.phase === "trade")
    return button("trade", "查看桌面报价", "trade", Object.keys(a).length ? "primary" : "outline");
  if (!Object.keys(a).length)
    return `<span class="waiting-action">${icon("clock")}等待 ${identity(s.actor, r.seats[s.actor].name)}</span>${button("build", "建造费用", "town", "ghost")}${r.mode === "friends" ? button("chat", "聊天", "chat", "ghost") : ""}`;
  if (s.phase === "open_town")
    return `<span class="opening-tip">${icon("town")}${scenes[r.scene].start}</span>`;
  if (s.phase === "open_link" || s.phase === "free")
    return (
      pick("road") +
      pick("ship") +
      (a.finish_paths
        ? command("finish_paths", s.free === 2 ? "撤回筑路卡" : "放弃剩余次数", "close", false)
        : "")
    );
  if (s.phase === "raid") return pick("robber") + pick("pirate");
  if (a.discard || a.gold)
    return button("choose-cards", a.gold ? "选择黄金资源" : "选择弃牌", "cards", "primary");
  if (a.roll)
    return (
      command("roll", "掷骰", "dice") +
      button("development", "发展卡", "cards", "ghost", dev.some((k) => a[k]) ? "" : "disabled")
    );
  if (u.modePick)
    return (
      button("cancel-pick", "取消" + names[u.modePick], "close", "outline") +
      (u.modePick === "move" && u.source != null
        ? button("pick", "重选船只", "move", "", `data-kind="move"`)
        : "")
    );
  return (
    button(
      "build",
      "建造",
      "town",
      ["town", "ship", "road", "city", "buy"].some((k) => a[k]) ? "outline" : "",
    ) +
    button("pick", "移船", "move", "", `data-kind="move" ${a.move ? "" : "disabled"}`) +
    button("trade", "交易", "trade", "", a.bank || a.offer ? "" : "disabled") +
    command("end", "结束回合", "arrow")
  );
}

function replayBar(u) {
  const r = u.review,
    n = r.state.seq,
    end = r.timeline.length - 1;
  const coords = r.seats
    .map((s, i) => {
      let path = "",
        draw = false;
      r.timeline.forEach((p, j) => {
        if (!p.odds) return;
        path +=
          (draw ? " L" : "M") + ((j / end) * 1000).toFixed(1) + " " + (99 - p.odds[i] * 98).toFixed(2);
        draw = true;
      });
      return `<path fill="none" d="${path}" stroke="${colors[i]}" stroke-width="2" vector-effect="non-scaling-stroke"/>`;
    })
    .join("");
  return `<div class="reviewbar"><div class="plots"><svg viewBox="0 0 1000 100" preserveAspectRatio="none" width="100%" height="100%" aria-label="胜率走势">
 <path d="M0 25H1000M0 50H1000M0 75H1000" stroke="#ffffff22" stroke-dasharray="6 6" fill="none"/>${coords}<path d="M${(n / end) * 1000} 0v100" stroke="#ffe6ac" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>
 <input type="range" aria-label="跳转复盘步数" max="${end}" step="1" value="${n}" id="scrub"></div>
 <div class="review-tools">${ib("prev", "prev", "上一步", n === 0 ? "disabled" : "")}${ib("playback", u.timer ? "pause" : "play", u.timer ? "暂停" : "播放")}${ib("next", "next", "下一步", n === end ? "disabled" : "")}
 <span id="step-label">${n} / ${end} 步</span>
 ${u.room.mode === "solo" ? button("fork", "从这里试走", "compass", "small outline", n === end ? "disabled" : "") : ""}
 ${button("exit-review", "返回对局", "back", "small ghost")}</div></div>`;
}
export function renderTable(u) {
  const r = u.room,
    v = current(u),
    s = v.state;
  const label = scenes[v.board.scene];
  const active = s.winner ?? s.actor;
  const cut = r.mode === "friends" && r.show && !s.odds && s.winner == null;
  const only = u.review ? false : r.seats[r.me]?.auto;
  const status = u.review ? "复盘" : s.winner != null ? "已结算" : r.mode === "solo" ? "单机" : "联机";
  let top = `<span>${label.title}</span><span>${scales[s.size || "medium"]} · ${goalLabel(v.board.scene)}</span><span>${status}</span><div class="game-notice" role="status"></div>`;
  let tools = `${!u.review && r.mode === "friends" ? button("invite", r.code, "link", "small ghost idshare") : ""}${ib("settings", "settings", "房间设置")}`;
  const myTurn = !!Object.keys(s.legal).length;
  const msg = phaseText(u);
  const event = s.last ? describe(v.events?.at(-1) || s.last, v.seats) : "";
  const gained = s.last?.gain?.[v.me];
  return `<div class="table-shell ${u.expanded ? "expanded" : ""} ${u.review ? "reviewing" : ""}">
 ${header(u, top, tools, true)}
 <main class="table">
  <aside class="score">
   <div class="panel-title">${icon("users", 17)}同桌玩家<span>${goalLabel(v.board.scene)}</span></div>
   <div class="seats">${seatPanel(u)}</div>
   <div class="score-end" title="模拟对局上的估算值，实际海图可能存在偏差">${
     s.odds
       ? `${icon("stats", 16)}${r.mode === "solo" ? "个人视角" : "公开视角"} · LightGBM`
       : !r.show && !u.review
         ? "已隐藏实时胜率"
         : s.turn === 0
           ? "开局布置后显示胜率"
           : !modelVersion(u.info, v.board)
             ? "本海图暂无胜率模型"
             : s.turn > 450
               ? "本局已超出模型回合范围"
               : cut
                 ? "等待事件结算"
                 : "当前阶段不估值"
   }</div>
   ${button("build", "建造费用", "book", "ghost small price-guide")}
  </aside>
  <section class="playfield">
   ${missionLine(v)}
   <div class="game-topline">
    <span class="turn-chip" style="--seat:${colors[active]}">${goalText(v)}</span>
    ${rolls(s)}
    <span class="prompt ${myTurn ? "myturn" : ""}" role="status">${esc(msg)}</span>
    ${!u.review && r.mode === "solo" && r.show ? ib("hint", "tip", "行动提示", myTurn ? "" : "disabled") : ""}
    ${!u.review && s.winner == null ? ib("auto", only ? "person" : "bot", only ? "接管座位" : "托管", only ? 'aria-pressed="true"' : "") : ""}
   </div>
   <div class="play-map ocean">
    ${boardSvg(v.board, s, u.modePick, u.source, u.hint)}
    ${mapTools()}
   </div>
   <div class="action-row ${u.review ? "time-actions" : ""}">${u.review ? replayBar(u) : actionBar(u)}</div>
   ${hand(v)}
  </section>
  ${recordPanel(u)}
  <div class="mobile-line">
   <span class="game-notice" role="status"></span>
   <span class="last-action">${esc(event || msg)} ${gained?.some(Boolean) ? materials(gained) : ""}</span>
   ${ib("mobile-log", "log", "查看动态")}${r.mode === "friends" && !u.review ? ib("mobile-chat", "chat", "打开聊天") : ""}
  </div>
 </main>
 </div>`;
}
