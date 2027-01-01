import {
  $,
  esc,
  button,
  ib,
  card,
  icon,
  identity,
  materials,
  resources,
  devSlot,
  dev,
  names,
  themeNames,
  show,
  sum,
  zero,
} from "./common.js";
import { chapterArt, emblem, atlasRoot, fleet } from "./nautical.js";
import { current, logList } from "./table.js";
import { sharing, toggle, historyList } from "./lobby.js";

const menu = { road: "道路", ship: "船只", town: "村庄", city: "城市", buy: "发展卡" };
const devRules = [
  "移动强盗或海盗，尝试抢夺。使用三张及以上可争夺最大军队。",
  "免费修建两段道路、两艘船，或各一。",
  "从银行选取两张资源，可选择相同种类。",
  "选一种资源，收取其他玩家手中该类全部资源。",
  "自动记入个人胜利点。其他人只在终局看到总分。",
];
const levelsInfo = `<div class="text-list"><h3>见习水手</h3><p>根据产量和距离选择扩张方向，选点更随机。</p><h3>航海士</h3><p>优先开发新岛、升级城市，考虑港口与对手抢占的航道。</p><h3>船长</h3><p>使用航海士策略筛选走法，用航海版 LightGBM 比较相近的建造和移船选择。没有可用估值时沿用航海士策略。不会预读骰子或抽牌。</p></div>`;
import { progress, rulesFor } from "./missions.js";
import { scenes, modelVersion, goalLabel } from "./common.js";
function chartLegend() {
  const row = (art, copy) => `<div class="legend-line">${art}<span>${copy}</span></div>`;
  const materials = resources.map((r, i) => `<span>${emblem("cargo", i)}${r}</span>`).join("");
  return `<details class="guide-index chart-legend">
    <summary>海图图例</summary>
    <div class="legend-cargo">${materials}</div>
    <p>货物标志表示 2 换 1 专港。两条栈桥分别连接可使用这座港口的交叉口。</p>
    ${row(emblem("fleet", fleet.anchor), "船锚是通用港，任意一种资源均可 3 换 1。")}
    ${row(emblem("fleet", fleet.pirate), "黑帆是海盗。封锁圈标出所在的海格。")}
    ${row(emblem("fleet", fleet.gold), "金矿产出时，可以从银行自选资源。")}
    ${row(emblem("fleet", fleet.palm), "棕榈和「东」标出沙脊以东的绿洲。")}
    ${row(emblem("fleet", fleet.fort), "要塞底部每一格亮色代表还需命中一次。")}
    ${row(emblem("fleet", fleet.weaver), "织村深底数字是村号，浅底数字是产布骰点。彩色圆点表示通商玩家。")}
    ${row(emblem("fleet", fleet.chest), "礼物点显示徽记、发展卡或商港许可。领取后显示对应玩家颜色的勾。")}
  </details>`;
}
export function rules(u) {
  const id = u.review?.board?.scene || u.room?.scene || u.scene;
  const costs = Object.entries(menu)
    .map(([k, v]) => `<div class="price"><b>${v}</b>${materials(u.info.costs[k], true)}</div>`)
    .join("");
  show(
    "航海手册",
    `<div class="text-list guide">${chapterArt(id)}
 <h3>${scenes[id].title} · ${goalLabel(id)}</h3><p>${rulesFor[id]}</p>
 ${chartLegend()}
 <details class="guide-index"><summary>全部剧本与规模</summary><p>小、中、大海图分别有 7、9、11 个港口。海图规模改变地形和航程，不改变同一剧本的目标。</p>${Object.entries(
   scenes,
 )
   .map(([key, v]) => `<h3>${v.title} · ${v.goal} 分</h3><p>${rulesFor[key]}</p>`)
   .join("")}</details>
 <h3>从哪里开始</h3><p>随机决定首位。顺时针各放一座村庄和一段相邻道路或船，再逆序各放一次。第二座村庄获得相邻产出地各一张资源。村庄之间至少相隔两条边。海图可拖动、滚轮放大或双指缩放。</p>
 <h3>建造费用</h3><div class="prices">${costs}</div>
 <h3>回合与资源</h3><p>掷出地块数字时，相邻村庄收 1 张、城市收 2 张。数字下方的小点越多，掷出的机会越高。银行每类资源有 19 张，若余量不足且有多名领取者，该类本次不发放。点手牌看已拥有的资源。</p>
 <h3>道路和船</h3><p>内陆边修路，海上边造船，沿岸可任选其一。一条边容纳一个棋子。陆路转为海路或反向衔接，需要经过你自己的村庄或城市。每人最多 15 段道路、15 艘船、5 座村庄和 4 座城市。</p>
 <p>每回合掷骰后可移一艘位于开放航线末端的旧船。先选船再选目标边。新造的船、已连接两座己方建筑的船、海盗周围的船无法移动。抵达新岛后仍需支付建村费用。</p>
 <h3>强盗和海盗</h3><p>掷出 7 时，超过 7 张资源的玩家先各弃一半，向下取整。随后掷骰者移动强盗或海盗。强盗阻止陆地产出，海盗阻止周边造船和移船。可以从相邻建筑或船的主人中选一位，随机拿走 1 张资源。</p>
 <h3>交换与发展</h3><p>银行通常按 4 换 1。通用港按 3 换 1，专港按对应资源 2 换 1。向玩家报价时可同时提出多种资源，每回合最多发起 5 次。有人接受后由报价者选择一人确认，或主动撤回。</p>
 <p>一回合最多打出一张发展卡，刚买的下一回合才能打出。胜利点自动生效。掷骰前也可以用卡。</p>
 <h3>怎样获胜</h3><p>村庄 1 分，城市 2 分。通常，连续 5 段商路与 3 名骑士可以分别争夺 2 分的最长商路与最大军队，平手时原持有者优先。在自己的回合达到目标分获胜。剧本中的禁用奖励和特殊胜利条件优先。</p>
 <p>极少数僵局会在每人完成 120 回合后结算。奇观先比层数，要塞先比已攻破层数。其余依次比总分、布匹，再从先手起按座次定胜负。</p>
 <h3>思考限时</h3><p>每次需要真人行动时开始计时。超时后自动掷骰或结束行动，待回应的报价会拒绝，未确认的报价会撤回。必须完成的布置、弃牌和移动强盗等操作由系统代走一次。新局可选不限时。</p>
 <h3>联机与复盘</h3><p>联机开局至少两名真人，剩余席位自动补齐。使用原浏览器打开同一地址即可回桌，也可以保管好自己的续局码。离线超过 60 秒后，同桌可以为缺席玩家打开 AI 托管。联机胜率只根据公开信息估算，分数和生产记录以实际对局为准。</p></div>`,
    "wide",
  );
}
export function settings(u) {
  const r = u.room,
    v = current(u);
  show(
    "房间设置",
    `<div class="text-list">
  <h3>${r.mode === "solo" ? "单机对局" : "好友房间"} · ${r.code}</h3>
  <p>${r.seats.length} 人桌 · ${r.think_seconds ? "每步限时 " + r.think_seconds + " 秒" : "不限时"}</p>
  <div class="setup-options">
  ${toggle("show", r.mode === "solo" ? "提示与实时胜率" : "全桌显示公开胜率", r.show, r.me !== 0 ? "disabled" : "")}
  ${toggle("fast", "加快 AI 行动", r.fast, r.me !== 0 ? "disabled" : "")}
  </div>
  <p>${v.seats.length === 3 ? "三人局按公开胜利点占比估算，AI 使用航海策略。" : modelVersion(u.info, v.board) ? "本局使用航海版 LightGBM " + modelVersion(u.info, v.board) + "。胜率由模拟对局估算，仅供参考。" : "当前剧本和规模没有可用的胜率模型。对局和 AI 仍可继续。"}${r.me !== 0 ? "由房主设置胜率和 AI 速度。" : ""}</p>
  <div class="option-stack">
  ${!u.review && r.state && r.state.winner == null ? button("auto", r.seats[r.me].auto ? "重新接管座位" : "由 AI 托管我的座位", "bot") : ""}
  ${r.away.map((away, i) => (away && !r.seats[i]?.auto && r.state?.winner === null ? button("cover", "托管离线玩家 " + esc(r.seats[i].name), "bot", "", `data-seat="${i}"`) : "")).join("")}
  ${r.error && r.me === 0 ? button("retry", "重试 AI 行动", "refresh") : ""}
  ${r.mode === "friends" ? button("invite", "邀请链接", "link") : ""}
  ${button("recovery", "查看个人续局码", "copy")}
  ${button("log-dialog", "查看行动记录", "log")}
  ${button("history", "查看已完成的战局", "stats")}
  ${button("home", "保存并返回大厅", "home")}
  ${r.me === 0 ? button("close-room", "解散并删除本房间", "", "danger-text ghost") : ""}
  </div></div>`,
  );
}
export function development(u) {
  const r = current(u),
    s = r.state,
    p = s.players[r.me];
  const cards = dev
    .map((k, i) => {
      let can = s.legal[k];
      return `<button class="dev-row" data-do="dev" data-kind="${k}" ${can ? "" : "disabled"}>
   ${card(devSlot[i])}<span><b>${names[k]} × ${p.cards[i]}</b><small>${s.scene === "SC_PIRI" && i === 0 ? "免费将一艘普通船改装成战船。" : devRules[i]}</small></span>
   <em>${can ? "使用" : k === "vp" ? "计分" : p.new[i] ? "新购" : ""}</em></button>`;
    })
    .join("");
  show(
    "我的发展卡",
    `<div class="dev-list">${cards}</div><p class="note">一回合最多使用一张，当回合新购的卡下回合才能使用。</p>`,
  );
}
export function seatInfo(u, i) {
  const r = current(u),
    s = r.state,
    p = s.players[i];
  const stats = [
    ["公开分", p.vp],
    ["剧本加分", p.special + (p.bonus || 0) + Math.floor((p.cloth || 0) / 2)],
    ["村庄", p.towns],
    ["城市", p.cities],
    ["道路", p.roads],
    ["船只", p.ships],
    ["最长商路", p.route],
    ["已打出骑士", p.knights],
    ["占据岛屿", p.land.length],
  ];
  show(
    r.seats[i].name,
    `<div class="text-list"><h3>${identity(i, r.seats[i].name)} · ${p.actual ?? p.vp} 分</h3>
 <p>${progress(s.scene, p)}</p><div class="stats-grid">${stats.map(([n, v]) => `<div>${n}<b>${v}</b></div>`).join("")}</div>
 <p>资源牌 ${p.resources} 张，发展卡 ${p.devs} 张。${i === r.me ? "你显示的个人分数含隐藏胜利点。" : "其他玩家的手牌内容始终隐藏。"}</p>
 ${p.hand ? `<h3>我的资源</h3><div class="owncards">${materials(p.hand, true) || "暂无资源"}</div>` : ""}
 ${s.odds ? `<h3>估算胜率 ${(s.odds[i] * 100).toFixed(1)}%</h3>` : ""}
 ${r.away?.[i] && !r.seats[i].auto && s.winner == null ? button("cover", "为离线玩家开启托管", "bot", "outline", `data-seat="${i}"`) : ""}</div>`,
  );
}
export function result(u) {
  const r = u.room,
    s = r.state,
    win = s.winner;
  const max = Math.max(...s.histogram, 1);
  const order = r.seats
    .map((_, i) => i)
    .sort((i, j) => (i === win ? -1 : j === win ? 1 : s.players[j].actual - s.players[i].actual));
  show(
    "航行结束",
    `<div class="winner">${chapterArt(s.scene)}<h3>${esc(r.seats[win].name)} 获胜</h3><p>第 ${s.turn} 回合 · ${s.seq} 步 · ${s.players[win].actual} 分</p></div>
 <p class="result-mission">${s.last?.final_round ? "远航到期结算 · " : ""}${scenes[s.scene].title} · ${progress(s.scene, s.players[win])}</p>
 <div class="scoretable"><div><small>玩家</small><small>剧本分</small><small>收获</small><small>交易</small><small>总分</small></div>
 ${order
   .map((i) => {
     const p = s.players[i];
     return `<div>${identity(i, r.seats[i].name)}<span>${p.special + (p.bonus || 0) + Math.floor((p.cloth || 0) / 2)}</span><span>${sum(p.received)}</span><span>${p.trades}</span><b>${p.actual}</b></div>`;
   })
   .join("")}</div>
 <h3 class="section-title">掷骰分布</h3>
 <div class="histogram">${s.histogram
   .slice(2)
   .map(
     (n, j) =>
       `<div title="${n} 次"><small>${n}</small><i style="height:${Math.max(1, (48 * n) / max)}px"></i><b>${j + 2}</b></div>`,
   )
   .join("")}</div>
 <div class="modal-actions">${button("review", "逐步复盘", "stats", "primary", `data-value="${r.match}"`)}${r.me === 0 ? button("rematch", "再来一局", "refresh", "outline") : button("home", "返回大厅", "home")}</div>`,
    "wide result",
  );
}

