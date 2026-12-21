import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";

import type {
  AnalysisReason,
  BuildCityAction,
  BuildRoadAction,
  Color,
  DecisionGrade,
  GameActionRecord,
  GameState,
  MaritimeTradeAction,
  MoveRobberAction,
  PlayYearOfPlentyAction,
  ResourceCard,
  SearchSnapshot,
} from "../utils/api.types";
import { findTileByCoordinate, findTileById } from "../utils/promptUtils";

export type Locale = "zh" | "en";

const LOCALE_STORAGE_KEY = "catan-studio.locale";

function loadInitialLocale(): Locale {
  if (typeof window === "undefined") {
    return "zh";
  }
  const saved = window.localStorage.getItem(LOCALE_STORAGE_KEY);
  return saved === "en" ? "en" : "zh";
}

interface LocaleContextValue {
  locale: Locale;
  isZh: boolean;
  setLocale: (next: Locale) => void;
  toggleLocale: () => void;
}

const LocaleContext = createContext<LocaleContextValue>({
  locale: "zh",
  isZh: true,
  setLocale: () => undefined,
  toggleLocale: () => undefined,
});

export function LocaleProvider({
  children,
  initialLocale,
}: {
  children: React.ReactNode;
  initialLocale?: Locale;
}) {
  const [locale, setLocaleState] = useState<Locale>(
    () => initialLocale ?? loadInitialLocale(),
  );

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
    if (typeof window !== "undefined") {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, next);
    }
  }, []);

  const toggleLocale = useCallback(() => {
    setLocaleState((current) => {
      const next: Locale = current === "zh" ? "en" : "zh";
      if (typeof window !== "undefined") {
        window.localStorage.setItem(LOCALE_STORAGE_KEY, next);
      }
      return next;
    });
  }, []);

  useEffect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.lang = locale === "zh" ? "zh-CN" : "en";
    }
  }, [locale]);

  const value = useMemo(
    () => ({ locale, isZh: locale === "zh", setLocale, toggleLocale }),
    [locale, setLocale, toggleLocale],
  );

  return (
    <LocaleContext.Provider value={value}>{children}</LocaleContext.Provider>
  );
}

export function useLocale(): LocaleContextValue {
  return useContext(LocaleContext);
}

export const SEAT_COLORS: Record<Color, string> = {
  RED: "#f05d5e",
  BLUE: "#3ea0ff",
  ORANGE: "#f59f3d",
  WHITE: "#eef2f7",
};

export const RESOURCE_COLORS: Record<ResourceCard, string> = {
  WOOD: "#2e9c59",
  BRICK: "#cf5a45",
  SHEEP: "#8bd463",
  WHEAT: "#ebc04a",
  ORE: "#7e8da0",
};

const COLOR_LABELS: Record<Locale, Record<Color, string>> = {
  zh: { RED: "红方", BLUE: "蓝方", ORANGE: "橙方", WHITE: "白方" },
  en: { RED: "Red", BLUE: "Blue", ORANGE: "Orange", WHITE: "White" },
};

const RESOURCE_LABELS: Record<Locale, Record<ResourceCard, string>> = {
  zh: {
    WOOD: "木材",
    BRICK: "砖块",
    SHEEP: "羊毛",
    WHEAT: "小麦",
    ORE: "矿石",
  },
  en: {
    WOOD: "Wood",
    BRICK: "Brick",
    SHEEP: "Sheep",
    WHEAT: "Wheat",
    ORE: "Ore",
  },
};

const RESOURCE_SHORT: Record<Locale, Record<ResourceCard, string>> = {
  zh: { WOOD: "木", BRICK: "砖", SHEEP: "羊", WHEAT: "麦", ORE: "矿" },
  en: { WOOD: "Wd", BRICK: "Br", SHEEP: "Sh", WHEAT: "Wh", ORE: "Or" },
};

export function colorName(color: string, locale: Locale): string {
  return COLOR_LABELS[locale][color as Color] ?? color;
}

export function resourceName(resource: string, locale: Locale): string {
  const upper = resource.toUpperCase() as ResourceCard;
  return RESOURCE_LABELS[locale][upper] ?? resource.toLowerCase();
}

