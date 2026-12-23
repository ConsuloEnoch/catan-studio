import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import App from "../App";
import { makeGameState } from "../test/fixtures";
import { replayBoard } from "../utils/replayBoard";
import type { Room } from "../utils/rooms";
import { enterRoom } from "../utils/rooms";

const http = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  isAxiosError: () => true,
}));
vi.mock("axios", () => ({ default: http }));
vi.mock("./ZoomableBoard", () => ({ default: () => <div>Board</div> }));

const code = "ADF34JKL";
const path = "/api/rooms/" + code;
const waiting: Room = {
  code,
  capacity: 4,
  revision: 2,
  players: { RED: "Kai", BLUE: "Tao" },
  viewer: "BLUE",
  online: ["RED", "BLUE"],
  vps: 10,
  state: null,
};
const playing: Room = {
  ...waiting,
  revision: 3,
  state: makeGameState({
    bot_colors: [],
    viewer_color: "BLUE",
    player_names: waiting.players,
    num_turns: 6,
    current_color: "BLUE",
    state_index: 16,
  }),
};

function serve(room: Room) {
  http.get.mockImplementation(async (url: string) => ({
    data: url.endsWith("/info")
      ? { local: true, shared: true, addresses: ["192.168.4.5"] }
      : room,
  }));
  http.post.mockResolvedValue({ data: { ...room, token: "private-value" } });
}

beforeEach(() => {
  window.localStorage.setItem("catan-studio.locale", "en");
  window.history.replaceState({}, "", "/rooms/" + code);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.resetAllMocks();
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState({}, "", "/");
});