export function generic(u, k) {
  switch (k) {
    case "rules":
      rules(u);
      break;
    case "theme":
      show(
        "棋盘主题",
        `<div class="theme-picks">${Object.entries(themeNames)
          .map(
            ([key, n]) =>
              `<button data-do="set-theme" data-value="${key}" aria-pressed="${document.documentElement.dataset.theme === key}"><span class="theme-figure" style="background-image:url('${atlasRoot}${key}/waters.webp')">${emblem("fleet", 1, key)}${emblem("fleet", fleet.pirate, key)}</span><b>${n}</b></button>`,
          )
          .join("")}</div><p class="note">主题保存在本机，不改变其他玩家的棋盘。</p>`,
        "wide",
      );
      break;
    case "settings":
      settings(u);
      break;
    case "result":
      result(u);
      break;
    case "development":
      development(u);
      break;
    case "explain-ai":
      show("AI 难度", levelsInfo);
      break;
    case "invite":
      show("邀请朋友", sharing(u));
      break;
    case "history":
      show(
        "已完成的战局",
        u.room.history?.length ? historyList(u.room) : '<p class="note">战局结束后可查看复盘。</p>',
      );
      break;
    case "log-dialog":
    case "mobile-log":
      show("行动记录", `<div class="entries logs">${logList(u)}</div>`, "events-dialog");
      break;
    default:
      return false;
  }
  return true;
}

