import { useContext } from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { LocaleProvider } from "../i18n";
import { StateProvider, store } from "../store";
import { makeGameState } from "../test/fixtures";
import {
  getPositionLines,
  listReviews,
  getDeepReview,
  requestDeepReview,
  getTimeline,
  branchGame,
  getReview,
  getState,
  startSearch,
  stopSearch,
} from "../utils/apiClient";
import type { PositionLines as PositionLinesReport } from "../utils/api.types";
import type { BlunderReport } from "../utils/api.types";
import ReplayScreen from "./ReplayScreen";

vi.mock("../utils/apiClient", () => ({
  getState: vi.fn(),
  getReview: vi.fn(),
  listReviews: vi.fn(),
  getDeepReview: vi.fn(),
  requestDeepReview: vi.fn(),
  getPositionLines: vi.fn(),
  getTimeline: vi.fn().mockResolvedValue(null),
  branchGame: vi.fn().mockResolvedValue({ game_id: "fork-1", state_index: 0 }),
  startSearch: vi.fn(),
  getSearch: vi.fn(),
  stopSearch: vi.fn(),
  resumeSearch: vi.fn(),
}));
vi.mock("./ZoomableBoard", () => ({
  default: ({ highlight }: { highlight?: { nodeId: number | null } }) => (
    <div data-testid="board">{highlight?.nodeId ?? "board"}</div>
  ),
}));
vi.mock("../components/LeftDrawer", () => ({
  default: () => <div>Players</div>,
}));
vi.mock("../components/RightDrawer", () => ({
  default: ({ children }: { children: React.ReactNode }) => (
    <aside>{children}</aside>
  ),
}));
function StateIndexProbe() {
  const { state } = useContext(store);
  return (
    <output data-testid="state-index">{state.gameState?.state_index}</output>
  );
}

function renderReplayScreen() {
  return render(
    <LocaleProvider initialLocale="en">
      <StateProvider>
        <MemoryRouter initialEntries={["/replays/game-123"]}>
          <Routes>
            <Route path="/replays/:gameId" element={<ReplayScreen />} />
          </Routes>
        </MemoryRouter>
        <StateIndexProbe />
      </StateProvider>
    </LocaleProvider>,
  );
}

const openingLines: PositionLinesReport = {
  seat: "RED",
  model: "vp-share(T=2.0)",
  fallback: true,
  notice:
    "These Actions tie on Win Probability. Listed by the hexes they touch.",
  forced: false,
  ordering: "tiles",
  win_probability: 0.333,
  played: "BUILD_SETTLEMENT 3",
  lines: [
    {
      action: "BUILD_SETTLEMENT 12",
      summary: "6 wheat · 9 wood · 5 ore, then road toward 8 brick",
      win_probability: 0.333,
      loss: 0,
      reasons: [],
    },
    {
      action: "BUILD_SETTLEMENT 3",
      summary: "2 wood · 11 brick, then road toward 4 sheep",
      win_probability: 0.333,
      loss: 0,
      reasons: [],
    },
  ],
};

const emptyReport: BlunderReport = {
  seat: "BLUE",
  model: "vp-share(T=2.0)",
  fallback: true,
  notice: null,
  search_budget: "immediate",
  complete: true,
  through_index: 12,
  head_index: 12,
  decisions: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  vi.mocked(listReviews).mockResolvedValue({
    reports: [],
    gnn_available: true,
    version: "v2",
    bound_version: "v1",
    version_available: true,
  });
  vi.mocked(getReview).mockResolvedValue(emptyReport);
  vi.mocked(getPositionLines).mockResolvedValue(openingLines);
  vi.mocked(getState).mockImplementation(async (_gameId, stateIndex) => {
    const index = stateIndex === "latest" ? 12 : Number(stateIndex);
    return makeGameState({ state_index: index });
  });
});

afterEach(() => {
  cleanup();
});

