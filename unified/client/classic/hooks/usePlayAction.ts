import { createContext, useCallback, useContext } from "react";
import { useParams } from "react-router-dom";

import ACTIONS from "../actions";
import { store } from "../store";
import type { GameAction } from "../utils/api.types";
import { postAction } from "../utils/apiClient";

type SubmitRoomActions = (
  index: number,
  actions: import("../utils/api.types").MoveRequest[],
) => Promise<void>;
export const RoomActions = createContext<SubmitRoomActions | null>(null);

/** Board clicks and toolbar choices must use the same seat and displayed ply. */
export function usePlayAction() {
  const { gameId } = useParams();
  const { state, dispatch } = useContext(store);
  const send = useContext(RoomActions);
  const index = state.gameState?.state_index;

  return useCallback(
    async (action: GameAction) => {
      if (!gameId || index === undefined) return;
      if (send) return send(index, [action]);
      const next = await postAction(gameId, index, action);
      if (action[1] === "PLAY_ROAD_BUILDING") {
        dispatch({ type: ACTIONS.PLAY_ROAD_BUILDING });
      }
      dispatch({ type: ACTIONS.SET_GAME_STATE, data: next });
    },
    [gameId, index, send, dispatch],
  );
}
