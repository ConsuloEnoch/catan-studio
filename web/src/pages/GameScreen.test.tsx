import { StrictMode, useContext, useEffect } from "react";
import ACTIONS from "../actions";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { createTheme, ThemeProvider } from "@mui/material/styles";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { LocaleProvider } from "../i18n";
import { StateProvider, store } from "../store";
import type { GameState } from "../utils/api.types";
import {
  getAnalysis,
  getCoach,
  branchGame,
  getSearch,
  getState,
  getTimeline,
  getWinProbabilities,
  postAction,
  resumeSearch,
  startSearch,
  stopSearch,
} from "../utils/apiClient";
import { makeGameState } from "../test/fixtures";
import GameScreen from "./GameScreen";

const snackbar = vi.hoisted(() => ({
  enqueueSnackbar: vi.fn(),
  closeSnackbar: vi.fn(),
}));

vi.mock("../utils/apiClient", () => ({
  getState: vi.fn(),
  postAction: vi.fn(),
  getAnalysis: vi.fn(),
  getCoach: vi.fn(),
  branchGame: vi.fn(),
  getWinProbabilities: vi.fn().mockResolvedValue(null),
  getTimeline: vi.fn().mockResolvedValue(null),
  startSearch: vi.fn(),
  getSearch: vi.fn(),
  stopSearch: vi.fn(),
  resumeSearch: vi.fn(),
}));
vi.mock("notistack", () => ({
  useSnackbar: () => snackbar,
}));
vi.mock("./ZoomableBoard", () => ({
  default: () => <div data-testid="board">Board</div>,
}));

const theme = createTheme();
const baseState = makeGameState();

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

function StateIndexProbe() {
  const { state } = useContext(store);
  return (
    <output data-testid="state-index">{state.gameState?.state_index}</output>
  );
}

function NavigationProbe() {
  const navigate = useNavigate();
  return (
    <>
      <button onClick={() => navigate("/games/game-456")}>Other game</button>
      <button onClick={() => navigate("/home")}>Home</button>
    </>
  );
}

function renderGameScreen({
  initialEntry = "/games/game-123",
  routePath = "/games/:gameId",
  replayMode = false,
  strictMode = false,
}: {
  initialEntry?: string;
  routePath?: string;
  replayMode?: boolean;
  strictMode?: boolean;
} = {}) {
  const screen = (
    <LocaleProvider initialLocale="en">
      <ThemeProvider theme={theme}>
        <StateProvider>
          <MemoryRouter initialEntries={[initialEntry]}>
            <NavigationProbe />
            <Routes>
              <Route
                path={routePath}
                element={<GameScreen replayMode={replayMode} />}
              />
              <Route path="/replays/:gameId" element={<div>Replay</div>} />
              <Route path="/home" element={<div>Home page</div>} />
            </Routes>
          </MemoryRouter>
          <StateIndexProbe />
        </StateProvider>
      </ThemeProvider>
    </LocaleProvider>
  );
  return render(strictMode ? <StrictMode>{screen}</StrictMode> : screen);
}

const fallbackAnalysis = {
  seat: "BLUE" as const,
  model: "vp-share(T=2.0)",
  fallback: true,
  notice: "No trained model is available; using the vp-share Baseline.",
  forced: false,
  actions: [
    {
      action: "ROLL",
      win_probability: 0.51,
      loss: 0,
      reasons: [{ label: "production", delta: 0.02 }],
    },
    {
      action: "END_TURN",
      win_probability: 0.4,
      loss: 0.11,
      reasons: [{ label: "points", delta: -0.03 }],
    },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  vi.mocked(getCoach).mockResolvedValue({gnn_available:true,version:"v2",notice:null});
  vi.mocked(getAnalysis).mockResolvedValue(fallbackAnalysis);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

test("loads a persisted API state into the real gameplay controls", async () => {
  vi.mocked(getState).mockResolvedValue(baseState);

  renderGameScreen();

  expect(await screen.findByTestId("board")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "ROLL" })).toBeEnabled();
  expect(screen.getAllByTitle("Victory Points").length).toBeGreaterThan(0);
  expect(screen.getByTestId("state-index")).toHaveTextContent("12");
  expect(getState).toHaveBeenCalledWith("game-123", undefined);
  expect(postAction).not.toHaveBeenCalled();
});