export function resourceShort(resource: string, locale: Locale): string {
  const upper = resource.toUpperCase() as ResourceCard;
  return RESOURCE_SHORT[locale][upper] ?? resource.slice(0, 2);
}

export function portLabel(port: string | null, locale: Locale): string {
  if (!port) {
    return locale === "zh" ? "无港口" : "No port";
  }
  if (port === "3:1") {
    return locale === "zh" ? "3:1 通用港" : "3:1 Port";
  }
  if (port.startsWith("2:1:")) {
    const res = port.slice(4);
    return locale === "zh"
      ? `2:1 ${resourceName(res, "zh")}港`
      : `2:1 ${resourceName(res, "en")} Port`;
  }
  return port;
}

export interface BotMeta {
  label: string;
  tier: string;
  hint: string;
}

const BOT_META_MAP: Record<string, Record<Locale, BotMeta>> = {
  HUMAN: {
    zh: { label: "人类玩家", tier: "本人", hint: "由你亲自操作" },
    en: { label: "Human Player", tier: "You", hint: "Controlled by you" },
  },
  R: {
    zh: { label: "随机 AI", tier: "入门", hint: "随机选择合法动作" },
    en: { label: "Random AI", tier: "Intro", hint: "Random legal moves" },
  },
  W: {
    zh: { label: "加权随机 AI", tier: "新手", hint: "偏向建城与村庄" },
    en: {
      label: "Weighted Random",
      tier: "Novice",
      hint: "Prefers builds over passing",
    },
  },
  VP: {
    zh: { label: "贪心得分 AI", tier: "休闲", hint: "优先最大化当前胜利点" },
    en: {
      label: "Victory Point AI",
      tier: "Casual",
      hint: "Maximizes immediate VPs",
    },
  },
  F: {
    zh: { label: "价值函数 AI", tier: "进阶", hint: "启发式局面评分（快速）" },
    en: {
      label: "Value Function",
      tier: "Intermediate",
      hint: "Fast heuristic board scorer",
    },
  },
  G: {
    zh: { label: "贪心推演 AI", tier: "进阶", hint: "对每个动作做随机推演" },
    en: {
      label: "Greedy Playouts",
      tier: "Intermediate",
      hint: "Random playouts per move",
    },
  },
  M: {
    zh: { label: "蒙特卡洛树 AI", tier: "高手", hint: "基于 MCTS 采样模拟" },
    en: {
      label: "MCTS AI",
      tier: "Advanced",
      hint: "Monte Carlo tree search",
    },
  },
  SAB: {
    zh: { label: "回合内搜索 AI", tier: "高手", hint: "当回合 Alpha-Beta 搜索" },
    en: {
      label: "Same-Turn AB",
      tier: "Advanced",
      hint: "Within-turn AlphaBeta search",
    },
  },
  AB: {
    zh: { label: "Alpha-Beta AI", tier: "高手", hint: "多步期望极大极小搜索" },
    en: {
      label: "AlphaBeta AI",
      tier: "Advanced",
      hint: "Multi-ply expectimax search",
    },
  },
  CATANATRON: {
    zh: { label: "Catanatron AI", tier: "高手", hint: "官方最强内置剪枝搜索" },
    en: {
      label: "Catanatron",
      tier: "Advanced",
      hint: "Pruned AlphaBeta builtin bot",
    },
  },
  COACH_MODEL: {
    zh: {
      label: "教练模型 AI",
      tier: "大师",
      hint: "已校准 LightGBM 胜率模型（4人局最强快速档）",
    },
    en: {
      label: "Coach Model",
      tier: "Master",
      hint: "Calibrated LightGBM win-rate bot (fast, 4P trained)",
    },
  },
  COACH_SEARCH: {
    zh: {
      label: "教练前瞻 AI",
      tier: "宗师",
      hint: "LightGBM 胜率模型 + 前瞻模拟搜索",
    },
    en: {
      label: "Coach Search",
      tier: "Grandmaster",
      hint: "LightGBM model + lookahead search",
    },
  },
};

