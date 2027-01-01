import {
  button,
  card,
  ib,
  icon,
  scenes,
  scales,
  resources,
  names,
  identity,
  materials,
  show,
  projectNames,
  giftNames,
} from "./common.js";

import { chapterArt, emblem, cargo, fleet } from "./nautical.js";
export const rulesFor = {
  SC_NSHO: "两处初始村庄都在主岛。每座外岛首次建村额外获得 2 分。金矿产出可以从银行选择资源。",
  SC_4ISL: "两处初始村庄可以分属不同岛屿，落脚的岛都是家园。每座非家园岛首次建村额外获得 2 分。",
  SC_FOG:
    "开局只能在两侧已知岛屿建村。布置结束后，修路、造船或移船触及雾区即向全桌揭晓对应海格。探明资源地从银行领取 1 张对应资源，金矿发现奖励为矿石，海面没有资源。每揭开 3 格得 1 分，每座非家园岛首次建村额外得 1 分。未揭开的位置不产出，不能放置强盗或海盗。",
  SC_TTD:
    "初始村庄在西部。无产出的沙脊可修路，也可沿海绕行。每个人首次在东部绿洲建村额外得 2 分，标有「东」的地块周围都计入。每座外岛首次建村另得 2 分。",
  SC_FTRI:
    "只能在主岛建村。布置结束后，船只抵达外岛礼物点即领取该处礼物，每处全桌限领一次。徽记值 1 分，发展卡按正常购卡时限生效，牌堆空时换成徽记。商港许可可兑换通用港或一个指定资源专港。取得任一礼物后，每回合可护送一次商队，支付木材、羊毛和小麦各一张获得 1 分。",
  SC_CLVI:
    "从主岛将船接到织村，航线随之封闭。每人首次接通有存货的织村可领一匹布。掷出村庄数字后每位贸易伙伴再取一匹，库存不足时由当前回合开始顺时针领取。每回合可用羊毛、小麦各一张向已连接的织村订购一匹。每 2 匹布得 1 分。首次通商后可移动海盗，抢资源或布匹。不颁发最长商路。超过半数织村售罄时提前结算，依次比较总分、布匹、从当前回合起的顺序。",
  SC_PIRI:
    "首个村庄必须沿海并连接船只。舰队按两枚骰子中较小的点数沿虚线前进，先结算袭击。附近有建筑或船的玩家，战船少于该点数时随机交回 1 张资源，多于该点数时若银行有余则得 1 木材。7 点只处理弃牌。用骑士或羊毛、矿石各一张改装船只。拥有战船后每回合可攻堡一次，掷点不超过战力即命中，失败随机交回一张资源。三次命中夺回同色要塞并得 2 分。须夺回要塞且达到 10 分。不颁发最大军队和最长商路。",
  SC_WOND:
    "满足条件后可认领一项尚无人占用的工程，每人限一项，不得转让。每回合可支付所示材料修建一层。先完成四层即胜，或在自己的回合达到 10 分且层数严格高于所有对手。每座外岛首次建村额外得 1 分。",
  SC_NEW:
    "选择规模后重新生成或输入海图编号。同一规模与编号可以复现岛形、资源、数字和港口，发牌、先手与掷骰独立随机。可在任意岛屿开局。每座非家园岛首次建村额外得 1 分。",
};
export const projectActions = [
  "deliver",
  "weave",
  "arm",
  "attack",
  "commission",
  "construct",
  "license",
];
export function activeMap(u) {
  return u.room || u;
}
export function previewKey(r) {
  return (
    [r.scene, r.size || "medium", r.scene === "SC_NEW" ? r.chart_key : ""].join("/") +
    (r.scene === "SC_PIRI" && r.capacity === 3 ? "/3" : "")
  );
}
export function scenarioPicker(u) {
  const r = activeMap(u);
  const options = Object.entries(scenes)
    .map(
      ([
        key,
        x,
      ]) => `<button type="button" class="voyage-option" data-do="scene" data-value="${key}" aria-pressed="${key === r.scene}">
 ${chapterArt(key)}<span class="voyage-copy"><b>${x.title}</b><small>${x.short}</small></span>
 <span class="goal-tag">${key === "SC_WOND" ? "4 层 / 10 分" : key === "SC_PIRI" ? "夺堡 + 10 分" : x.goal + " 分"}</span>${key === r.scene ? icon("check", 17) : icon("next", 15)}</button>`,
    )
    .join("");
  show(
    "选择剧本",
    `<div class="voyage-list">${options}</div><p class="note">每个剧本都可以选择小、中、大三种规模，支持三人、四人和 AI 补位。</p>`,
    "wide scenario-dialog",
  );
}
export function keyPicker(u) {
  const key = activeMap(u).chart_key;
  show(
    "自由海图编号",
    `<form id="key-form">
 <label class="field">输入 1 至 9 位数字<input inputmode="numeric" pattern="[0-9]{1,9}" required maxlength="9" name="key" autocomplete="off" value="${Number(key) || 0}"></label>
 <p class="note">同一规模和编号对应相同海图。发牌、先手和骰子仍会改变。</p><div class="modal-actions">${button("random-key", "随机换图", "refresh", "outline")}<button class="btn primary">应用编号</button></div></form>`,
  );
}
export function mapOptions(u) {
  const r = activeMap(u);
  const index = Object.keys(scenes).indexOf(r.scene);
  const locked = !!u.room ? u.room.me !== 0 : u.mode === "join";
  const size = r.size || "medium";
  const disabled = locked ? "disabled" : "";
  return `<div class="voyage-bar">
 <div class="change-scenario">
 ${!locked ? ib("scene-prev", "prev", "上一个剧本") : ""}
 <button type="button" data-do="${locked ? "details" : "picker"}" class="chart-pick" aria-haspopup="dialog">${icon(scenes[r.scene].symbol, 17)}${locked ? "剧本说明" : "选择剧本"} <b>${index + 1}/${Object.keys(scenes).length}</b></button>
 ${!locked ? ib("scene-next", "next", "下一个剧本") : ""}
 </div>
 <div class="scale-picker" role="group" aria-label="海图规模">${Object.entries(scales)
   .map(
     ([id, name]) =>
       `<button type="button" data-do="scale" data-value="${id}" title="${name}地图" aria-pressed="${id === size}" ${disabled}>${name}</button>`,
   )
   .join("")}</div>
 </div>${r.scene === "SC_NEW" ? `<div class="code-pick"><button type="button" data-do="chart-key" ${disabled}>海图编号 <b>${Number(r.chart_key) || 0}</b></button>${locked ? "" : button("random-key", "换一张", "refresh", "small ghost")}</div>` : ""}
 <p class="scene-desc">${scenes[r.scene].desc}</p>`;
}
export function missionLine(v) {
  const g = v.state,
    q = g.quest || {},
    p = g.players[v.me],
    scene = v.board.scene;
  const stages = g.players.map((player) => player.stage || 0);
  const hints = {
    SC_NSHO: () => "每座外岛首次建村 +2 分",
    SC_4ISL: () => "新岛首次建村 +2 分",
    SC_NEW: () => "编号 " + g.chart_key + " · 新岛 +1 分",
    SC_FOG: () => `已探明 ${Object.keys(q.revealed).length}/${q.total} 格 · 你探索 ${p.explored} 格`,
    SC_TTD: () => (p.oasis ? "已抵达绿洲 · +2 分" : "越过沙脊，在东岸建村 +2 分"),
    SC_FTRI: () => `接触 ${p.contacts} 次 · 许可 ${p.permits} · 护送 ${p.deliveries} 次`,
    SC_CLVI: () =>
      `通商 ${p.contacts} 村 · ${p.cloth} 匹布 · 售罄 ${q.villages.filter((x) => !x.left).length}/${q.villages.length}`,
    SC_PIRI: () => `${p.arms} 艘战船 · ${p.fort ? "要塞剩 " + p.fort + " 层" : "已夺回要塞"}`,
    SC_WOND: () =>
      p.project == null
        ? "选择一项奇观，率先建成四层"
        : projectNames[p.project] + " " + p.stage + "/4 层 · 领先者 " + Math.max(...stages) + " 层",
  };
  const ready = projectActions.filter((k) => g.legal?.[k]);
  const tag = ready.length ? ready.map((k) => names[k]).join(" / ") : "剧本详情";
  return `<button type="button" class="mission-bar ${ready.length ? "available" : ""}" data-do="mission">
 <strong>${chapterArt(scene)}${scenes[scene].title}</strong><small>${hints[scene]()}</small>
 <span>${tag}${icon("next", 15)}</span></button>`;
}
function call(kind, label, n = null, enabled = true) {
  return button(
    "mission-act",
    label,
    "",
    "small " + (enabled ? "primary" : "ghost"),
    `data-kind="${kind}" ${n === null ? "" : 'data-at="' + n + '"'} ${enabled ? "" : "disabled"}`,
  );
}
function costRow(title, cost, control, art) {
  return `<div class="job-row with-figure">${art}<span><b>${title}</b><small>${materials(cost, true)}</small></span>${control}</div>`;
}
function markerTitle(g) {
  const s = g.scene;
  if (s === "SC_PIRI") return "战船与要塞";
  if (s === "SC_CLVI") return "通商与布匹";
  if (s === "SC_WOND") return "工程进度";
  if (s === "SC_FTRI") return "礼物与护送";
  return s === "SC_FOG" ? "探明海格" : "开拓进度";
}
export function progress(s, p) {
  switch (s) {
    case "SC_FOG":
      return `探索 ${p.explored} 格 · ${p.bonus} 分`;
    case "SC_TTD":
      return p.oasis ? "已越过沙脊" : "未到绿洲";
    case "SC_CLVI":
      return `${p.contacts} 村 · ${p.cloth} 匹布`;
    case "SC_PIRI":
      return `战船 ${p.arms} · ${p.fort ? "剩 " + p.fort + " 层" : "已夺回"}`;
    case "SC_WOND":
      return p.project == null ? "尚未认领" : projectNames[p.project] + " · " + p.stage + "/4";
    case "SC_FTRI":
      return `${p.contacts} 件礼物 · 护送 ${p.deliveries} 次`;
    default:
      return "新岛奖励 " + p.special + " 分";
  }
}