test("advances a persisted bot turn and publishes the returned state", async () => {
  const botTurn = makeGameState({ current_color: "RED" });
  const humanTurn: GameState = makeGameState({
    state_index: 13,
    action_records: [
      [["RED", "END_TURN", null], null],
    ] as GameState["action_records"],
  });
  const actionResponse = deferred<GameState>();
  vi.mocked(getState).mockResolvedValue(botTurn);
  vi.mocked(postAction).mockReturnValue(actionResponse.promise);

  renderGameScreen({ strictMode: true });

  expect(await screen.findByTestId("board")).toBeInTheDocument();
  expect(postAction).toHaveBeenCalledWith("game-123", 12);
  expect(postAction).toHaveBeenCalledOnce();

  vi.useFakeTimers();
  await act(async () => {
    actionResponse.resolve(humanTurn);
    await actionResponse.promise;
  });

  await act(async () => {
    await vi.runAllTimersAsync();
  });

  expect(screen.getByTestId("state-index")).toHaveTextContent("13");
  expect(screen.getByRole("button", { name: "ROLL" })).toBeEnabled();
  expect(screen.getByRole("status", {name: "Latest action"})).toHaveTextContent("End Turn");
});

test("waits for the live head after leaving a bot ply in the same replay", async () => {
  const pending = deferred<GameState>();
  vi.mocked(getState).mockReturnValue(pending.promise);
  function HistoricalPosition() {
    const { dispatch } = useContext(store);
    const navigate = useNavigate();
    useEffect(() => {
      dispatch({
        type: ACTIONS.SET_GAME_STATE,
        data: makeGameState({ state_index: 5, current_color: "RED" }),
      });
    }, [dispatch]);
    return <button onClick={() => navigate("/games/game-123")}>Resume</button>;
  }
  render(
    <LocaleProvider initialLocale="en">
      <ThemeProvider theme={theme}>
        <StateProvider>
          <MemoryRouter initialEntries={["/replays/game-123"]}>
            <Routes>
              <Route path="/replays/:gameId" element={<HistoricalPosition />} />
              <Route path="/games/:gameId" element={<GameScreen replayMode={false} />} />
            </Routes>
          </MemoryRouter>
        </StateProvider>
      </ThemeProvider>
    </LocaleProvider>,
  );
  fireEvent.click(screen.getByText("Resume"));
  expect(screen.queryByTestId("board")).toBeNull();
  expect(postAction).not.toHaveBeenCalled();
  await act(async () => pending.resolve(baseState));
  expect(screen.getByRole("button", { name: "ROLL" })).toBeEnabled();
  expect(postAction).not.toHaveBeenCalled();
});

test("does not advance bot state retained from another game", async () => {
  vi.mocked(getState).mockResolvedValue(
    makeGameState({
      current_color: "RED",
      game: {
        id: "other-game",
        vps_to_win: 10,
        discard_limit: 7,
        friendly_robber: false,
      },
    }),
  );

  renderGameScreen();

  expect(await screen.findByRole("alert")).toBeInTheDocument();
  expect(screen.queryByTestId("board")).toBeNull();
  expect(postAction).not.toHaveBeenCalled();
});

test("does not publish a bot response after switching games", async () => {
  const botTurn = makeGameState({ current_color: "RED" });
  const oldGameResponse = makeGameState({ state_index: 13 });
  const newGameState = makeGameState({
    state_index: 21,
    game: {
      id: "game-456",
      vps_to_win: 10,
      discard_limit: 7,
      friendly_robber: false,
    },
  });
  vi.mocked(getState).mockImplementation(async (gameId) =>
    gameId === "game-456" ? newGameState : botTurn,
  );
  vi.mocked(postAction).mockResolvedValue(oldGameResponse);
  vi.useFakeTimers();

  renderGameScreen();
  await act(async () => Promise.resolve());
  expect(postAction).toHaveBeenCalledOnce();

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Other game" }));
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(screen.getByTestId("state-index")).toHaveTextContent("21");

  await act(async () => {
    await vi.runAllTimersAsync();
  });
  expect(screen.getByTestId("state-index")).toHaveTextContent("21");
});