export function botMeta(
  key: string,
  fallbackName: string,
  locale: Locale,
): BotMeta {
  return (
    BOT_META_MAP[key]?.[locale] ?? {
      label: fallbackName || key,
      tier: locale === "zh" ? "AI" : "Bot",
      hint: "",
    }
  );
}

const REASON_LABELS: Record<
  Locale,
  Record<string, { name: string; meaning: string }>
> = {
  zh: {
    points: {
      name: "胜利点数",
      meaning: "当前总分（含隐藏胜利点卡）",
    },
    hand: {
      name: "手牌结构",
      meaning: "当前持有的资源与发展卡",
    },
    production: {
      name: "资源产能",
      meaning: "建筑相邻地块的点数与资源期望",
    },
    "reachable expansion": {
      name: "扩张空间",
      meaning: "可到达的建村/升级城市/港口位",
    },
    army: {
      name: "骑士战力",
      meaning: "已打出骑士与最大骑士军优势",
    },
    road: {
      name: "道路网络",
      meaning: "道路连通度与最长路优势",
    },
  },
  en: {
    points: {
      name: "Victory points",
      meaning: "Score including hidden victory-point cards",
    },
    hand: {
      name: "Cards in hand",
      meaning: "Resources and development cards held",
    },
    production: {
      name: "Production",
      meaning: "Dice pips and resources on occupied tiles",
    },
    "reachable expansion": {
      name: "Room to build",
      meaning: "Settlements, cities, and ports in reach",
    },
    army: {
      name: "Army",
      meaning: "Played knights and largest army lead",
    },
    road: {
      name: "Roads",
      meaning: "Road network and longest road lead",
    },
  },
};

export function reasonName(label: string, locale: Locale): string {
  return REASON_LABELS[locale][label]?.name ?? label;
}

export function reasonHint(reason: AnalysisReason, locale: Locale): string {
  const meaning = REASON_LABELS[locale][reason.label]?.meaning ?? reason.label;
  if (locale === "zh") {
    if (reason.delta > 0) return `${meaning}（提升了胜率）`;
    if (reason.delta < 0) return `${meaning}（降低了胜率）`;
    return meaning;
  }
  if (reason.delta > 0) return `${meaning}. Raised win chance.`;
  if (reason.delta < 0) return `${meaning}. Lowered win chance.`;
  return meaning;
}

export function gradeLabel(grade: DecisionGrade, locale: Locale): string {
  const labels: Record<Locale, Record<DecisionGrade, string>> = {
    zh: {
      best: "最佳",
      "near-tie": "接近",
      mistake: "偏差",
      blunder: "失误",
    },
    en: {
      best: "Best",
      "near-tie": "Close",
      mistake: "Mistake",
      blunder: "Blunder",
    },
  };
  return labels[locale][grade];
}