test("public guests only see joining and invitations use the configured HTTPS origin", async () => {
  serve(waiting);
  http.get.mockImplementation(async (url: string) => ({
    data: url.endsWith("/info")
      ? {
          local: false,
          shared: true,
          addresses: [],
          public_url: "https://play.example.org",
        }
      : waiting,
  }));
  render(<App />);
  await screen.findByText("Online multiplayer");
  expect(screen.queryByText("Create room")).toBeNull();
  fireEvent.change(screen.getByLabelText("Nickname"), {
    target: { value: "Tao" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Join table" }));
  expect(await screen.findByLabelText("Invite link")).toHaveValue(
    "https://play.example.org/rooms/" + code,
  );
  expect(http.post.mock.calls[0][2]).not.toHaveProperty("headers.X-Room-Host");
});

test("replay positions reconstruct settlements, reversed roads, cities and robber moves", () => {
  const end = makeGameState({
    winning_color: "RED",
    state_index: 4,
    action_records: [
      [["RED", "BUILD_SETTLEMENT", 0], null],
      [["RED", "BUILD_ROAD", [1, 0]], null],
      [["RED", "BUILD_CITY", 0], null],
      [["RED", "MOVE_ROBBER", [[1, -1, 0]]], null],
    ],
  });
  const empty = replayBoard(end, 0);
  expect(empty.nodes[0].color).toBeNull();
  expect(empty.edges[0].color).toBeNull();
  expect(empty.current_playable_actions).toEqual([]);
  expect(empty.winning_color).toBeNull();
  const road = replayBoard(end, 2);
  expect(road.nodes[0].building).toBe("SETTLEMENT");
  expect(road.edges[0].color).toBe("RED");
  const final = replayBoard(end, 4);
  expect(final.nodes[0].building).toBe("CITY");
  expect(final.robber_coordinate).toEqual([1, -1, 0]);
  expect(final.winning_color).toBe("RED");
  expect(end.nodes[0].building).toBe("SETTLEMENT");
});

test("finished seats can step, jump to losses and see luck without advice or branching", async () => {
  const finished = {
    ...playing,
    show_win_rates: true,
    win_rate_version: 1,
    state: makeGameState({
      viewer_color: "BLUE",
      player_names: waiting.players,
      winning_color: "RED",
      state_index: 2,
      action_records: [
        [
          ["BLUE", "ROLL", null],
          [2, 4],
        ],
        [["BLUE", "END_TURN", null], null],
      ],
    }),
  };
  serve(finished);
  await enterRoom("Tao", { code });
  http.post.mockResolvedValueOnce({
    data: {
      complete: true,
      through_index: 2,
      decisions: [{ ply: 2, grade: "blunder", seat: "BLUE", loss: 0.15 }],
      timeline: {
        colors: ["BLUE", "RED"],
        luck_summary: {},
        dice_histogram: { 6: 1 },
        points: [0, 1, 2].map((ply) => ({
          ply,
          win_probs: { RED: ply / 2, BLUE: 1 - ply / 2 },
          luck_delta: {},
        })),
      },
      harvest: {
        RED: { actual: 1, expected: 0.6 },
        BLUE: { actual: 2, expected: 1.3 },
      },
    },
  });
  render(<App />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Postgame review" }),
  );
  expect(await screen.findByText("Initial board")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  const slider = screen.getByRole("slider", { name: "Replay position" });
  expect(slider).toHaveValue("1");
  fireEvent.click(await screen.findByRole("button", { name: /#2 .*Blunder/i }));
  expect(slider).toHaveValue("2");
  fireEvent.click(screen.getByRole("button", { name: "Luck" }));
  expect(screen.getByText("Dice Distribution")).toBeVisible();
  expect(screen.getByText("Dice yield · actual / expected")).toBeVisible();
  expect(screen.queryByText(/branch|advice|coach/i)).toBeNull();
  expect(http.post.mock.calls.map((call) => call[0])).toEqual([
    path + "/join",
    path + "/review",
  ]);
  fireEvent.click(screen.getByRole("button", { name: "Back to result" }));
  expect(screen.getByRole("button", { name: "Postgame review" })).toBeVisible();
  expect(
    screen.queryByRole("region", { name: "Live table win rates" }),
  ).toBeNull();
  expect(
    http.get.mock.calls.some(([url]) => url.endsWith("/win-probabilities")),
  ).toBe(false);
});

test("invitation joins a guest seat, keeps the credential out of links and resumes after reload", async () => {
  serve(waiting);
  render(<App />);
  expect(screen.getByDisplayValue(code)).toBeVisible();
  fireEvent.change(screen.getByLabelText("Nickname"), {
    target: { value: "Tao" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Join table" }));
  expect(await screen.findByText(/Waiting for the host/)).toBeVisible();
  expect(http.post).toHaveBeenCalledWith(
    path + "/join",
    { name: "Tao" },
    expect.anything(),
  );
  expect(screen.queryByRole("button", { name: /Start with/ })).toBeNull();
  const invite = new URL(
    (screen.getByLabelText("Invite link") as HTMLInputElement).value,
  );
  expect(invite.hostname).toBe("192.168.4.5");
  expect(invite.pathname).toBe("/rooms/" + code);
  expect(invite.search + invite.hash).toBe("");
  cleanup();
  render(<App />);
  expect(await screen.findByText(/Waiting for the host/)).toBeVisible();
  expect(http.post).toHaveBeenCalledTimes(1);
  expect(http.get).toHaveBeenCalledWith(
    path,
    expect.objectContaining({
      headers: expect.objectContaining({
        Authorization: "Bearer private-value",
      }),
    }),
  );
});

test("host selects room rules and starts against another player and AI", async () => {
  window.history.replaceState({}, "", "/rooms");
  serve({ ...waiting, viewer: "RED", capacity: 3 });
  render(<App />);
  fireEvent.change(screen.getByLabelText("Nickname"), {
    target: { value: "Kai" },
  });
  fireEvent.change(screen.getByLabelText("Table size"), {
    target: { value: "3" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Create and invite" }));
  const start = await screen.findByRole("button", { name: "Start with 1 AI" });
  expect(http.post).toHaveBeenCalledWith(
    "/api/rooms",
    { name: "Kai", capacity: 3, vps: 10 },
    expect.anything(),
  );
  http.post.mockResolvedValueOnce({
    data: {
      ...playing,
      viewer: "RED",
      state: {
        ...playing.state,
        viewer_color: "RED",
        current_playable_actions: [],
      },
    },
  });
  fireEvent.click(start);
  expect(await screen.findByText("Waiting for Tao…")).toBeVisible();
  expect(http.post).toHaveBeenLastCalledWith(
    path + "/start",
    { revision: 2 },
    expect.anything(),
  );
  expect(screen.queryByRole("button", { name: "ROLL" })).toBeNull();
  expect(screen.queryByText("Coach")).toBeNull();
});

test("a delayed poll cannot undo a room action or restore someone else's controls", async () => {
  serve(playing);
  await enterRoom("Tao", { code });
  vi.useFakeTimers();
  render(<App />);
  await act(async () => {});
  expect(screen.getByText("Turn 1")).toBeVisible();
  let release!: () => void;
  http.get.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = () => resolve({ data: playing });
      }),
  );
  await act(() => vi.advanceTimersByTimeAsync(1300));
  const next = {
    ...playing,
    revision: 4,
    state: {
      ...playing.state,
      state_index: 17,
      current_color: "RED",
      current_prompt: "DISCARD",
      current_playable_actions: [],
      action_records: [
        [
          ["BLUE", "ROLL", null],
          [3, 4],
        ],
      ],
    },
  };
  http.post.mockResolvedValueOnce({ data: next });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "ROLL" }));
  });
  expect(http.post).toHaveBeenLastCalledWith(
    path + "/actions",
    {
      state_index: 16,
      action: ["BLUE", "ROLL", null],
    },
    expect.objectContaining({
      headers: { Authorization: "Bearer private-value" },
    }),
  );
  await act(async () => {
    release();
  });
  expect(screen.getByText("Roll 3 + 4 = 7")).toBeVisible();
  expect(screen.getByText("Waiting for Kai…")).toBeVisible();
  expect(screen.queryByRole("button", { name: "DISCARD" })).toBeNull();
  expect(screen.queryByRole("button", { name: "ROLL" })).toBeNull();
});

test("connection loss is followed by a fresh read, never a second submit", async () => {
  serve(playing);
  await enterRoom("Tao", { code });
  vi.useFakeTimers();
  render(<App />);
  await act(async () => {});
  http.post.mockRejectedValueOnce(new Error("lost reply"));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "ROLL" }));
  });
  expect(screen.getByText(/Disconnected/)).toBeVisible();
  http.get.mockResolvedValueOnce({
    data: {
      ...playing,
      revision: 4,
      state: {
        ...playing.state,
        current_color: "RED",
        state_index: 17,
        current_playable_actions: [],
      },
    },
  });
  await act(() => vi.advanceTimersByTimeAsync(1500));
  expect(screen.getByText("Waiting for Kai…")).toBeVisible();
  expect(http.post).toHaveBeenCalledTimes(2);
  expect(http.get).toHaveBeenCalledWith(
    path,
    expect.objectContaining({ params: { since: 3 } }),
  );
  expect(http.get).toHaveBeenLastCalledWith(
    path,
    expect.objectContaining({ params: { since: 4 } }),
  );
});

