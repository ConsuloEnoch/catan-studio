import { Button } from "@mui/material";

import { colorName, formatPercent, resourceName, useLocale } from "../i18n";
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
          ? `${colorName(offerer, "zh")} 报价：${giving} 换取 ${wanting}`
          : `${colorName(offerer, "en")} offers ${giving} for ${wanting}`}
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
        return (
          <Button
            key={seat}
            size="small"
            variant="contained"
            color="primary"
            onClick={() => onAct(action)}
          >
            {isZh
              ? `与${colorName(seat ?? "", "zh")}成交`
              : `Trade with ${colorName(seat ?? "", "en")}`}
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