export function formatPercent(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

export function formatDelta(delta: number): string {
  const pts = delta * 100;
  const sign = pts > 0 ? "+" : "";
  return `${sign}${pts.toFixed(1)}%`;
}

export function formatSearchStatus(
  snapshot: SearchSnapshot,
  locale: Locale,
): string {
  if (locale === "zh") {
    return [
      `${snapshot.simulations} 次模拟`,
      `${snapshot.nodes} 节点`,
      `${snapshot.elapsed.toFixed(1)}s`,
      `前瞻 ${snapshot.horizon.toFixed(0)} 步`,
    ].join(" · ");
  }
  return [
    `${snapshot.simulations} simulations`,
    `${snapshot.nodes} nodes`,
    `${snapshot.elapsed.toFixed(1)}s`,
    `${snapshot.horizon.toFixed(0)} plies ahead`,
  ].join(" · ");
}

export function translateNotice(
  notice: string | null | undefined,
  locale: Locale,
): string | null {
  if (!notice) {
    return null;
  }
  if (locale === "en") {
    return notice;
  }
  if (notice === "Archived") return "原模型暂不可用，正在显示已保存的历史报告。";
  let translated = notice;
  translated = translated.replace(
    "Bundled LightGBM model expects 4 players; using the vp-share Baseline.",
    "内置 LightGBM 模型仅针对 4 人局训练，当前 3 人局暂用胜利点占比基线。",
  );
  translated = translated.replace(
    "No trained model is available; using the vp-share Baseline.",
    "未检测到已训练模型，当前暂用胜利点占比基线。",
  );
  translated = translated.replace(
    "These Actions tie on Win Probability. Listed by the hexes they touch.",
    "当前这些动作的单步模型胜率接近持平，已按相邻地块点数与多样性辅助排序。",
  );
  translated = translated.replace(
    "Initial settlements are ranked by board pips, resource diversity, and port synergy.",
    "开局放村已按点数、资源覆盖与港口协同排序（模型开局估值仅供参考）。",
  );
  return translated;
}

export function translatePositionSummary(
  summary: string,
  locale: Locale,
): string {
  if (locale === "en" || !summary) {
    return summary;
  }
  let text = summary;
  text = text.replace(", then road toward ", "，连路朝向 ");
  text = text.replace(", then road staying on ", "，连路停留在 ");
  text = text.replace("toward ", "朝向 ");
  text = text.replace("staying on ", "停留在 ");
  text = text.replace("the coast", "海岸");
  text = text.replace("desert", "沙漠");
  text = text.replace("offer ", "报价给出 ");
  text = text.replace(" for ", " 换取 ");
  for (const res of ["WOOD", "BRICK", "SHEEP", "WHEAT", "ORE"] as const) {
    const pattern = new RegExp(`\\b${res.toLowerCase()}\\b`, "gi");
    text = text.replace(pattern, resourceName(res, "zh"));
  }
  return text;
}

export function readableActionText(action: string, locale: Locale): string {
  const isZh = locale === "zh";
  if (action === "END_TURN") return isZh ? "结束回合" : "End turn";
  if (action === "ROLL") return isZh ? "掷骰子" : "Roll";
  if (action === "BUY_DEVELOPMENT_CARD") {
    return isZh ? "购买发展卡" : "Buy a development card";
  }
  if (action === "PLAY_KNIGHT_CARD") {
    return isZh ? "打出骑士卡" : "Play knight card";
  }
  if (action === "PLAY_ROAD_BUILDING") {
    return isZh ? "打出修路卡" : "Play road building";
  }
  if (action === "CANCEL_TRADE") return isZh ? "取消交易" : "Cancel trade";

  const settlement = /^BUILD_SETTLEMENT (\d+)$/.exec(action);
  if (settlement) {
    return isZh ? `建村庄 #${settlement[1]}` : `Settlement ${settlement[1]}`;
  }
  const city = /^BUILD_CITY (\d+)$/.exec(action);
  if (city) {
    return isZh ? `升城市 #${city[1]}` : `City ${city[1]}`;
  }
  const road = /^BUILD_ROAD \((-?\d+), (-?\d+)\)$/.exec(action);
  if (road) {
    return isZh
      ? `建道路 ${road[1]}–${road[2]}`
      : `Road ${road[1]}–${road[2]}`;
  }
  const robber = /^MOVE_ROBBER \(.+, C\.([A-Z]+)\)$/.exec(action);
  if (robber) {
    return isZh
      ? `移动强盗，抢劫${colorName(robber[1], "zh")}`
      : `Move robber, steal from ${colorName(robber[1], "en")}`;
  }
  if (action.startsWith("MOVE_ROBBER")) {
    return isZh ? "移动强盗" : "Move the robber";
  }
  const monopoly = /^PLAY_MONOPOLY ([A-Z]+)$/.exec(action);
  if (monopoly) {
    return isZh
      ? `垄断 ${resourceName(monopoly[1], "zh")}`
      : `Monopoly ${resourceName(monopoly[1], "en")}`;
  }
  const yop = /^PLAY_YEAR_OF_PLENTY \((.*)\)$/.exec(action);
  if (yop) {
    const items = [...yop[1].matchAll(/'([A-Z]+)'/g)].map((m) =>
      resourceName(m[1], locale),
    );
    if (items.length > 0) {
      return isZh
        ? `丰收年：${items.join(" + ")}`
        : `Year of Plenty: ${items.join(" & ")}`;
    }
  }
  const trade = /^MARITIME_TRADE \((.*)\)$/.exec(action);
  if (trade) {
    const parts = [...trade[1].matchAll(/'([A-Z]+)'|None/g)].map(
      (match) => match[1] ?? null,
    );
    const received = parts[parts.length - 1];
    const given = parts
      .slice(0, -1)
      .filter((part): part is string => part !== null);
    if (received && given.length > 0) {
      const counts = new Map<string, number>();
      for (const item of given) {
        counts.set(item, (counts.get(item) ?? 0) + 1);
      }
      const offer = [...counts.entries()]
        .map(([item, count]) => `${count} ${resourceName(item, locale)}`)
        .join(isZh ? " + " : " and ");
      return isZh
        ? `港口交易：${offer} → ${resourceName(received, "zh")}`
        : `Trade ${offer} for ${resourceName(received, "en")}`;
    }
  }
  const offerTrade = /^OFFER_TRADE \((.*)\)$/.exec(action);
  if (offerTrade) {
    const nums = offerTrade[1]
      .split(",")
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n));
    if (nums.length >= 10) {
      const order: ResourceCard[] = [
        "WOOD",
        "BRICK",
        "SHEEP",
        "WHEAT",
        "ORE",
      ];
      const give = order
        .map((r, i) => (nums[i] > 0 ? `${nums[i]}${resourceName(r, locale)}` : ""))
        .filter(Boolean)
        .join(isZh ? "+" : ", ");
      const want = order
        .map((r, i) =>
          nums[5 + i] > 0 ? `${nums[5 + i]}${resourceName(r, locale)}` : "",
        )
        .filter(Boolean)
        .join(isZh ? "+" : ", ");
      return isZh ? `报价：${give} 换 ${want}` : `Offer ${give} for ${want}`;
    }
  }
  if (action.startsWith("ACCEPT_TRADE")) {
    return isZh ? "接受交易" : "Accept trade";
  }
  if (action.startsWith("REJECT_TRADE")) {
    return isZh ? "拒绝交易" : "Refuse trade";
  }
  if (action.startsWith("CONFIRM_TRADE")) {
    const seatMatch = /C\.([A-Z]+)/.exec(action);
    const partner = seatMatch ? colorName(seatMatch[1], locale) : "";
    return isZh
      ? `确认与${partner}交易`
      : `Confirm trade with ${partner}`.trim();
  }
  if (action.startsWith("DISCARD_RESOURCE")) {
    const token = action.split(" ")[1];
    if (token && Object.prototype.hasOwnProperty.call(RESOURCE_COLORS, token)) {
      return isZh ? `弃 1 张${resourceName(token,locale)}` : `Discard 1 ${resourceName(token,locale)}`;
    }
    return isZh ? "弃牌" : "Discard resource";
  }
  return action;
}

