import type { Color, GameState } from "./api.types";

/**
 * Check if it's a human player's turn
 * @param gameState
 * @returns True if a human player needs to play
 */
export function isPlayersTurn(gameState: GameState): boolean {
  if (gameState.viewer_color) {
    return (
      !gameState.winning_color &&
      gameState.viewer_color === gameState.current_color
    );
  }
  return !gameState.bot_colors.includes(gameState.current_color);
}

export function playerKey(gameState: GameState, color: Color): string {
  return `P${gameState.colors.indexOf(color)}`;
}

export function getHumanColor(gameState: GameState): Color {
  if (gameState.viewer_color) return gameState.viewer_color;
  return gameState.colors.find(
    (color) => !gameState.bot_colors.includes(color),
  ) as Color;
}