export function pickCards(u, kind, values = null) {
  const g = u.room.state,
    limit = kind === "plenty" ? Math.min(2, sum(g.bank)) : g.legal[kind];
  const max = kind === "discard" ? g.players[u.room.me].hand : g.bank;
  const picked = values ? values.slice() : zero();
  u.form = { kind, limit, max, picked, rev: u.room.revision };
  show(
    names[kind] || "黄金资源",
    `<p class="note">${kind === "discard" ? "选择要归还的资源" : "选择想从银行获得的资源"}，共 ${limit} 张。</p>
   <div class="resource-grid">${counters("picked", picked)}</div>
   <div class="modal-actions">${button("submit-pile", "确认", "check", "primary")}${button("clear-form", "清空", "refresh", "ghost")}</div>`,
    "picker",
  );
  updateForm(u);
}

function counters(group, values) {
  return values
    .map(
      (v, i) => `<div class="counter">
   <button class="resource" data-do="delta" data-step="1" data-key="${group}" data-index="${i}" title="增加${resources[i]}">${card(i)}<b>${resources[i]}</b></button>
   <div>${ib("delta", "minus", "减少" + resources[i], `data-key="${group}" data-step="-1" data-index="${i}"`)}
   <strong id="value-${group}-${i}">${v}</strong>
   ${ib("delta", "plus", "增加" + resources[i], `data-key="${group}" data-step="1" data-index="${i}"`)}</div>
   <small id="hint-${group}-${i}"></small>
 </div>`,
    )
    .join("");
}
export function increment(u, key, i, step) {
  const f = u.form;
  if (key !== "picked" || !f?.picked) return;
  f.picked[i] = Math.max(0, f.picked[i] + step);
  updateForm(u);
}
export function updateForm(u) {
  const f = u.form;
  const hand = u.room.state.players[u.room.me].hand;
  f.picked.forEach((n, i) => {
    const plus = n < f.max[i] && sum(f.picked) < f.limit;
    $("#value-picked-" + i).textContent = n;
    $("#hint-picked-" + i).textContent =
      f.kind === "discard" ? "保留 " + (hand[i] - n) : f.max[i] ? "可选" : "已空";
    document
      .querySelectorAll('[data-key="picked"][data-index="' + i + '"]')
      .forEach((btn) => (btn.disabled = btn.dataset.step === "1" ? !plus : n < 1));
  });
  const confirm = $('[data-do="submit-pile"]');
  confirm.disabled = sum(f.picked) !== f.limit;
  $("span", confirm).textContent = "确认选择 · " + sum(f.picked) + " / " + f.limit;
}

export function attack(u, k, t, victims) {
  u.form = { kind: "raid", at: t, piece: k, rev: u.room.revision };
  show(
    "选择抢夺对象",
    `<div class="option-stack">${victims
      .map((i) => {
        const p = u.room.state.players[i],
          who = identity(i, u.room.seats[i].name);
        return (
          (p.resources
            ? button("victim", who + " · 随机拿一张资源", "", "outline", `data-seat="${i}"`)
            : "") +
          (k === "pirate" && p.cloth
            ? button(
                "victim",
                who + " · 拿一匹布",
                "",
                "outline",
                `data-seat="${i}" data-loot="cloth"`,
              )
            : "")
        );
      })
      .join("")}</div>`,
    "picker",
  );
}
export function monopoly(u) {
  u.form = { kind: "monopoly", rev: u.room.revision };
  show(
    "垄断哪种资源？",
    `<div class="resource-grid">${resources.map((x, i) => `<button class="resource" data-do="take-all" data-index="${i}">${card(i)}<b>${x}</b></button>`).join("")}</div>`,
    "picker",
  );
}