test("only the host can toggle estimates from the lobby and in play", async () => {
  const host = {
    ...waiting,
    viewer: "RED" as const,
    show_win_rates: false,
    win_rate_version: 0,
  };
  serve(host);
  await enterRoom("Kai", { code });
  render(<App />);
  const toggle = await screen.findByRole("switch", {
    name: "Live win rates for everyone",
  });
  expect(toggle).toHaveAttribute("aria-checked", "false");
  http.post.mockResolvedValueOnce({
    data: { show_win_rates: true, win_rate_version: 1 },
  });
  fireEvent.click(toggle);
  await waitFor(() => expect(toggle).toHaveAttribute("aria-checked", "true"));
  expect(http.post).toHaveBeenLastCalledWith(
    path + "/win-rates",
    { enabled: true, version: 0 },
    expect.objectContaining({
      headers: { Authorization: "Bearer private-value" },
    }),
  );
  expect(
    http.get.mock.calls.some(([url]) => url.endsWith("/win-probabilities")),
  ).toBe(false);
  const started = {
    ...playing,
    viewer: "RED",
    show_win_rates: true,
    win_rate_version: 1,
    state: { ...playing.state, viewer_color: "RED" },
  };
  http.post.mockResolvedValueOnce({ data: started });
  http.get.mockImplementation(async (url: string) => ({
    data: url.endsWith("/win-probabilities")
      ? {
          state_index: 16,
          fallback: false,
          win_probabilities: { RED: 0.64, BLUE: 0.36 },
        }
      : started,
  }));
  fireEvent.click(screen.getByRole("button", { name: "Start with 2 AI" }));
  const rates = await screen.findByRole("region", {
    name: "Live table win rates",
  });
  expect(await within(rates).findByText("64.0%")).toBeVisible();
  expect(http.get).toHaveBeenCalledWith(
    path + "/win-probabilities",
    expect.objectContaining({
      params: { state_index: 16 },
      headers: { Authorization: "Bearer private-value" },
    }),
  );
  http.post.mockResolvedValueOnce({
    data: { show_win_rates: false, win_rate_version: 2 },
  });
  fireEvent.click(
    screen.getByRole("button", { name: "Live win rates for everyone" }),
  );
  await waitFor(() => expect(rates).not.toBeInTheDocument());
  expect(http.post).toHaveBeenLastCalledWith(
    path + "/win-rates",
    { enabled: false, version: 1 },
    expect.anything(),
  );
});

