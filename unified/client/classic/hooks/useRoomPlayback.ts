import { deferVisual, cancelVisual } from "virtual:studio-gesture";
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import ACTIONS from "../actions";
import { store } from "../store";
import type { GameState } from "../utils/api.types";
import { replayBoard } from "../utils/replayBoard";
import type { Room } from "../utils/rooms";

import { alignClock } from "@table/Clock";
const speedKey = "catan-studio.roomPace";
export type RoomPace = "normal" | "fast" | "instant";

// Rebuild only public pieces. Hand counts come from the server's projection for
// this seat, never from guessing a payout, a discard or the contents of a deck.
export function roomSequence(game: GameState, frames: Room["frames"] = [], after = 0) {
  const sequence: GameState[] = [];
  for (const frame of frames) {
    const ply = frame.state_index;
    if (ply <= after) continue;
    const action = game.action_records[ply - 1]?.[0];
    const following = game.action_records[ply]?.[0];
    if (!action || !following) continue;
    if (action[1] === "DISCARD_RESOURCE" && following[1] === action[1] && following[0] === action[0])
      continue;
    sequence.push({
      ...replayBoard(game, ply),
      ...frame,
      current_player_index: game.colors.indexOf(frame.current_color),
      final_scores: undefined,
      clock: null,
    });
  }
  sequence.push(game);
  return sequence;
}

function holdTime(game: GameState) {
  const type = game.action_records[game.state_index - 1]?.[0][1];
  if (type === "ROLL" || type === "MOVE_ROBBER" || type?.startsWith("PLAY_")) return 1650;
  if (type === "END_TURN") return 1550;
  return 1150;
}

export function useRoomPlayback() {
  const { dispatch, state } = useContext(store);
  const [pace, setPace] = useState<RoomPace>(() => {
    const value = localStorage.getItem(speedKey);
    return value === "fast" || value === "instant" ? value : "normal";
  });
  const speed = useRef(pace);
  const latest = useRef<GameState | null>(null);
  const queue = useRef<GameState[]>([]);
  const timer = useRef<number | undefined>(undefined);
  const holdUntil = useRef(0);

  const clear = useCallback(() => {
    cancelVisual(timer);
    window.clearTimeout(timer.current);
    timer.current = undefined;
    queue.current = [];
    holdUntil.current = 0;
  }, []);

  const skip = useCallback(() => {
    clear();
    if (latest.current) dispatch({ type: ACTIONS.SET_GAME_STATE, data: latest.current });
  }, [clear, dispatch]);

  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden && queue.current.length) skip();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clear();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [clear, skip]);

  const present = useCallback(
    (next: Room, initial: boolean) => {
      const game = next.state;
      if (!game) return;
      alignClock(game.clock);
      const previous = latest.current;
      latest.current = game;
      // Rejoining or catching up after a missed revision must not play old moves.
      if (
        initial ||
        document.hidden ||
        speed.current === "instant" ||
        (previous && previous.state_index >= game.state_index) ||
        (previous && (next.frames?.[0]?.state_index ?? game.state_index) > previous.state_index + 1)
      ) {
        skip();
        return;
      }

      // A batch of discards is one decision. Collapse consecutive notifications
      // even when they reach observers in several polls.
      const last = queue.current[queue.current.length - 1];
      if (
        last?.current_prompt === "DISCARD" &&
        last.action_records[last.state_index - 1]?.[0][0] ===
          game.action_records[last.state_index]?.[0][0] &&
        last.action_records[last.state_index - 1]?.[0][1] === "DISCARD_RESOURCE"
      )
        queue.current.pop();
      queue.current.push(...roomSequence(game, next.frames, previous?.state_index));
      if (timer.current !== undefined) return;
      const advance = () => {
        if (deferVisual(timer, skip)) {
          timer.current = undefined;
          return;
        }
        const step = queue.current.shift();
        if (!step) return;
        dispatch({ type: ACTIONS.SET_GAME_STATE, data: step });
        // Pace rapid remote moves too, without adding latency to our own clicks.
        const delay = holdTime(step) / (speed.current === "fast" ? 2 : 1);
        holdUntil.current = step.current_color === step.viewer_color ? 0 : Date.now() + delay;
        timer.current = queue.current.length ? window.setTimeout(advance, delay) : undefined;
      };
      const wait = holdUntil.current - Date.now();
      if (wait > 0) timer.current = window.setTimeout(advance, wait);
      else advance();
    },
    [dispatch, skip],
  );

  const changePace = (next: RoomPace) => {
    speed.current = next;
    localStorage.setItem(speedKey, next);
    setPace(next);
    if (next === "instant" && queue.current.length) skip();
  };

  return { game: state.gameState, present, skip, pace, changePace };
}