export function missionPanel(u, v) {
  const scene = v.board.scene,
    s = scenes[scene],
    g = v.state,
    q = g.quest,
    p = g.players[v.me],
    a = g.legal,
    costs = u.info.special_costs;
  const name = (i) => identity(i, v.seats[i].name);
  const progressRows = g.players
    .map((player, i) => `<div class="job-row">${name(i)}<span>${progress(scene, player)}</span></div>`)
    .join("");
  let part = "";
  if (scene === "SC_WOND") {
    part = `<h3>奇观工地</h3><div class="projects">${u.info.projects
      .map(([title, note, cost], id) => {
        const owner = q.claims[id],
          mine = owner === v.me,
          canClaim = a.commission?.includes(id);
        const stage = owner == null ? 0 : g.players[owner].stage;
        const action = mine
          ? call(
              "construct",
              q.built && g.active === v.me ? "本回合已建" : "修建一层",
              null,
              !!a.construct,
            )
          : owner != null
            ? name(owner)
            : p.project != null
              ? "未被认领"
              : call(
                  "commission",
                  canClaim ? "认领" : g.eligible[id] ? "待行动" : "尚未满足",
                  id,
                  !!canClaim,
                );
        return `<div class="project ${mine ? "mine" : ""}">${emblem("cargo", cargo.project + id)}<div class="job-row"><div><b>${title}</b><small>${note}</small></div>${action}</div>
      <div class="job-cost">${materials(cost, true)}<div class="floors">${Array.from({ length: 4 }, (_, j) => `<i class="${j < stage ? "complete" : ""}"></i>`).join("")}</div></div></div>`;
      })
      .join("")}</div>`;
  }
  if (scene === "SC_PIRI") {
    const power = Math.min(6, 2 + p.arms + (p.near_fort ? 2 : 0));
    part = `<h3>舰队命令</h3>${costRow("改装一艘现有船只", costs.arm, call("arm", "改装", null, !!a.arm), emblem("cargo", cargo.frigate))}
    <div class="job-row with-figure">${emblem("fleet", fleet.fort)}<div><b>${p.fort ? "目标要塞 · 剩 " + p.fort + " 层" : "要塞已夺回"}</b>
    <small>${!p.arms ? "至少需要一艘战船" : p.fort ? `掷出 1 至 ${power} 点命中 · ${p.near_fort ? "已有船抵岸" : "航至同色岛可加 2"}` : "已获得 2 分"}</small></div>
    ${call("attack", q.attacked && v.me === g.active ? "已进攻" : "进攻", null, !!a.attack)}</div>
    <p class="note">要塞下方每格亮色代表还需命中一次。战力为 2 加战船数，船抵要塞岛再加 2，最高 6。虚线标示舰队巡航方向。骑士可以免费改装一艘船。</p>`;
  }
  if (scene === "SC_FTRI") {
    const labels = resources.map((n) => n + "港").concat("通用港");
    part = `<h3>部落商队</h3>${costRow("交付货物 · +1 分", costs.deliver, call("deliver", !p.contacts ? "先取礼物" : q.sent && g.active === v.me ? "已护送" : "护送", null, !!a.deliver), emblem("fleet", fleet.chest))}
    <p class="note">可用商港许可 ${p.permits} 张${p.licenses.length ? " · 已有 " + p.licenses.map((k) => labels[["wood", "clay", "wool", "grain", "ore", "any"].indexOf(k)]).join("、") : ""}</p>
    ${a.license ? `<div class="port-picks">${a.license.map((j) => call("license", labels[j] + (j === 5 ? " 3:1" : " 2:1"), j)).join("")}</div>` : ""}
    <h3>外岛礼物</h3><div class="gift-list">${q.gifts.map((v, j) => `<div>${v.kind === "card" ? '<span class="gift-face">' + card(11) + "</span>" : v.kind === "port" ? emblem("fleet", fleet.anchor) : emblem("cargo", cargo.medal)}<b>${j + 1} · ${giftNames[v.kind]}</b><small>${v.owner == null ? "待领取" : name(v.owner)}</small></div>`).join("")}</div>`;
  }
  if (scene === "SC_CLVI") {
    part = `<h3>织村存货</h3><p class="note">深底数字是村号，浅底数字是产布骰点。彩色圆点表示通商玩家。每次订购支付 ${materials(costs.weave, true)}。每回合最多一次。</p>
    ${q.villages
      .map(
        (
          v,
          j,
        ) => `<div class="job-row with-figure">${emblem("fleet", fleet.silk)}<span><b>${j + 1} 号 · 掷出 ${v.number} 点产布</b>
    <small>剩 ${v.left} 匹 · ${v.partners.length ? v.partners.map(name).join(" ") : "尚未通商"}</small></span>
    ${call("weave", !v.left ? "售罄" : "订购", j, !!a.weave?.includes(j))}</div>`,
      )
      .join("")}`;
  }
  if (scene === "SC_FOG")
    part = `<p class="note">共 ${q.total} 个未知地块，已有 ${Object.keys(q.revealed).length} 个公开。</p>`;
  if (scene === "SC_NEW") part = `<p class="note">海图编号 ${g.chart_key} · ${scales[g.size]}地图</p>`;
  const locked = u.review || g.winner != null;
  show(
    s.title + " · " + scales[g.size || "medium"],
    `<div class="text-list mission-doc">
   <div class="voyage-intro">${chapterArt(scene)}<p>${rulesFor[scene]}</p></div>
   ${!locked && g.phase !== "main" ? "<p class='note'>特殊操作在自己的常规行动阶段开放。</p>" : ""}
   ${part}
   <h3>${markerTitle(g)}</h3>${progressRows}</div>`,
    "wide game-form",
  );
}
