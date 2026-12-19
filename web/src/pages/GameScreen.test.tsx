import { StrictMode, useContext, useEffect } from "react";
import ACTIONS from "../actions";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { createTheme, ThemeProvider } from "@mui/material/styles";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { LocaleProvider } from "../i18n";
import { StateProvider, store } from "../store";
import type { GameState } from "../utils/api.types";
import {
  getAnalysis,
  getSearch,
  getState,
  getTimeline,
  getWinProbabilities,
  postAction,
  resumeSearch,
  startSearch,
  stopSearch,
} from "../utils/apiClient";
import { dispatchSnackbar } from "../components/Snackbar";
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
  getWinProbabilities: vi.fn().mockResolvedValue(null),
  getTimeline: vi.fn().mockResolvedValue(null),
  startSearch: vi.fn(),
  getSearch: vi.fn(),
  stopSearch: vi.fn(),
  resumeSearch: vi.fn(),
}));
vi.mock("../components/Snackbar", () => ({
  dispatchSnackbar: vi.fn(),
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
  expect(dispatchSnackbar).toHaveBeenCalledOnce();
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