test("does not publish a delayed bot response after leaving the game", async () => {
  vi.mocked(getState).mockResolvedValue(
    makeGameState({ current_color: "RED" }),
  );
  vi.mocked(postAction).mockResolvedValue(makeGameState({ state_index: 13 }));
  vi.useFakeTimers();

  renderGameScreen();
  await act(async () => Promise.resolve());
  expect(postAction).toHaveBeenCalledOnce();

  fireEvent.click(screen.getByRole("button", { name: "Home" }));
  expect(screen.getByText("Home page")).toBeInTheDocument();
  await act(async () => {
    await vi.runAllTimersAsync();
  });

  expect(screen.getByTestId("state-index")).toHaveTextContent("12");
});

test("loads a historical state without advancing bots in replay mode", async () => {
  vi.mocked(getState).mockResolvedValue(makeGameState({ state_index: 7 }));

  renderGameScreen({
    initialEntry: "/games/game-123/states/7",
    routePath: "/games/:gameId/states/:stateIndex",
    replayMode: true,
  });

  expect(await screen.findByTestId("board")).toBeInTheDocument();
  expect(screen.getByTestId("state-index")).toHaveTextContent("7");
  expect(getState).toHaveBeenCalledWith("game-123", "7");
  expect(postAction).not.toHaveBeenCalled();
  expect(
    screen.queryByRole("button", { name: "ROLL" }),
  ).not.toBeInTheDocument();
});

function coachModeSwitch() {
  return screen.getAllByRole("switch", { name: "Coach Mode" })[0];
}

test("defaults live play to Challenge Mode without fetching Analysis", async () => {
  vi.mocked(getState).mockResolvedValue(baseState);

  renderGameScreen();

  expect(
    await screen.findByRole("switch", { name: "Coach Mode" }),
  ).not.toBeChecked();
  expect(screen.queryByText("ROLL 51.0%")).not.toBeInTheDocument();
  expect(getAnalysis).not.toHaveBeenCalled();
  expect(getTimeline).not.toHaveBeenCalled();
  expect(getWinProbabilities).not.toHaveBeenCalled();
  expect(postAction).not.toHaveBeenCalled();
});

test("Coach Mode ranks Actions and Challenge Mode hides them again", async () => {
  vi.mocked(getState).mockResolvedValue(baseState);

  renderGameScreen();
  await screen.findAllByRole("switch", { name: "Coach Mode" });

  fireEvent.click(coachModeSwitch());

  expect(coachModeSwitch()).toBeChecked();
  expect(getWinProbabilities).toHaveBeenCalledWith("game-123", baseState.state_index);
  expect(await screen.findAllByText("Roll")).not.toHaveLength(0);
  expect(screen.getAllByText("51.0%").length).toBeGreaterThan(0);
  expect(screen.getAllByText("End turn").length).toBeGreaterThan(0);
  expect(
    screen.getAllByText(
      "No trained model is available; using the vp-share Baseline.",
    ).length,
  ).toBeGreaterThan(0);
  expect(
    screen.getAllByText("Seat Blue · vp-share(T=2.0)").length,
  ).toBeGreaterThan(0);
  expect(getAnalysis).toHaveBeenCalledWith("game-123", 12);
  expect(postAction).not.toHaveBeenCalled();

  fireEvent.click(coachModeSwitch());

  expect(coachModeSwitch()).not.toBeChecked();
  expect(screen.queryByText("51.0%")).not.toBeInTheDocument();
  expect(window.localStorage.getItem("catan-coach.playMode.game-123")).toBe(
    "challenge",
  );
});

function discardState() {
  return makeGameState({
    current_prompt: "DISCARD",
    current_discard_count: 2,
    player_state: {
      ...baseState.player_state,
      P1_BRICK_IN_HAND: 1,
      P1_ORE_IN_HAND: 1,
    },
    current_playable_actions: [
      ["BLUE", "DISCARD_RESOURCE", "WOOD"],
      ["BLUE", "DISCARD_RESOURCE", "BRICK"],
      ["BLUE", "DISCARD_RESOURCE", "ORE"],
    ],
  });
}

