import { Button } from "@mui/material";

import {
  colorName,
  formatPercent,
  resourceName,
  SEAT_COLORS,
  useLocale,
} from "../i18n";
import type {
  Color,
  GameAction,
  GameState,
  LiveAnalysis,
  ResourceCard,
} from "../utils/api.types";
import { RESOURCE_ORDER } from "../utils/resources";

import "./TradeOfferDialog.scss";

function partner(action: GameAction): Color | null {
  if (action[1] !== "CONFIRM_TRADE") {
    return null;
  }
  const value = action[2][10];
  return typeof value === "string" ? value : null;
}

function localizedDeck(freq: number[], locale: "zh" | "en"): string {
  return RESOURCE_ORDER.map((res, idx) =>
    freq[idx] > 0 ? `${freq[idx]} ${resourceName(res, locale)}` : "",
  )
    .filter(Boolean)
    .join(locale === "zh" ? " + " : ", ");
}

/** Keep the offer and each public reply visible to everyone awaiting a trade. */
export function TradeProgress({ game }: { game: GameState }) {
  const { locale, isZh } = useLocale();
  const replies = new Map<Color, string>();
  let terms = game.current_trade ?? [];
  for (let i = game.action_records.length - 1; i >= 0; i--) {
    const [color, kind, value] = game.action_records[i][0];
    if (kind === "OFFER_TRADE") {
      terms = value;
      break;
    }
    if (kind !== "ACCEPT_TRADE" && kind !== "REJECT_TRADE") break;
    replies.set(
      color,
      kind === "ACCEPT_TRADE" ? (isZh ? "接受" : "Yes") : isZh ? "拒绝" : "No",
    );
  }
  const owner = game.colors[game.current_turn_index];
  const name = (c: Color) => game.player_names?.[c] ?? colorName(c, locale);
  return (
    <div className="trade-decision trade-progress">
      <p>
        {name(owner)} {isZh ? "报价" : "offers"} {localizedDeck(terms, locale)}{" "}
        → {localizedDeck(terms.slice(5), locale)}
      </p>
      <div>
        {game.colors
          .filter((c) => c !== owner)
          .map((c) => (
            <span key={c}>
              <b style={{ color: SEAT_COLORS[c] }}>{name(c)}</b>{" "}
              {replies.get(c) ??
                (c === game.current_color
                  ? isZh
                    ? "回应中"
                    : "Deciding"
                  : "…")}
            </span>
          ))}
        {game.current_prompt === "DECIDE_ACCEPTEES" && (
          <span>{isZh ? "等待确认" : "Awaiting confirmation"}</span>
        )}
      </div>
    </div>
  );
}

export default function TradeDecision({
  gameState,
  analysis,
  onAct,
}: {
  gameState: GameState;
  analysis?: LiveAnalysis | null;
  onAct: (action: GameAction) => void;
}) {
  const { locale, isZh } = useLocale();
  const trade = gameState.current_trade ?? [];
  const offerer = gameState.colors[gameState.current_turn_index];
  const displayName = (color: Color) =>
    gameState.player_names?.[color] ?? colorName(color, locale);
  const giving = localizedDeck(trade.slice(0, 5), locale);
  const wanting = localizedDeck(trade.slice(5, 10), locale);
  const accept = gameState.current_playable_actions.find(
    (action) => action[1] === "ACCEPT_TRADE",
  );
  const refuse = gameState.current_playable_actions.find(
    (action) => action[1] === "REJECT_TRADE",
  );
  const confirmations = gameState.current_playable_actions.filter(
    (action) => action[1] === "CONFIRM_TRADE",
  );
  const cancel = gameState.current_playable_actions.find(
    (action) => action[1] === "CANCEL_TRADE",
  );

  // If coach analysis is available, surface Accept vs Refuse win probabilities directly.
  const acceptProb = analysis?.actions.find((a) =>
    a.action.startsWith("ACCEPT_TRADE"),
  )?.win_probability;
  const rejectProb = analysis?.actions.find((a) =>
    a.action.startsWith("REJECT_TRADE"),
  )?.win_probability;

  void (null as ResourceCard | null);

  return (
    <div className="trade-decision">
      <p>
        {isZh
          ? `${displayName(offerer)} 报价：${giving} 换取 ${wanting}`
          : `${displayName(offerer)} offers ${giving} for ${wanting}`}
      </p>
      {accept && (
        <Button
          size="small"
          variant="contained"
          color="success"
          onClick={() => onAct(accept)}
        >
          {isZh ? "接受" : "Accept"}
          {acceptProb !== undefined ? ` (${formatPercent(acceptProb)})` : ""}
        </Button>
      )}
      {refuse && (
        <Button
          size="small"
          variant="outlined"
          color="inherit"
          onClick={() => onAct(refuse)}
        >
          {isZh ? "拒绝" : "Refuse"}
          {rejectProb !== undefined ? ` (${formatPercent(rejectProb)})` : ""}
        </Button>
      )}
      {confirmations.map((action) => {
        const seat = partner(action);
        if (!seat) return null;
        return (
          <Button
            key={seat}
            size="small"
            variant="contained"
            color="primary"
            onClick={() => onAct(action)}
          >
            {isZh
              ? `与${displayName(seat)}成交`
              : `Trade with ${displayName(seat)}`}
          </Button>
        );
      })}
      {cancel && (
        <Button
          size="small"
          variant="outlined"
          color="inherit"
          onClick={() => onAct(cancel)}
        >
          {isZh ? "取消交易" : "Cancel trade"}
        </Button>
      )}
    </div>
  );
}
