import axios from "axios";

import { API_URL } from "../configuration";
import type {
  BlunderReport,
  CoachInfo,
  CoachStrategy,
  Color,
  GameAction,
  GameState,
  GameTimelineResponse,
  LiveAnalysis,
  PositionLines,
  ReportInfo,
  ReviewIndex,
  SearchSnapshot,
  WinProbabilitiesResponse,
} from "./api.types";

/** A registry key, e.g. "CATANATRON" or "AB". The server decides what exists. */
export type PlayerKey = string;

/** One settable parameter, as published by GET /api/players. */
export type PlayerParam = {
  name: string;
  type: "int" | "float" | "str" | "bool";
  default: number | string | boolean | null;
  /** Only present when the param declares a fixed set of values. */
  choices?: Array<string | number>;
  min?: number;
  max?: number;
  help: string;
};

export type PlayerEntry = {
  key: PlayerKey;
  name: string;
  description: string;
  is_bot: boolean;
  source: string;
  params: PlayerParam[];
};

export interface PlayerSpec {
  key: PlayerKey;
  params: Record<string, number | string | boolean | null>;
}

export type MapTemplate = "BASE" | "MINI" | "TOURNAMENT";
export type StateIndex = number | `${number}` | "latest";

export interface SavedGame {
  game_id: string;
  players: PlayerKey[];
  gnn_seats?: boolean[];
  state_index: number;
  status: "in_progress" | "finished";
  winning_color: Color | null;
  version?: string | null;
  version_available?: boolean;
  human_color?: Color | null;
  turn_count?: number;
  vps?: Partial<Record<Color, number>>;
  colors?: Color[];
  vps_to_win?: number;
}

type CreateGameOptions = {
  players: PlayerSpec[];
  mapTemplate: MapTemplate;
  vpsToWin: number;
  discardLimit: number;
  friendlyRobber: boolean;
};

/** The players this server can seat. Replaces a hardcoded list in the UI. */
export async function getPlayers(): Promise<PlayerEntry[]> {
  const response = await axios.get<PlayerEntry[]>(API_URL + "/api/players");
  return response.data;
}

export async function getCoach(): Promise<CoachInfo> {
  return (await axios.get<CoachInfo>(API_URL + "/api/coach")).data;
}

export async function getGames(details = false): Promise<SavedGame[]> {
  const response = details
    ? await axios.get<SavedGame[]>(API_URL + "/api/games", {
        params: { details: "1" },
      })
    : await axios.get<SavedGame[]>(API_URL + "/api/games");
  return response.data;
}

export async function deleteGame(gameId: string): Promise<void> {
  await axios.delete(`${API_URL}/api/games/${gameId}`);
}

export async function branchGame(
  gameId: string,
  stateIndex: number,
  stable = false,
): Promise<{ game_id: string; state_index: number }> {
  const response = await axios.post<{ game_id: string; state_index: number }>(
    `${API_URL}/api/games/${gameId}/branch`,
    { state_index: stateIndex, ...(stable && { stable: true }) },
  );
  return response.data;
}

export async function getWinProbabilities(
  gameId: string,
  stateIndex?: number,
): Promise<WinProbabilitiesResponse> {
  const response = await axios.get<WinProbabilitiesResponse>(
    `${API_URL}/api/games/${gameId}/win-probabilities`,
    {
      params:
        stateIndex !== undefined ? { state_index: stateIndex } : undefined,
    },
  );
  return response.data;
}

export async function getTimeline(
  gameId: string,
): Promise<GameTimelineResponse> {
  const response = await axios.get<GameTimelineResponse>(
    `${API_URL}/api/games/${gameId}/timeline`,
  );
  return response.data;
}

export async function createGame({
  players,
  mapTemplate,
  vpsToWin,
  discardLimit,
  friendlyRobber,
}: CreateGameOptions) {
  const response = await axios.post(API_URL + "/api/games", {
    players,
    map_template: mapTemplate,
    vps_to_win: vpsToWin,
    discard_limit: discardLimit,
    friendly_robber: friendlyRobber,
  });
  return response.data.game_id;
}