export function actionRecordText(
  gameState: GameState,
  actionRecord: GameActionRecord,
  locale: Locale,
): string {
  const isZh = locale === "zh";
  const action = actionRecord[0];
  const color = action[0];
  const mine = gameState.viewer_color
    ? color === gameState.viewer_color
    : !gameState.bot_colors.includes(color);
  const actor = (gameState.player_names?.[color] ?? colorName(color, locale))
    + (mine ? (isZh ? "（你）" : " (You)") : "");

  switch (action[1]) {
    case "ROLL": {
      const dice = actionRecord[1] as [number, number];
      const total = dice[0] + dice[1];
      return isZh
        ? `${actor} 掷出了 ${total} 点 (${dice[0]}+${dice[1]})`
        : `${actor} rolled ${total} (${dice[0]}+${dice[1]})`;
    }
    case "DISCARD_RESOURCE": {
      if (!mine || actionRecord[1] == null) {
        return isZh ? `${actor} 弃置了 1 张资源卡` : `${actor} discarded a resource`;
      }
      const res = resourceName(actionRecord[1] as ResourceCard, locale);
      return isZh ? `${actor} 弃置了 ${res}` : `${actor} discarded ${res}`;
    }
    case "BUY_DEVELOPMENT_CARD":
      return isZh
        ? `${actor} 购买了发展卡`
        : `${actor} bought a development card`;
    case "BUILD_SETTLEMENT":
    case "BUILD_CITY": {
      const buildingAction = action as BuildCityAction;
      const isCity = buildingAction[1] === "BUILD_CITY";
      const tiles = gameState.adjacent_tiles[buildingAction[2]] ?? [];
      const tileStr = tiles
        .map((t) =>
          t.type === "RESOURCE_TILE"
            ? `${t.number}${resourceShort(t.resource, locale)}`
            : t.type === "DESERT"
              ? isZh
                ? "沙"
                : "D"
              : "",
        )
        .filter(Boolean)
        .join("-");
      return isZh
        ? `${actor} ${isCity ? "升级城市" : "建造村庄"} (${tileStr})`
        : `${actor} built ${isCity ? "city" : "settlement"} (${tileStr})`;
    }
    case "BUILD_ROAD": {
      const roadAction = action as BuildRoadAction;
      const edge = roadAction[2];
      const a = (gameState.adjacent_tiles[edge[0]] ?? []).flatMap((t) =>
        "id" in t ? [t.id] : [],
      );
      const b = (gameState.adjacent_tiles[edge[1]] ?? []).flatMap((t) =>
        "id" in t ? [t.id] : [],
      );
      const shared = a.filter((id) => b.includes(id));
      const labels = shared
        .map((id) => {
          const found = findTileById(gameState, id)?.tile;
          if (!found) return "";
          return found.type === "RESOURCE_TILE"
            ? `${found.number}${resourceShort(found.resource, locale)}`
            : found.type === "DESERT"
              ? isZh
                ? "沙"
                : "D"
              : "";
        })
        .filter(Boolean)
        .join("-");
      return isZh
        ? `${actor} 修建道路 (${labels || `${edge[0]}-${edge[1]}`})`
        : `${actor} built road (${labels || `${edge[0]}-${edge[1]}`})`;
    }
    case "PLAY_KNIGHT_CARD":
      return isZh ? `${actor} 打出骑士卡` : `${actor} played Knight`;
    case "PLAY_ROAD_BUILDING":
      return isZh ? `${actor} 打出修路卡` : `${actor} played Road Building`;
    case "PLAY_MONOPOLY":
      return isZh
        ? `${actor} 垄断了 ${resourceName(action[2], "zh")}`
        : `${actor} monopolized ${resourceName(action[2], "en")}`;
    case "PLAY_YEAR_OF_PLENTY": {
      const yop = action as PlayYearOfPlentyAction;
      const first = resourceName(yop[2][0], locale);
      const second = yop[2][1] ? resourceName(yop[2][1], locale) : null;
      return isZh
        ? `${actor} 丰收年获得 ${second ? `${first}、${second}` : first}`
        : `${actor} Year of Plenty: ${second ? `${first} & ${second}` : first}`;
    }
    case "MOVE_ROBBER": {
      const robberAction = action as MoveRobberAction;
      let tileText = isZh ? "地块" : "tile";
      try {
        const placed = findTileByCoordinate(gameState, robberAction[2][0]);
        if (placed.tile.type === "DESERT") {
          tileText = isZh ? "沙漠" : "the desert";
        } else if (placed.tile.type === "RESOURCE_TILE") {
          tileText = `${placed.tile.number} ${resourceName(placed.tile.resource, locale)}`;
        }
      } catch {
        // Ignore coordinate lookup miss in partial fixtures.
      }
      const stolenCard =
        mine && typeof actionRecord[1] === "string" ? actionRecord[1] : null;
      const stolen = stolenCard
        ? isZh
          ? `（抢走 ${resourceName(stolenCard, "zh")}）`
          : ` (stole ${resourceName(stolenCard, "en")})`
        : "";
      return isZh
        ? `${actor} 移动强盗至 ${tileText}${stolen}`
        : `${actor} moved robber to ${tileText}${stolen}`;
    }
    case "MARITIME_TRADE": {
      const mt = action as MaritimeTradeAction;
      const out = mt[2].slice(0, 4).filter((r): r is ResourceCard => r !== null);
      const received = mt[2][4];
      const giveLabel =
        out.length > 0 && received
          ? `${out.length} ${resourceName(out[0], locale)} → ${resourceName(received, locale)}`
          : "";
      return isZh
        ? `${actor} 港口交易 ${giveLabel}`
        : `${actor} maritime trade ${giveLabel}`;
    }
    case "OFFER_TRADE": {
      const freq = action[2] as number[];
      const order: ResourceCard[] = [
        "WOOD",
        "BRICK",
        "SHEEP",
        "WHEAT",
        "ORE",
      ];
      const give = order
        .map((r, i) => (freq[i] > 0 ? `${freq[i]}${resourceName(r, locale)}` : ""))
        .filter(Boolean)
        .join(isZh ? "+" : ", ");
      const want = order
        .map((r, i) =>
          freq[5 + i] > 0 ? `${freq[5 + i]}${resourceName(r, locale)}` : "",
        )
        .filter(Boolean)
        .join(isZh ? "+" : ", ");
      return isZh
        ? `${actor} 发起交易：${give} 换 ${want}`
        : `${actor} offered ${give} for ${want}`;
    }
    case "ACCEPT_TRADE":
      return isZh ? `${actor} 接受交易` : `${actor} accepted trade`;
    case "REJECT_TRADE":
      return isZh ? `${actor} 拒绝交易` : `${actor} refused trade`;
    case "CONFIRM_TRADE":
      return isZh ? `${actor} 成交交易` : `${actor} confirmed trade`;
    case "CANCEL_TRADE":
      return isZh ? `${actor} 取消交易` : `${actor} cancelled trade`;
    case "END_TURN":
      return isZh ? `${actor} 结束回合` : `${actor} ended turn`;
    default:
      return `${actor} ${action[1]}`;
  }
}