test("guests follow display heartbeats and ignore a late result after hiding", async () => {
  serve(playing);
  await enterRoom("Tao", { code });
  vi.useFakeTimers();
  render(<App />);
  await act(async () => {});
  expect(
    screen.queryByRole("button", { name: "Live win rates for everyone" }),
  ).toBeNull();
  expect(
    screen.queryByRole("region", { name: "Live table win rates" }),
  ).toBeNull();
  const heartbeat = {
    revision: playing.revision,
    online: playing.online,
    waited: true,
  };
  let release!: () => void;
  http.get
    .mockResolvedValueOnce({
      data: { ...heartbeat, show_win_rates: true, win_rate_version: 1 },
    })
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () =>
            resolve({
              data: {
                state_index: 16,
                win_probabilities: { BLUE: 0.75, RED: 0.25 },
                fallback: false,
              },
            });
        }),
    );
  await act(() => vi.advanceTimersByTimeAsync(90));
  expect(
    screen.getByRole("region", { name: "Live table win rates" }),
  ).toBeVisible();
  http.get
    .mockResolvedValueOnce({
      data: { ...heartbeat, show_win_rates: false, win_rate_version: 2 },
    })
    .mockResolvedValueOnce({
      data: { ...heartbeat, show_win_rates: true, win_rate_version: 1 },
    });
  await act(() => vi.advanceTimersByTimeAsync(170));
  await act(async () => release());
  expect(
    screen.queryByRole("region", { name: "Live table win rates" }),
  ).toBeNull();
  expect(screen.queryByText("75.0%")).toBeNull();
  expect(screen.getByRole("button", { name: "ROLL" })).toBeVisible();
  expect(
    http.get.mock.calls.filter(([url]) => url.endsWith("/win-probabilities")),
  ).toHaveLength(1);
});

