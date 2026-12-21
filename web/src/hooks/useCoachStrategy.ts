import { useEffect, useState } from "react";

import type { CoachInfo, CoachStrategy, GameState } from "../utils/api.types";
import { getCoach } from "../utils/apiClient";

export function useCoachInfo(enabled = true) {
  const [info, setInfo] = useState<CoachInfo | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    getCoach()
      .then((result) => {
        if (active) setInfo(result);
      })
      .catch(() => {
        if (active)
          setInfo({ gnn_available: false, version: "", notice: null });
      });
    return () => {
      active = false;
    };
  }, [enabled]);
  return info;
}

export function supportsGnn(state: GameState | null) {
  return Boolean(
    state &&
    state.colors.length === 4 &&
    state.game.vps_to_win === 10 &&
    state.game.discard_limit === 7 &&
    !state.game.friendly_robber &&
    (state.gnn_supported ??
      state.tiles.filter(
        ({ tile }) => tile.type === "RESOURCE_TILE" || tile.type === "DESERT",
      ).length === 19),
  );
}

// Live and replay analysis share this preference. It never touches the opponents.
export function useCoachStrategy(
  gameId: string | undefined,
  available: boolean,
) {
  const key = `catan-coach.analysisStrategy.${gameId}`;
  const [selection, setSelection] = useState<{
    key: string;
    value: CoachStrategy;
  }>();
  const saved =
    selection?.key === key ? selection.value : window.localStorage.getItem(key);
  const strategy: CoachStrategy =
    available && saved === "gnn" ? "gnn" : "stable";
  function select(value: CoachStrategy) {
    if (value === "gnn" && !available) return;
    window.localStorage.setItem(key, value);
    setSelection({ key, value });
  }
  return { strategy, select };
}