export function timelineActionLabel(
  actionType: string | null,
  diceTotal: number | null,
  locale: Locale,
): string {
  const isZh = locale === "zh";
  if (!actionType) return isZh ? "开局初始局面" : "Opening position";
  const map: Record<Locale, Record<string, string>> = {
    zh: {
      ROLL: diceTotal !== null ? `掷骰 ${diceTotal} 点` : "掷骰",
      BUILD_SETTLEMENT: "建造村庄",
      BUILD_CITY: "升级城市",
      BUILD_ROAD: "修建道路",
      BUY_DEVELOPMENT_CARD: "购买发展卡",
      PLAY_KNIGHT_CARD: "打出骑士卡",
      PLAY_ROAD_BUILDING: "打出修路卡",
      PLAY_MONOPOLY: "打出垄断卡",
      PLAY_YEAR_OF_PLENTY: "打出丰收年",
      MOVE_ROBBER: "移动强盗",
      DISCARD_RESOURCE: "弃牌",
      MARITIME_TRADE: "港口交易",
      OFFER_TRADE: "发起交易报价",
      ACCEPT_TRADE: "接受交易",
      REJECT_TRADE: "拒绝交易",
      CONFIRM_TRADE: "确认成交",
      CANCEL_TRADE: "取消交易",
      END_TURN: "结束回合",
    },
    en: {
      ROLL: diceTotal !== null ? `Roll ${diceTotal}` : "Roll",
      BUILD_SETTLEMENT: "Build Settlement",
      BUILD_CITY: "Build City",
      BUILD_ROAD: "Build Road",
      BUY_DEVELOPMENT_CARD: "Buy Dev Card",
      PLAY_KNIGHT_CARD: "Play Knight",
      PLAY_ROAD_BUILDING: "Play Road Building",
      PLAY_MONOPOLY: "Play Monopoly",
      PLAY_YEAR_OF_PLENTY: "Year of Plenty",
      MOVE_ROBBER: "Move Robber",
      DISCARD_RESOURCE: "Discard",
      MARITIME_TRADE: "Maritime Trade",
      OFFER_TRADE: "Offer Trade",
      ACCEPT_TRADE: "Accept Trade",
      REJECT_TRADE: "Refuse Trade",
      CONFIRM_TRADE: "Confirm Trade",
      CANCEL_TRADE: "Cancel Trade",
      END_TURN: "End Turn",
    },
  };
  return map[locale][actionType] ?? actionType;
}
