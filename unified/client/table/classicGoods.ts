import type { Color, GameState, LiveAnalysis, MaritimeTradeAction } from "@classic/utils/api.types";
import { colorName, SEAT_COLORS, formatPercent, type Locale } from "@classic/i18n";
import { RESOURCE_ORDER as resources } from "@classic/utils/resources";
import { getHumanColor, playerKey } from "@classic/utils/stateUtils";
import type { TableGoods, Deal, Reply } from "./Commerce";

const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);

export function classicGoods(
  g: GameState,
  locale: Locale,
  analysis?: LiveAnalysis | null,
): TableGoods {
  const me = getHumanColor(g),
    key = playerKey(g, me),
    acts = g.current_playable_actions;
  const hand = resources.map((r) => Number(g.player_state[key + "_" + r + "_IN_HAND"] ?? 0));
  const has = (kind: string) => acts.some((a) => a[1] === kind);
  const main = has("END_TURN") && !g.is_road_building && !g.is_initial_build_phase;
  const rates = g.exchange?.rates ?? [4, 4, 4, 4, 4];
  const bank =
    g.exchange?.stock ??
    resources.map((r) => (acts.some((a) => a[1] === "MARITIME_TRADE" && a[2][4] === r) ? 1 : 0));
  const summary: TableGoods = {
    main,
    hand,
    rates,
    bank,
    clock: g.clock,
    canBank: has("MARITIME_TRADE"),
    canOffer: main && sum(hand) > 0 && (g.exchange?.offers ?? 0) < 5,
    deck: sum(Object.values(g.development_listdeck ?? {})),
    available: {
      town: has("BUILD_SETTLEMENT"),
      city: has("BUILD_CITY"),
      road: has("BUILD_ROAD"),
      buy: has("BUY_DEVELOPMENT_CARD"),
    },
  };
  if (g.current_prompt === "DECIDE_TRADE" || g.current_prompt === "DECIDE_ACCEPTEES") {
    const answers = new Map<Color, number>();
    let terms = g.current_trade ?? [];
    for (let n = g.action_records.length - 1; n >= 0; n--) {
      const [seat, kind, value] = g.action_records[n][0];
      if (kind === "OFFER_TRADE") {
        terms = value;
        break;
      }
      if (kind !== "ACCEPT_TRADE" && kind !== "REJECT_TRADE") break;
      answers.set(seat, kind === "ACCEPT_TRADE" ? 1 : -1);
    }
    const hint = (kind: string) => {
      const value = analysis?.actions.find((a) => a.action.startsWith(kind))?.win_probability;
      return value != null ? " · " + formatPercent(value) : "";
    };
    summary.trade = {
      give: terms.slice(0, 5),
      take: terms.slice(5, 10),
      active: g.current_turn_index,
      me: g.colors.indexOf(me),
      players: g.colors.map((c) => ({
        name: g.player_names?.[c] ?? colorName(c, locale),
        color: SEAT_COLORS[c],
        reply: answers.get(c) ?? 0,
        confirm: acts.some((a) => a[1] === "CONFIRM_TRADE" && a[2][10] === c),
      })),
      decline: has("REJECT_TRADE"),
      cancel: has("CANCEL_TRADE"),
      accept: has("ACCEPT_TRADE"),
      declineHint: hint("REJECT_TRADE"),
      acceptHint: hint("ACCEPT_TRADE"),
    };
  }
  return summary;
}

export function classicReply(g: GameState, reply: Reply) {
  const kind = {
    decline: "REJECT_TRADE",
    accept: "ACCEPT_TRADE",
    cancel: "CANCEL_TRADE",
    confirm: "CONFIRM_TRADE",
  }[reply.kind];
  return g.current_playable_actions.find(
    (a) => a[1] === kind && (a[1] !== "CONFIRM_TRADE" || a[2][10] === g.colors[reply.target!]),
  );
}

export function bankOrder(g: GameState, order: Deal, rates: number[]) {
  const take = order.take.flatMap((n, j) => Array(n).fill(resources[j]));
  const choices = g.current_playable_actions.filter(
    (a): a is MaritimeTradeAction => a[1] === "MARITIME_TRADE",
  );
  const trades: MaritimeTradeAction[] = [];
  for (const [j, n] of order.give.entries()) {
    for (let k = 0; k < n; k += rates[j]) {
      const want = take.shift();
      const trade = choices.find((a) => a[2][0] === resources[j] && a[2][4] === want);
      if (!trade) throw new Error("Trade unavailable");
      trades.push(trade);
    }
  }
  return trades;
}