export async function getState(
  gameId: string,
  stateIndex: StateIndex = "latest",
): Promise<GameState> {
  const response = await axios.get(
    `${API_URL}/api/games/${gameId}/states/${stateIndex}`,
  );
  return response.data;
}

export async function getReview(gameId: string): Promise<BlunderReport> {
  const response = await axios.get<BlunderReport>(
    `${API_URL}/api/games/${gameId}/review`,
  );
  return response.data;
}

export async function listReviews(gameId: string): Promise<ReviewIndex> {
  return (
    await axios.get<ReviewIndex>(`${API_URL}/api/games/${gameId}/reviews`)
  ).data;
}

export async function requestDeepReview(
  gameId: string,
  reportId?: string,
): Promise<ReportInfo> {
  const endpoint = reportId ? `${encodeURIComponent(reportId)}/resume` : "deep";
  return (
    await axios.post<ReportInfo>(
      `${API_URL}/api/games/${gameId}/reviews/${endpoint}`,
      {},
    )
  ).data;
}

export async function getDeepReview(
  gameId: string,
  reportId: string,
): Promise<BlunderReport & ReportInfo> {
  return (
    await axios.get<BlunderReport & ReportInfo>(
      `${API_URL}/api/games/${gameId}/reviews/${encodeURIComponent(reportId)}`,
    )
  ).data;
}

export async function getPositionLines(
  gameId: string,
  stateIndex: number,
  strategy: CoachStrategy = "stable",
): Promise<PositionLines> {
  const response = await axios.get<PositionLines>(
    `${API_URL}/api/games/${gameId}/states/${stateIndex}/analysis${strategy === "gnn" ? "?strategy=gnn" : ""}`,
  );
  return response.data;
}

export async function getAnalysis(
  gameId: string,
  stateIndex: number,
  strategy: CoachStrategy = "stable",
): Promise<LiveAnalysis> {
  const response = await axios.get<LiveAnalysis>(
    `${API_URL}/api/games/${gameId}/analysis`,
    {
      params: {
        state_index: stateIndex,
        ...(strategy === "gnn" && { strategy }),
      },
    },
  );
  return response.data;
}

export async function startSearch(
  gameId: string,
  budget: {
    mode: "immediate" | "timed" | "continuous";
    strategy?: CoachStrategy;
    seconds?: number;
    state_index: number;
  },
): Promise<SearchSnapshot> {
  const response = await axios.post<SearchSnapshot>(
    `${API_URL}/api/games/${gameId}/search`,
    budget,
  );
  return response.data;
}

export async function getSearch(gameId: string): Promise<SearchSnapshot> {
  const response = await axios.get<SearchSnapshot>(
    `${API_URL}/api/games/${gameId}/search`,
  );
  return response.data;
}

export async function stopSearch(
  gameId: string,
  jobId: string,
  options?: { cancel?: boolean },
): Promise<SearchSnapshot> {
  const response = await axios.delete<SearchSnapshot>(
    `${API_URL}/api/games/${gameId}/search`,
    {
      params: {
        job: jobId,
        ...(options?.cancel ? { cancel: "1" } : {}),
      },
    },
  );
  return response.data;
}

export async function resumeSearch(
  gameId: string,
  jobId: string,
): Promise<SearchSnapshot> {
  const response = await axios.post<SearchSnapshot>(
    `${API_URL}/api/games/${gameId}/search/resume`,
    null,
    { params: { job: jobId } },
  );
  return response.data;
}

/** The server only accepts a bot tick or a human choice at the displayed ply. */
export async function postAction(
  gameId: string,
  stateIndex: number,
  action?: GameAction,
) {
  try {
    const response = await axios.post<GameState>(
      `${API_URL}/api/games/${gameId}/actions`,
      action,
      { params: { state_index: stateIndex } },
    );
    return response.data;
  } catch (error) {
    // A version can go missing after the page was loaded. Refresh the head
    // without retrying the action or substituting another model.
    const failure = (
      error as { response?: { status: number; data?: { error?: string } } }
    )?.response;
    if (
      failure?.status === 409 &&
      failure.data?.error === "version_unavailable"
    ) {
      const head = await getState(gameId);
      return { ...head, version_available: false };
    }
    throw error;
  }
}