test("loads the latest replay boundary and navigates persisted states", async () => {
  const user = userEvent.setup();
  renderReplayScreen();

  expect(await screen.findByTestId("board")).toBeInTheDocument();
  await waitFor(() => {
    expect(screen.getByRole("textbox", { name: "Go to move" })).toHaveValue(
      "0",
    );
  });
  expect(getState).toHaveBeenCalledWith("game-123", "latest");
  expect(getState).toHaveBeenCalledWith("game-123", 0);
  expect(screen.getByTestId("state-index")).toHaveTextContent("0");

  await user.click(screen.getByRole("button", { name: "Next Move" }));

  await waitFor(() => {
    expect(getState).toHaveBeenCalledWith("game-123", 1);
    expect(screen.getByTestId("state-index")).toHaveTextContent("1");
    expect(screen.getByRole("textbox", { name: "Go to move" })).toHaveValue(
      "1",
    );
  });
});

test("a late head or earlier seek cannot replace the selected branch position", async () => {
  type State = ReturnType<typeof makeGameState>;
  let head!: (s: State) => void;
  let first!: (s: State) => void;
  const boundary = new Promise<State>((resolve) => {
    head = resolve;
  });
  const delayed = new Promise<State>((resolve) => {
    first = resolve;
  });
  vi.mocked(getState).mockImplementation(async (_game, index) => {
    if (index === "latest") return boundary;
    if (index === 1) return delayed;
    return makeGameState({ state_index: Number(index) });
  });
  const user = userEvent.setup();
  renderReplayScreen();
  await screen.findByTestId("board");
  await act(async () => head(makeGameState({ state_index: 12 })));
  expect(screen.getByTestId("state-index")).toHaveTextContent("0");
  await user.click(screen.getByRole("button", { name: "Next Move" }));
  expect(screen.getByRole("button", { name: /Branch from #1/ })).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Next Move" }));
  await act(async () => first(makeGameState({ state_index: 1 })));
  expect(screen.getByTestId("state-index")).toHaveTextContent("2");
  expect(screen.getByRole("button", { name: /Branch from #2/ })).toBeEnabled();
});

test("names the winner from the finished Position", async () => {
  vi.mocked(getState).mockImplementation(async (_gameId, stateIndex) =>
    makeGameState({
      state_index: stateIndex === "latest" ? 12 : Number(stateIndex),
      winning_color: stateIndex === "latest" ? "ORANGE" : null,
    }),
  );

  renderReplayScreen();

  expect(await screen.findByText(/Orange won/)).toBeInTheDocument();
});

test("shows the lines for the position on the board", async () => {
  const user = userEvent.setup();
  renderReplayScreen();
  await user.click(await screen.findByRole("button", { name: "Lines" }));

  expect(
    await screen.findByText(/6 wheat · 9 wood · 5 ore/),
  ).toBeInTheDocument();
  expect(screen.getByText(/Red to move · best 33.3%/)).toBeInTheDocument();
  expect(
    screen.getByText(/Listed by the hexes they touch/),
  ).toBeInTheDocument();
  expect(screen.getByText("#2 · played")).toBeInTheDocument();
  expect(getPositionLines).toHaveBeenCalledWith("game-123", 0);

  await user.click(screen.getByRole("button", { name: "Next Move" }));

  await waitFor(() => {
    expect(getPositionLines).toHaveBeenCalledWith("game-123", 1);
  });
});

test("opens a reviewed ply and sorts decisions by loss", async () => {
  const user = userEvent.setup();
  vi.mocked(getReview).mockResolvedValue({
    ...emptyReport,
    notice: "No trained model is available; using the vp-share Baseline.",
    decisions: [
      {
        ply: 4,
        seat: "BLUE",
        played: "BUILD_SETTLEMENT 3",
        best: "BUILD_SETTLEMENT 3",
        win_probability: 0.5,
        loss: 0,
        reasons: [],
        grade: "best",
      },
      {
        ply: 16,
        seat: "BLUE",
        played: "BUILD_SETTLEMENT 9",
        best: "BUILD_SETTLEMENT 8",
        win_probability: 0.3,
        loss: 0.2,
        reasons: [{ label: "production", delta: -0.2 }],
        grade: "blunder",
      },
    ],
  });

  renderReplayScreen();

  const blunder = await screen.findByRole("button", {
    name: /Ply 16/,
  });
  expect(blunder).toHaveClass("grade-blunder");
  expect(screen.getByText("Preferred Settlement 8")).toBeInTheDocument();
  expect(screen.getByText("Production")).toBeInTheDocument();
  expect(
    screen.getByText(
      "No trained model is available; using the vp-share Baseline.",
    ),
  ).toBeInTheDocument();
  expect(screen.getByText(/jump directly/)).toBeInTheDocument();
  expect(screen.queryByText(/search budget/i)).not.toBeInTheDocument();

  await user.click(blunder);
  await waitFor(() => {
    expect(getState).toHaveBeenCalledWith("game-123", 16);
    expect(screen.getByTestId("state-index")).toHaveTextContent("16");
  });

  await user.click(screen.getByRole("button", { name: "Costliest" }));
  const rows = screen.getAllByRole("button", { name: /Ply / });
  expect(rows[0]).toHaveTextContent("Ply 16");
  expect(rows[1]).toHaveTextContent("Ply 4");
});

test("search keeps digging on every position until the position changes", async () => {
  const user = userEvent.setup();
  vi.mocked(startSearch).mockResolvedValue({
    job_id: "job-1",
    running: true,
    state_index: 0,
    source: "search",
    seat: "RED",
    model: "gbdt",
    fallback: false,
    notice: null,
    forced: false,
    simulations: 2,
    nodes: 6,
    elapsed: 1,
    horizon: 2,
    uncertainty: 0.01,
    lines: [
      {
        action: "BUILD_SETTLEMENT 12",
        win_probability: 0.4,
        loss: 0,
        visits: 2,
        reasons: [],
      },
    ],
  });

  renderReplayScreen();
  await user.click(await screen.findByRole("button", { name: "Lines" }));
  expect(
    await screen.findByText(/6 wheat · 9 wood · 5 ore/),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("radio", { name: "5 seconds" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Start this budget" }),
  ).not.toBeInTheDocument();

  await waitFor(() => {
    expect(startSearch).toHaveBeenCalledWith(
      "game-123",
      expect.objectContaining({ mode: "continuous", state_index: 0 }),
    );
  });
  expect(screen.getByText(/2 simulations/)).toBeInTheDocument();
  expect(screen.getByText(/2 plies ahead/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Stop" })).toBeInTheDocument();

  await user.hover(screen.getByText(/6 wheat · 9 wood · 5 ore/));
  expect(screen.getByTestId("board")).toHaveTextContent("12");
  await user.unhover(screen.getByText(/6 wheat · 9 wood · 5 ore/));
  expect(screen.getByTestId("board")).toHaveTextContent("board");

  await user.click(screen.getByRole("button", { name: "Next Move" }));

  await waitFor(() => {
    expect(stopSearch).toHaveBeenCalledWith("game-123", "job-1", {
      cancel: true,
    });
    expect(startSearch).toHaveBeenCalledWith(
      "game-123",
      expect.objectContaining({ mode: "continuous", state_index: 1 }),
    );
  });
});

const deep = {
  report_id: "past",
  status: "complete" as const,
  version: "v1",
  version_available: false,
  through_index: 12,
  head_index: 12,
  decision_count: 1,
  simulations: 24,
  error: null,
};
const index = {
  reports: [deep],
  gnn_available: true,
  version: "v2",
  bound_version: "v1",
  version_available: true,
};

function setFourPlayerPositions() {
  vi.mocked(getState).mockImplementation(async (_, i) =>
    makeGameState({
      colors: ["RED", "BLUE", "WHITE", "ORANGE"],
      bot_colors: ["RED", "WHITE", "ORANGE"],
      gnn_supported: true,
      state_index: i === "latest" ? 12 : Number(i),
    }),
  );
}

test("completed versioned reports switch grades and accuracy without changing the timeline", async () => {
  const user = userEvent.setup();
  setFourPlayerPositions();
  const error = {
    ply: 1,
    seat: "BLUE" as const,
    played: "END_TURN",
    best: "BUILD_CITY 8",
    loss: 0.2,
    grade: "blunder" as const,
    reasons: [],
    win_probability: 0.4,
  };
  vi.mocked(getReview).mockResolvedValue({
    ...emptyReport,
    decisions: [error],
  });
  vi.mocked(listReviews).mockResolvedValue(index);
  vi.mocked(getDeepReview).mockResolvedValue({
    ...emptyReport,
    ...deep,
    search_budget: "simulations",
    decisions: [{ ...error, loss: 0.02, grade: "mistake" }],
  });
  vi.mocked(getTimeline).mockResolvedValueOnce({
    game_id: "game-123",
    model: "installed",
    fallback: false,
    notice: null,
    colors: ["RED", "BLUE"],
    human_color: "BLUE",
    head_index: 12,
    points: [0, 1, 12].map((ply) => ({
      ply,
      turn: ply,
      actor: null,
      action_type: null,
      detail: null,
      dice_total: null,
      played: null,
      win_probs: { BLUE: 0.6, RED: 0.4 },
      luck_delta: {},
    })),
    luck_summary: {},
    dice_histogram: {},
  });
  const { container } = renderReplayScreen();
  expect(await screen.findByRole("button", { name: /Ply 1/ })).toHaveClass(
    "grade-blunder",
  );
  expect(container.querySelectorAll("circle[fill='#ef6461']")).toHaveLength(1);
  const curve = container.querySelector("svg path[stroke]")?.getAttribute("d");
  expect(curve).toBeTruthy();
  expect(requestDeepReview).not.toHaveBeenCalled();
  await user.selectOptions(
    screen.getByRole("combobox", { name: "View report" }),
    "past",
  );
  expect(getDeepReview).toHaveBeenCalledWith("game-123", "past");
  await waitFor(() =>
    expect(screen.getByRole("button", { name: /Ply 1/ })).toHaveClass(
      "grade-mistake",
    ),
  );
  expect(container.querySelectorAll("circle[fill='#ef6461']")).toHaveLength(0);
  expect(
    container.querySelector("svg path[stroke]")?.getAttribute("d"),
  ).toEqual(curve);
  await user.click(screen.getByRole("button", { name: "Luck" }));
  expect(screen.getByText("95")).toBeInTheDocument();
  await user.selectOptions(
    screen.getByRole("combobox", { name: "View report" }),
    "",
  );
  expect(screen.getByText("52")).toBeInTheDocument();
  expect(getTimeline).toHaveBeenCalledTimes(1);
  expect(requestDeepReview).not.toHaveBeenCalled();
});

test("GNN re-evaluation starts manually and progress survives leaving and resuming", async () => {
  const user = userEvent.setup();
  setFourPlayerPositions();
  const job = {
    ...deep,
    report_id: "new",
    status: "running" as const,
    version: "v2",
    version_available: true,
    through_index: 7,
  };
  vi.mocked(listReviews)
    .mockResolvedValueOnce(index)
    .mockResolvedValue({ ...index, reports: [deep, job] });
  vi.mocked(requestDeepReview).mockResolvedValue(job);
  const { unmount } = renderReplayScreen();
  await user.click(
    await screen.findByRole("button", {
      name: "Re-evaluate with current version",
    }),
  );
  expect(requestDeepReview).toHaveBeenCalledTimes(1);
  expect(
    await screen.findByText(/1 decision · 7\/12 plies scanned/),
  ).toBeInTheDocument();
  expect(screen.getByRole("combobox", { name: "View report" })).toHaveValue("");
  expect(
    screen.queryByRole("option", { name: /GNN · v2/ }),
  ).not.toBeInTheDocument();
  unmount();
  vi.mocked(listReviews).mockResolvedValueOnce({
    ...index,
    reports: [deep, { ...job, status: "paused" }],
  });
  renderReplayScreen();
  await user.click(
    await screen.findByRole("button", { name: "Resume review" }),
  );
  expect(requestDeepReview).toHaveBeenLastCalledWith("game-123", "new");
  expect(await screen.findByText(/Running in background/)).toBeInTheDocument();
});

test("missing version preserves the history and allows an independent stable fork", async () => {
  const user = userEvent.setup();
  setFourPlayerPositions();
  vi.mocked(listReviews).mockResolvedValue({
    ...index,
    version_available: false,
    reports: [{ ...deep, status: "failed" }],
  });
  vi.mocked(branchGame).mockImplementationOnce(() => new Promise(() => {}));
  renderReplayScreen();
  expect(
    await screen.findByText(/Restore this version to resume/),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Resume review" }),
  ).not.toBeInTheDocument();
  await user.click(
    screen.getByRole("button", { name: "Branch with stable model" }),
  );
  expect(branchGame).toHaveBeenCalledWith("game-123", 0, true);
  expect(requestDeepReview).not.toHaveBeenCalled();
});

test("changing replay policy only reruns the current human position", async () => {
  const user = userEvent.setup();
  setFourPlayerPositions();
  vi.mocked(startSearch).mockRejectedValue(new Error("offline"));
  renderReplayScreen();
  await user.click(await screen.findByRole("button", { name: "Lines" }));
  await user.click(screen.getByRole("button", { name: "GNN preview" }));
  expect(getPositionLines).toHaveBeenCalledWith("game-123", 0, "gnn");
  expect(startSearch).toHaveBeenCalledWith(
    "game-123",
    expect.objectContaining({ strategy: "gnn" }),
  );
  expect(requestDeepReview).not.toHaveBeenCalled();
  expect(getReview).toHaveBeenCalledTimes(1);
  expect(branchGame).not.toHaveBeenCalled();
});

test("the replay waits for the selected position and suppresses bot hand inference", async () => {
  const user = userEvent.setup();
  vi.mocked(getState).mockImplementation(async (_, index) =>
    makeGameState({
      current_color: "RED",
      state_index: index === "latest" ? 12 : Number(index),
    }),
  );
  renderReplayScreen();
  await user.click(await screen.findByRole("button", { name: "Lines" }));
  expect(
    await screen.findByText(/Only public information/),
  ).toBeInTheDocument();
  expect(getPositionLines).not.toHaveBeenCalled();
  expect(startSearch).not.toHaveBeenCalled();
});

test("an unfinished response cannot replace a completed stable report", async () => {
  const user = userEvent.setup();
  setFourPlayerPositions();
  vi.mocked(listReviews).mockResolvedValue(index);
  vi.mocked(getDeepReview).mockResolvedValueOnce({
    ...emptyReport,
    ...deep,
    complete: false,
    status: "running",
    search_budget: "simulations",
  });
  renderReplayScreen();
  const selector = await screen.findByRole("combobox", { name: "View report" });
  await user.selectOptions(selector, "past");
  expect(
    await screen.findByText(/previous selection is unchanged/),
  ).toBeInTheDocument();
  expect(selector).toHaveValue("");
  expect(requestDeepReview).not.toHaveBeenCalled();
});

test("switching position strategy never changes an already selected deep report", async () => {
  const user = userEvent.setup();
  setFourPlayerPositions();
  vi.mocked(listReviews).mockResolvedValue(index);
  vi.mocked(getDeepReview).mockResolvedValueOnce({
    ...emptyReport,
    ...deep,
    search_budget: "simulations",
  });
  renderReplayScreen();
  await user.selectOptions(
    await screen.findByRole("combobox", { name: "View report" }),
    "past",
  );
  await screen.findByText(/Through ply 12/);
  await user.click(screen.getByRole("button", { name: "Lines" }));
  await user.click(screen.getByRole("button", { name: "GNN preview" }));
  await user.click(screen.getByRole("button", { name: "Mistakes" }));
  expect(screen.getByRole("combobox", { name: "View report" })).toHaveValue(
    "past",
  );
  expect(requestDeepReview).not.toHaveBeenCalled();
  expect(getDeepReview).toHaveBeenCalledTimes(1);
});

test("a failed start reconciles background progress without resubmitting", async () => {
  const user = userEvent.setup();
  setFourPlayerPositions();
  vi.mocked(listReviews)
    .mockResolvedValueOnce(index)
    .mockResolvedValue({
      ...index,
      reports: [
        deep,
        {
          ...deep,
          version_available: true,
          report_id: "new",
          version: "v2",
          status: "running",
        },
      ],
    });
  vi.mocked(requestDeepReview).mockRejectedValueOnce(new Error("timeout"));
  renderReplayScreen();
  await user.click(
    await screen.findByRole("button", {
      name: "Re-evaluate with current version",
    }),
  );
  expect(await screen.findByText(/Running in background/)).toBeInTheDocument();
  expect(requestDeepReview).toHaveBeenCalledTimes(1);
});