test("the discard dialog lets a human prefill a complete basket and adjust it before submitting", async () => {
  window.localStorage.setItem("catan-coach.playMode.game-123", "coach");
  const current = discardState();
  vi.mocked(getState).mockResolvedValue(current);
  vi.mocked(getAnalysis).mockResolvedValue({
    ...fallbackAnalysis,
    discard_plan: {
      state_index: 12,
      required: 2,
      combinations: 4,
      options: [
        {
          discard: ["WOOD", "WOOD"],
          keep: ["BRICK", "ORE"],
          affords: [],
          win_probability: 0.54,
        },
        {
          discard: ["WOOD", "ORE"],
          keep: ["BRICK", "WOOD"],
          affords: ["road"],
          win_probability: 0.51,
        },
      ],
    },
  });
  renderGameScreen();
  expect((await screen.findAllByText("4 combinations")).length).toBeGreaterThan(
    0,
  );
  expect(startSearch).not.toHaveBeenCalled();
  fireEvent.click(screen.getAllByRole("button", { name: "Plan 2" })[0]);
  fireEvent.click(screen.getByRole("button", { name: "DISCARD" }));
  const modal = within(await screen.findByRole("dialog"));
  const confirm = modal.getByRole("button", { name: "Confirm" });
  expect(confirm).toBeDisabled();
  expect(modal.getByRole("button", { name: "Plan 2" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(modal.getByText(/Enough for a road/)).toBeVisible();
  fireEvent.click(modal.getByRole("button", { name: "Use this plan" }));
  expect(confirm).toBeEnabled();
  expect(postAction).not.toHaveBeenCalled();
  fireEvent.click(modal.getByRole("button", { name: "Discard one less Ore" }));
  expect(confirm).toBeDisabled();
  fireEvent.click(
    modal.getByRole("button", { name: "Discard one more Brick" }),
  );
  vi.mocked(postAction)
    .mockResolvedValueOnce({
      ...current,
      state_index: 13,
      current_discard_count: 1,
    })
    .mockResolvedValueOnce({ ...baseState, state_index: 14 });
  fireEvent.click(confirm);
  await waitFor(() => expect(postAction).toHaveBeenCalledTimes(2));
  expect(postAction).toHaveBeenNthCalledWith(1, "game-123", 12, [
    "BLUE",
    "DISCARD_RESOURCE",
    "WOOD",
  ]);
  expect(postAction).toHaveBeenNthCalledWith(2, "game-123", 13, [
    "BLUE",
    "DISCARD_RESOURCE",
    "BRICK",
  ]);
});

test("challenge discards remain entirely manual", async () => {
  vi.mocked(getState).mockResolvedValue(discardState());
  renderGameScreen();
  fireEvent.click(await screen.findByRole("button", { name: "DISCARD" }));
  expect(screen.queryByText("Coach discard plan")).toBeNull();
  expect(getAnalysis).not.toHaveBeenCalled();
  expect(startSearch).not.toHaveBeenCalled();
  const modal = within(await screen.findByRole("dialog"));
  fireEvent.click(modal.getByRole("button", { name: "Discard one more Ore" }));
  expect(
    modal.getByRole("button", { name: "Discard one more Ore" }),
  ).toBeDisabled();
  fireEvent.click(modal.getByRole("button", { name: "Clear" }));
  expect(
    modal.getByRole("button", { name: "Discard one less Ore" }),
  ).toBeDisabled();
  expect(postAction).not.toHaveBeenCalled();
});

test("interrupted discards refresh the server hand without resubmitting cards", async () => {
  const current = discardState();
  const partial = {
    ...current,
    state_index: 13,
    current_discard_count: 1,
    player_state: { ...current.player_state, P1_WOOD_IN_HAND: 1 },
  };
  vi.mocked(getState).mockResolvedValueOnce(current).mockResolvedValue(partial);
  renderGameScreen();
  fireEvent.click(await screen.findByRole("button", { name: "DISCARD" }));
  const modal = within(await screen.findByRole("dialog"));
  const plus = modal.getByRole("button", { name: "Discard one more Wood" });
  fireEvent.click(plus);
  fireEvent.click(plus);
  vi.mocked(postAction)
    .mockResolvedValueOnce(partial)
    .mockRejectedValueOnce(new Error("409"));
  fireEvent.click(modal.getByRole("button", { name: "Confirm" }));
  await waitFor(() =>
    expect(screen.getByTestId("state-index")).toHaveTextContent("13"),
  );
  expect(postAction).toHaveBeenCalledTimes(2);
  expect(getState).toHaveBeenCalledTimes(2);
});

test("restores Coach Mode for a game after reload", async () => {
  window.localStorage.setItem("catan-coach.playMode.game-123", "coach");
  vi.mocked(getState).mockResolvedValue(baseState);

  renderGameScreen();

  expect(
    await screen.findByRole("switch", { name: "Coach Mode", checked: true }),
  ).toBeChecked();
  expect(await screen.findAllByText("51.0%")).not.toHaveLength(0);
  expect(getAnalysis).toHaveBeenCalledWith("game-123", 12);
});

test("presents a forced Action as forced instead of a choice", async () => {
  window.localStorage.setItem("catan-coach.playMode.game-123", "coach");
  vi.mocked(getState).mockResolvedValue(baseState);
  vi.mocked(getAnalysis).mockResolvedValue({
    ...fallbackAnalysis,
    forced: true,
    actions: [fallbackAnalysis.actions[0]],
  });

  renderGameScreen();

  expect(
    await screen.findAllByText("This move is the only legal one."),
  ).not.toHaveLength(
    0,
  );
});

test("hides the Challenge/Coach toggle in replay", async () => {
  vi.mocked(getState).mockResolvedValue(makeGameState({ state_index: 7 }));

  renderGameScreen({
    initialEntry: "/games/game-123/states/7",
    routePath: "/games/:gameId/states/:stateIndex",
    replayMode: true,
  });

  expect(await screen.findByTestId("board")).toBeInTheDocument();
  expect(
    screen.queryByRole("switch", { name: "Coach Mode" }),
  ).not.toBeInTheDocument();
  expect(getAnalysis).not.toHaveBeenCalled();
});

test("opens a finished game in replay", async () => {
  vi.mocked(getState).mockResolvedValue(
    makeGameState({ winning_color: "BLUE" }),
  );

  renderGameScreen();

  expect(await screen.findByText("Replay")).toBeInTheDocument();
  expect(postAction).not.toHaveBeenCalled();
});

const searching = {
  job_id: "job-1",
  running: true,
  state_index: 12,
  source: "immediate" as const,
  seat: "BLUE" as const,
  model: "gbdt",
  fallback: false,
  notice: null,
  forced: false,
  simulations: 0,
  nodes: 0,
  elapsed: 0,
  horizon: 1,
  uncertainty: 0,
  lines: [
    {
      action: "ROLL",
      win_probability: 0.51,
      loss: 0,
      visits: 0,
      reasons: [],
    },
  ],
};

async function enableCoach() {
  vi.mocked(getState).mockResolvedValue(baseState);
  renderGameScreen();
  await screen.findAllByRole("switch", { name: "Coach Mode" });
  fireEvent.click(coachModeSwitch());
}

test("search keeps digging without blocking Actions", async () => {
  vi.mocked(startSearch).mockResolvedValue(searching);
  vi.mocked(getSearch).mockResolvedValue({
    ...searching,
    running: false,
    source: "search",
    simulations: 4,
    nodes: 12,
    elapsed: 0.4,
    horizon: 2.5,
    uncertainty: 0.02,
    lines: [
      {
        action: "ROLL",
        win_probability: 0.62,
        loss: 0,
        visits: 4,
        reasons: [],
      },
    ],
  });

  await enableCoach();

  expect(await screen.findAllByText(/4 simulations/)).not.toHaveLength(0);
  expect(screen.getAllByText(/3 plies ahead/).length).toBeGreaterThan(0);
  expect(screen.getAllByText("62.0%").length).toBeGreaterThan(0);
  expect(screen.queryByText(/depth/i)).not.toBeInTheDocument();
  expect(
    screen.queryByRole("radio", { name: "5 seconds" }),
  ).not.toBeInTheDocument();
  expect(screen.getByTestId("board")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "ROLL" })).toBeEnabled();
  expect(postAction).not.toHaveBeenCalled();
  expect(startSearch).toHaveBeenCalledWith(
    "game-123",
    expect.objectContaining({ mode: "continuous", state_index: 12 }),
  );
});

test("stopping a continuous search keeps the latest ranking", async () => {
  vi.mocked(startSearch).mockResolvedValue({
    ...searching,
    source: "search",
    simulations: 3,
    nodes: 9,
    elapsed: 1,
    horizon: 2,
  });
  vi.mocked(getSearch).mockResolvedValue({ ...searching, running: true });

  await enableCoach();
  expect(await screen.findAllByText(/3 simulations/)).not.toHaveLength(0);

  fireEvent.click(screen.getAllByRole("button", { name: "Stop" })[0]);

  expect(stopSearch).toHaveBeenCalledWith("game-123", "job-1");
  expect(screen.getAllByText(/3 simulations/).length).toBeGreaterThan(0);
  expect(screen.getAllByText("51.0%").length).toBeGreaterThan(0);
  expect(
    screen.queryByRole("button", { name: "Stop" }),
  ).not.toBeInTheDocument();
  expect(
    screen.getAllByRole("button", { name: "Resume" }).length,
  ).toBeGreaterThan(0);

  vi.mocked(resumeSearch).mockResolvedValue({
    ...searching,
    source: "search",
    simulations: 5,
    nodes: 12,
    elapsed: 1.4,
    horizon: 2,
    running: true,
  });
  fireEvent.click(screen.getAllByRole("button", { name: "Resume" })[0]);

  await waitFor(() => {
    expect(resumeSearch).toHaveBeenCalledWith("game-123", "job-1");
  });
  expect(
    screen.getAllByRole("button", { name: "Stop" }).length,
  ).toBeGreaterThan(0);
  expect(
    screen.queryByRole("button", { name: "Resume" }),
  ).not.toBeInTheDocument();
});

test("opening settlement disables search and locks heuristic order", async () => {
  const openingState: typeof baseState = {
    ...baseState,
    state_index: 6,
    is_initial_build_phase: true,
    current_prompt: "BUILD_INITIAL_SETTLEMENT",
    current_playable_actions: [
      ["RED", "BUILD_SETTLEMENT", 44],
      ["RED", "BUILD_SETTLEMENT", 22],
    ],
  };
  vi.mocked(getState).mockResolvedValue(openingState);
  vi.mocked(getWinProbabilities).mockResolvedValue({
    state_index: 6,
    model: "production-features",
    fallback: false,
    notice: null,
    win_probabilities: { RED: 0.25, BLUE: 0.25, WHITE: 0.25, ORANGE: 0.25 },
    deltas: { RED: 0, BLUE: 0, WHITE: 0, ORANGE: 0 },
    seats: [],
    is_opening_settlement: true,
    opening_nodes: [
      {
        rank: 1,
        node_id: 22,
        action: "BUILD_SETTLEMENT 22",
        summary: "9 brick · 6 sheep · 3 wheat",
        win_probability: 0.25,
        loss: 0.07,
        pips: 11,
        resources: ["BRICK", "SHEEP", "WHEAT"],
        port: null,
      },
      {
        rank: 2,
        node_id: 44,
        action: "BUILD_SETTLEMENT 44",
        summary: "10 sheep",
        win_probability: 0.32,
        loss: 0,
        pips: 3,
        resources: ["SHEEP"],
        port: null,
      },
    ],
  });
  vi.mocked(getAnalysis).mockResolvedValue({
    seat: "RED",
    model: "production-features",
    fallback: false,
    notice: null,
    forced: false,
    actions: [
      { action: "BUILD_SETTLEMENT 22", win_probability: 0.25, loss: 0.07, reasons: [] },
      { action: "BUILD_SETTLEMENT 44", win_probability: 0.32, loss: 0, reasons: [] },
    ],
  });

  renderGameScreen();
  await screen.findAllByRole("switch", { name: "Coach Mode" });
  fireEvent.click(coachModeSwitch());

  expect(await screen.findAllByText("Opening heuristic ranking")).not.toHaveLength(0);
  expect(startSearch).not.toHaveBeenCalled();
  const items = screen.getAllByRole("listitem");
  expect(items[0]).toHaveTextContent("11 pips");
  expect(screen.queryByText(/pts behind best/)).not.toBeInTheDocument();
});

test("a human Action cancels the search for the previous Position", async () => {
  vi.mocked(startSearch).mockResolvedValue(searching);
  vi.mocked(getSearch).mockResolvedValue({ ...searching, running: false });
  vi.mocked(postAction).mockResolvedValue(makeGameState({ state_index: 13 }));

  await enableCoach();
  await waitFor(() => {
    expect(startSearch).toHaveBeenCalledWith(
      "game-123",
      expect.objectContaining({ mode: "continuous", state_index: 12 }),
    );
  });

  fireEvent.click(screen.getByRole("button", { name: "ROLL" }));

  await waitFor(() => {
    expect(postAction).toHaveBeenCalledWith("game-123", 12, ["BLUE", "ROLL", null]);
    expect(getWinProbabilities).toHaveBeenCalledWith("game-123", 13);
    expect(stopSearch).toHaveBeenCalledWith("game-123", "job-1", {
      cancel: true,
    });
    expect(startSearch).toHaveBeenCalledWith(
      "game-123",
      expect.objectContaining({ mode: "continuous", state_index: 13 }),
    );
  });
  expect(screen.getByTestId("board")).toBeInTheDocument();
});

test("leaving Coach Mode cancels an active search", async () => {
  vi.mocked(startSearch).mockResolvedValue(searching);
  vi.mocked(getSearch).mockResolvedValue({ ...searching, running: false });

  await enableCoach();
  await waitFor(() => expect(startSearch).toHaveBeenCalled());

  fireEvent.click(coachModeSwitch());

  await waitFor(() =>
    expect(stopSearch).toHaveBeenCalledWith("game-123", "job-1", {
      cancel: true,
    }),
  );
  expect(screen.queryByText("ROLL 51.0%")).not.toBeInTheDocument();
  expect(coachModeSwitch()).not.toBeChecked();
  expect(screen.getByTestId("board")).toBeInTheDocument();
});

test("Presentation Delay stays a visual pause while search keeps digging", async () => {
  await enableCoach();
  const delay = screen.getAllByLabelText("Presentation Delay")[0];
  fireEvent.change(delay, { target: { value: "800" } });
  expect(window.localStorage.getItem("catan-coach.presentationDelayMs")).toBe(
    "800",
  );

  expect(
    screen.queryByRole("radio", { name: "5 seconds" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Start this budget" }),
  ).not.toBeInTheDocument();
  await waitFor(() =>
    expect(startSearch).toHaveBeenCalledWith(
      "game-123",
      expect.objectContaining({ mode: "continuous" }),
    ),
  );
});

test("switching analysis cancels stale work, keeps the opponent and shows all winning lines", async () => {
  const position = makeGameState({
    colors: ["RED", "BLUE", "WHITE", "ORANGE"],
    bot_colors: ["RED", "WHITE", "ORANGE"],
    gnn_supported: true,
  });
  vi.mocked(getState).mockResolvedValue(position);
  window.localStorage.setItem("catan-coach.playMode.game-123", "coach");
  const old = deferred<typeof fallbackAnalysis>();
  vi.mocked(getAnalysis).mockImplementationOnce(() => old.promise);
  const win = "MARITIME_TRADE ('SHEEP', 'SHEEP', None, None, 'BRICK')";
  vi.mocked(startSearch)
    .mockResolvedValueOnce({ ...searching, running: false })
    .mockResolvedValueOnce({
      ...searching,
      job_id: "new",
      strategy: "gnn",
      running: false,
      lines: [
        {
          action: win,
          winning_line: [win, "BUILD_ROAD (29, 30)"],
          win_probability: 1,
          loss: 0,
          reasons: [],
          visits: 0,
        },
        {
          action: "BUILD_CITY 25",
          winning_line: ["BUILD_CITY 25"],
          win_probability: 1,
          loss: 0,
          reasons: [],
          visits: 0,
        },
      ],
    });
  renderGameScreen();
  await waitFor(() => expect(startSearch).toHaveBeenCalledTimes(1));
  fireEvent.click(
    (await screen.findAllByRole("button", { name: "GNN preview" }))[0],
  );
  await waitFor(() =>
    expect(startSearch).toHaveBeenCalledWith(
      "game-123",
      expect.objectContaining({ strategy: "gnn", state_index: 12 }),
    ),
  );
  expect(getAnalysis).toHaveBeenCalledWith("game-123", 12, "gnn");
  expect(stopSearch).toHaveBeenCalledWith("game-123", "job-1", {
    cancel: true,
  });
  await act(async () => old.resolve(fallbackAnalysis));
  const panel = within(
    screen.getAllByRole("region", { name: "Live Analysis" })[0],
  );
  expect(panel.getAllByText("Verified win this turn")).toHaveLength(2);
  expect(panel.getByText(/Road 29–30/)).toBeInTheDocument();
  expect(screen.queryByText("40.0%")).not.toBeInTheDocument();
  expect(postAction).not.toHaveBeenCalled();
});

test("coach hides the action menu and skips analysis on a bot turn", async () => {
  window.localStorage.setItem("catan-coach.playMode.game-123", "coach");
  vi.mocked(getState).mockResolvedValue(
    makeGameState({ current_color: "RED", current_playable_actions: [] }),
  );
  vi.mocked(postAction).mockImplementationOnce(() => new Promise(() => {}));
  renderGameScreen();
  expect(
    await screen.findAllByText(/Only public information/),
  ).not.toHaveLength(0);
  expect(getAnalysis).not.toHaveBeenCalled();
  expect(startSearch).not.toHaveBeenCalled();
  expect(postAction).toHaveBeenCalledTimes(1);
});

test("a missing opponent version offers an explicit stable branch, not another bot tick", async () => {
  vi.mocked(getState).mockResolvedValue(
    makeGameState({ current_color: "RED" }),
  );
  vi.mocked(postAction).mockResolvedValueOnce(
    makeGameState({ current_color: "RED", version_available: false }),
  );
  vi.mocked(branchGame).mockImplementationOnce(() => new Promise(() => {}));
  renderGameScreen();
  fireEvent.click(
    await screen.findByRole("button", { name: "Branch with stable model" }),
  );
  expect(branchGame).toHaveBeenCalledWith("game-123", 12, true);
  expect(postAction).toHaveBeenCalledTimes(1);
});

test("a stale installed GNN fails visibly and can be switched back to stable", async () => {
  const position = makeGameState({
    colors: ["RED", "BLUE", "WHITE", "ORANGE"],
    bot_colors: ["RED", "WHITE", "ORANGE"],
    gnn_supported: true,
  });
  vi.mocked(getState).mockResolvedValue(position);
  window.localStorage.setItem("catan-coach.playMode.game-123", "coach");
  vi.mocked(startSearch).mockRejectedValue(new Error("policy not found"));
  vi.mocked(getAnalysis).mockImplementation(async (_, __, strategy) => {
    if (strategy === "gnn") throw new Error("policy not found");
    return fallbackAnalysis;
  });
  renderGameScreen();
  const picker = (
    await screen.findAllByRole("button", { name: "GNN preview" })
  )[0];
  await waitFor(() => expect(picker).toBeEnabled());
  fireEvent.click(picker);
  expect(
    await screen.findAllByText(/GNN analysis unavailable/),
  ).not.toHaveLength(0);
  fireEvent.click(screen.getAllByRole("button", { name: "Stable" })[0]);
  expect(await screen.findAllByText("Roll")).not.toHaveLength(0);
  expect(postAction).not.toHaveBeenCalled();
});