test("a live burst plays the viewer hand and board in order, then skips without resubmitting", async () => {
  const game = makeGameState({
    ...playing.state,
    state_index: 0,
    current_playable_actions: [["BLUE", "END_TURN", null]],
    player_state: {
      P0_NUM_RESOURCES_IN_HAND: 3,
      P1_WOOD_IN_HAND: 1,
      P1_HAS_ROLLED: true,
    },
  });
  const start = { ...playing, state: game };
  const bot = {
    current_color: "RED" as const,
    current_prompt: "PLAY_TURN",
    current_turn_index: 0,
    is_initial_build_phase: false,
    is_road_building: false,
  };
  const harvest = {
    ...game.player_state,
    P0_NUM_RESOURCES_IN_HAND: 4,
    P1_WOOD_IN_HAND: 3,
  };
  const final = {
    ...harvest,
    P0_NUM_RESOURCES_IN_HAND: 2,
    P1_HAS_ROLLED: false,
  };
  const burst: Room = {
    ...playing,
    revision: 4,
    frames: [
      { ...bot, state_index: 1, player_state: game.player_state },
      { ...bot, state_index: 2, player_state: harvest },
      { ...bot, state_index: 3, player_state: final },
    ],
    state: {
      ...game,
      state_index: 4,
      player_state: final,
      current_playable_actions: [["BLUE", "ROLL", null]],
      action_records: [
        [["BLUE", "END_TURN", null], null],
        [
          ["RED", "ROLL", null],
          [2, 4],
        ],
        [["RED", "BUILD_ROAD", [1, 0]], null],
        [["RED", "END_TURN", null], null],
      ],
    },
  };
  serve(start);
  await enterRoom("Tao", { code });
  vi.useFakeTimers();
  render(<App />);
  await act(async () => {});
  http.post.mockResolvedValueOnce({ data: burst });
  const latest = () => screen.getByRole("status", { name: "Latest action" });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "END" }));
  });
  expect(latest()).toHaveTextContent("End Turn");
  expect(screen.queryByRole("button", { name: "ROLL" })).toBeNull();
  expect(screen.queryByTitle("Wood: 3")).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(650));
  expect(latest()).toHaveTextContent("Roll 6");
  expect(latest()).toHaveTextContent("Wood +2");
  expect(latest().querySelectorAll(".die")).toHaveLength(2);
  expect(screen.getAllByTitle("Wood: 3").length).toBeGreaterThan(0);
  fireEvent.click(screen.getByRole("button", { name: "Go live" }));
  expect(screen.getByRole("button", { name: "ROLL" })).toBeEnabled();
  expect(screen.queryByRole("button", { name: "Go live" })).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(3000));
  expect(latest()).toHaveTextContent("End Turn");
  expect(http.post).toHaveBeenCalledTimes(2);
  cleanup();
  serve(burst);
  render(<App />);
  await act(async () => {});
  expect(screen.queryByRole("button", { name: "Go live" })).toBeNull();
  expect(screen.getByRole("button", { name: "ROLL" })).toBeEnabled();
});

test("a waiting player can request a resource and see replies without advancing the game", async () => {
  const otherTurn = {
    ...playing,
    state: makeGameState({
      ...playing.state,
      current_color: "RED",
      current_playable_actions: [],
    }),
  };
  serve(otherTurn);
  await enterRoom("Tao", { code });
  vi.useFakeTimers();
  render(<App />);
  await act(async () => {});
  http.post.mockResolvedValueOnce({
    data: { id: "mine", color: "BLUE", kind: "BRICK", ms: 4500 },
  });
  fireEvent.click(screen.getByRole("button", { name: "Quick reactions" }));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Brick" }));
  });
  expect(http.post).toHaveBeenLastCalledWith(
    path + "/reactions",
    { kind: "BRICK" },
    expect.objectContaining({
      headers: { Authorization: "Bearer private-value" },
    }),
  );
  http.get.mockResolvedValueOnce({
    data: {
      revision: 3,
      online: otherTurn.online,
      reactions: [{ id: "other", color: "RED", kind: "deal", ms: 1900 }],
    },
  });
  await act(() => vi.advanceTimersByTimeAsync(350));
  expect(screen.getByText(/I can trade/)).toBeVisible();
  expect(screen.getByText(/I need/)).toHaveTextContent("Brick");
  expect(screen.getByText("Waiting for Kai…")).toBeVisible();
  await act(() => vi.advanceTimersByTimeAsync(4500));
  expect(screen.queryByText(/I can trade|I need/)).toBeNull();
  expect(http.post).toHaveBeenCalledTimes(2);
});

