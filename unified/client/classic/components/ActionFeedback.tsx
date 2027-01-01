import { createContext, useContext, useState, type ReactNode } from "react";
import type { Card, Color, GameState } from "../utils/api.types";
import { RESOURCE_ORDER } from "../utils/resources";
import { getHumanColor, isPlayersTurn, playerKey } from "../utils/stateUtils";
import { ClockScope } from "@table/Clock";
import { HandFeedback } from "./HandFeedback";

const cards: Card[] = [
  ...RESOURCE_ORDER,
  "KNIGHT",
  "ROAD_BUILDING",
  "MONOPOLY",
  "YEAR_OF_PLENTY",
  "VICTORY_POINT",
];

export function actionCue(before: GameState, game: GameState) {
  const records = game.action_records;
  const [action, result] = records[records.length - 1] ?? [];
  if (!action || game.game.id !== before.game.id || game.state_index <= before.state_index)
    return null;

  const dice = action[1] === "ROLL" && Array.isArray(result) ? result : null;
  const viewer = getHumanColor(game);
  const hand: Partial<Record<Card, number>> = {};
  // Only compare like-for-like steps. A skip, refresh or lost poll must never
  // attribute a whole turn's changes to its final move.
  const count = game.state_index - before.state_index;
  const comparable =
    count === 1 ||
    ((action[1] === "DISCARD_RESOURCE" || action[1] === "MARITIME_TRADE") &&
      records.slice(-count).every(([[seat, type]]) => seat === action[0] && type === action[1]));
  const seats = game.colors.map((color) => {
    const key = playerKey(game, color);
    const delta = (suffix: string) => {
      const field = key + "_" + suffix;
      const a = before.player_state[field],
        b = game.player_state[field];
      return comparable && typeof a === "number" && typeof b === "number" ? b - a : 0;
    };
    const gained = (flag: string) =>
      comparable && !!game.player_state[key + "_" + flag] && !before.player_state[key + "_" + flag];
    if (viewer === color) {
      for (const card of cards) {
        const value = delta(card + "_IN_HAND");
        if (value) hand[card] = value;
      }
    }
    return {
      color,
      points: delta("VICTORY_POINTS"),
      road: gained("HAS_ROAD"),
      lostRoad:
        comparable &&
        !!before.player_state[key + "_HAS_ROAD"] &&
        !game.player_state[key + "_HAS_ROAD"],
      army: gained("HAS_ARMY"),
      resources:
        color === viewer
          ? RESOURCE_ORDER.reduce((sum, r) => sum + (hand[r] ?? 0), 0)
          : delta("NUM_RESOURCES_IN_HAND"),
    };
  });
  return {
    action,
    victim: action[1] === "MOVE_ROBBER" ? (action[2][1] as Color | undefined) : undefined,
    dice,
    total: dice && dice[0] + dice[1],
    index: game.state_index,
    hand,
    seats,
    viewer,
    comparable,
    yourTurn: isPlayersTurn(game) && !game.winning_color && !isPlayersTurn(before),
  };
}

export type Cue = NonNullable<ReturnType<typeof actionCue>> & {
  origins?: Partial<Record<Card, string>>;
  pirate?: boolean;
};
// Shipping, maritime raids and scenario actions are presentation events.
// They must not become made-up classic actions in the game log.
export type VisualCue = Omit<Cue, "action"> & { action: readonly [Color, string, ...unknown[]] };
const Feedback = createContext<Cue | null>(null);
export const useActionCue = () => useContext(Feedback);

export function ActionFeedback({ game, children }: { game: GameState; children: ReactNode }) {
  // Keep a cue stable through heartbeat, language or menu changes. Mounting
  // directly on an in-progress game never animates the whole history.
  const [last, setLast] = useState<{ game: GameState; cue: Cue | null }>({
    game,
    cue: null,
  });
  if (last.game !== game) {
    setLast({ game, cue: actionCue(last.game, game) });
  }
  return (
    <Feedback.Provider value={last.cue}>
      <ClockScope value={game.clock}>
        <HandFeedback game={game} cue={last.cue}>
          {children}
        </HandFeedback>
      </ClockScope>
    </Feedback.Provider>
  );
}
