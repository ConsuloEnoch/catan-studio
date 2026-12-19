import { afterEach, beforeEach, test, expect, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import { createGame, deleteGame } from "./utils/apiClient";

beforeEach(() => {
  window.localStorage.setItem("catan-studio.locale", "en");
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  window.localStorage.clear();
  window.history.pushState({}, "", "/");
});

vi.mock("./utils/apiClient", async (importOriginal) => {
  const { makeGameState } = await import("./test/fixtures");
  return {
    ...(await importOriginal<typeof import("./utils/apiClient")>()),
    getPlayers: vi.fn().mockResolvedValue([
      {
        key: "HUMAN",
        name: "Human",
        description: "",
        is_bot: false,
        source: "catanatron",
        params: [],
      },
      {
        key: "CATANATRON",
        name: "Catanatron",
        description: "",
        is_bot: true,
        source: "catanatron",
        params: [
          {
            name: "depth",
            type: "int",
            default: 2,
            help: "Search depth",
          },
        ],
      },
    ]),
    getGames: vi.fn().mockResolvedValue([
      {
        game_id: "saved-game",
        players: ["HUMAN", "CATANATRON"],
        state_index: 12,
        status: "in_progress",
        winning_color: null,
        turn_count: 3,
      },
    ]),
    deleteGame: vi.fn().mockResolvedValue(undefined),
    createGame: vi.fn().mockResolvedValue("new-game"),
    getState: vi.fn().mockResolvedValue(makeGameState()),
    getWinProbabilities: vi.fn().mockResolvedValue(null),
    getTimeline: vi.fn().mockResolvedValue(null),
    postAction: vi.fn(),
  };
});

test("renders setup controls and presets on the home page", () => {
  const { getByText } = render(<App />);
  expect(getByText(/Map Template/i)).toBeInTheDocument();
  expect(getByText(/Points to Win/i)).toBeInTheDocument();
  expect(getByText(/Discard Limit/i)).toBeInTheDocument();
  expect(getByText(/Standard Arena/i)).toBeInTheDocument();
  expect(getByText(/Seats & AI Difficulty/i)).toBeInTheDocument();
  expect(getByText(/Start Match/i)).toBeInTheDocument();
  expect(getByText("4/4")).toBeInTheDocument();
});

test("offers to continue and delete a saved game", async () => {
  const user = userEvent.setup();
  const { findByText, findByRole } = render(<App />);

  expect(await findByText("Continue")).toBeInTheDocument();
  expect(await findByText(/12 plies/)).toBeInTheDocument();

  await user.click(await findByRole("button", { name: /Delete match/i }));
  await user.click(await findByRole("button", { name: "Delete" }));
  expect(deleteGame).toHaveBeenCalledWith("saved-game");
});

test("starts match with configurable bot strength via advanced params drawer", async () => {
  const user = userEvent.setup();
  vi.mocked(createGame).mockImplementationOnce(
    () => new Promise<string>(() => undefined),
  );
  const { findAllByLabelText, findAllByRole, findByRole } = render(<App />);
  const paramToggles = await findAllByRole("button", { name: "Advanced params" });
  await user.click(paramToggles[0]);

  const [firstBotDepth] = await findAllByLabelText("depth");
  await user.clear(firstBotDepth);
  await user.type(firstBotDepth, "4");
  await user.click(await findByRole("button", { name: "Start Match" }));

  expect(createGame).toHaveBeenCalledWith(
    expect.objectContaining({
      players: expect.arrayContaining([
        { key: "HUMAN", params: {} },
        { key: "CATANATRON", params: { depth: 4 } },
      ]),
    }),
  );
});

test("recovers when game creation fails", async () => {
  const user = userEvent.setup();
  vi.mocked(createGame).mockRejectedValueOnce(new Error("invalid settings"));
  const { findByRole, findByText } = render(<App />);

  await user.click(await findByRole("button", { name: "Start Match" }));

  expect(
    await findByText("Could not start the game. Check the player settings."),
  ).toBeInTheDocument();
  expect(await findByRole("button", { name: "Start Match" })).toBeEnabled();
});
