import { colorName, useLocale } from "../i18n";
import { isPlayersTurn } from "../utils/stateUtils";
import { type GameState } from "../utils/api.types";

import "./Prompt.scss";

function humanizePrompt(currentPrompt: string, isZh: boolean): string {
  if (isZh) {
    switch (currentPrompt) {
      case "ROLL":
        return "轮到你掷骰子";
      case "PLAY_TURN":
        return "轮到你行动";
      case "BUILD_INITIAL_SETTLEMENT":
        return "请放置初始村庄";
      case "BUILD_INITIAL_ROAD":
        return "请放置初始道路";
      case "MOVE_ROBBER":
        return "请点击高亮地块移动强盗";
      case "DISCARD":
        return "请点击弃牌按钮选择资源";
      default:
        return currentPrompt.replaceAll("_", " ");
    }
  }
  switch (currentPrompt) {
    case "ROLL":
    case "PLAY_TURN":
      return "YOUR TURN";
    default:
      return currentPrompt.replaceAll("_", " ");
  }
}

export default function Prompt({
  gameState,
  isBotThinking,
}: {
  gameState: GameState;
  isBotThinking: boolean;
}) {
  const { isZh } = useLocale();
  let prompt = "";
  if (isBotThinking) {
    prompt = isZh
      ? `${colorName(gameState.current_color, "zh")} 思考中…`
      : `${colorName(gameState.current_color, "en")} thinking…`;
  } else if (gameState.winning_color) {
    prompt = isZh
      ? `对局结束！${colorName(gameState.winning_color, "zh")} 获胜`
      : `Game Over. ${colorName(gameState.winning_color, "en")} won!`;
  } else if (isPlayersTurn(gameState)) {
    prompt = humanizePrompt(gameState.current_prompt, isZh);
  }
  return <div className="prompt">{prompt}</div>;
}