test("room chat merges simultaneous messages without duplicating the POST or changing the turn", async () => {
  serve(playing);
  await enterRoom("Tao", { code });
  vi.useFakeTimers();
  render(<App />);
  await act(async () => {});
  const other = {
    id: 101,
    color: "RED",
    name: "Kai",
    text: "<b>谁有木材?</b>",
  };
  const mine = { id: 102, color: "BLUE", name: "Tao", text: "我有木材 🪵" };
  const heartbeat = {
    revision: playing.revision,
    online: playing.online,
    waited: true,
  };
  http.get.mockResolvedValueOnce({ data: { ...heartbeat, chat: [other] } });
  await act(() => vi.advanceTimersByTimeAsync(90));
  expect(screen.getByLabelText("1 unread")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Room chat" }));
  const history = screen.getByRole("log");
  expect(history).toHaveTextContent(other.text);
  expect(history.querySelector(".chat-text b")).toBeNull();
  const field = screen.getByRole("textbox", { name: "Chat message" });
  expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
  fireEvent.change(field, { target: { value: mine.text } });
  fireEvent.keyDown(field, { key: "Enter", isComposing: true });
  fireEvent.keyDown(field, { key: "Enter", keyCode: 229 });
  fireEvent.keyDown(field, { key: "Enter", shiftKey: true });
  expect(http.post).toHaveBeenCalledTimes(1);
  http.post.mockResolvedValueOnce({ data: mine });
  await act(async () => {
    fireEvent.keyDown(field, { key: "Enter" });
  });
  expect(http.post).toHaveBeenLastCalledWith(
    path + "/chat",
    { text: mine.text },
    expect.objectContaining({
      headers: { Authorization: "Bearer private-value" },
    }),
  );
  expect(field).toHaveValue("");
  const extra = { ...other, id: 103, text: "收到" };
  http.get.mockResolvedValueOnce({
    data: { ...heartbeat, chat: [mine, extra] },
  });
  await act(() => vi.advanceTimersByTimeAsync(90));
  expect(http.get).toHaveBeenLastCalledWith(
    path,
    expect.objectContaining({
      params: { since: playing.revision },
      headers: expect.objectContaining({ "X-Room-Chat": "101" }),
    }),
  );
  expect(history.querySelectorAll(".chat-row")).toHaveLength(3);
  expect(history).toHaveTextContent("收到");
  fireEvent.click(screen.getByRole("button", { name: "Close chat" }));
  expect(screen.getByRole("button", { name: "ROLL" })).toBeEnabled();
  expect(screen.queryByLabelText(/unread/)).toBeNull();
});

test("a draft and the chat stay open when the host starts the game", async () => {
  serve(waiting);
  await enterRoom("Tao", { code });
  vi.useFakeTimers();
  render(<App />);
  await act(async () => {});
  fireEvent.click(screen.getByRole("button", { name: "Room chat" }));
  const entry = screen.getByRole("textbox", { name: "Chat message" });
  fireEvent.change(entry, { target: { value: "Can we trade?" } });
  http.get.mockResolvedValueOnce({ data: playing });
  await act(() => vi.advanceTimersByTimeAsync(100));
  expect(screen.getByRole("textbox", { name: "Chat message" })).toHaveValue(
    "Can we trade?",
  );
  fireEvent.click(screen.getByRole("button", { name: "Close chat" }));
  expect(screen.getByRole("button", { name: "ROLL" })).toBeEnabled();
});

test("a failed send preserves the lobby draft and does not auto-retry it", async () => {
  serve(waiting);
  await enterRoom("Tao", { code });
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Room chat" }));
  const field = screen.getByRole("textbox", { name: "Chat message" });
  fireEvent.change(field, { target: { value: "Ready?" } });
  http.post.mockRejectedValueOnce(new Error("lost"));
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("No confirmation");
  expect(field).toHaveValue("Ready?");
  fireEvent.keyDown(field, { key: "Escape" });
  fireEvent.click(screen.getByRole("button", { name: "Room chat" }));
  expect(screen.getByRole("textbox", { name: "Chat message" })).toHaveValue(
    "Ready?",
  );
  expect(http.post).toHaveBeenCalledTimes(2);
});
