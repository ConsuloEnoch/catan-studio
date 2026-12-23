import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { makeGameState } from "../test/fixtures";
import { loadPresentationDelay } from "../utils/searchBudget";
import type { GameState } from "../utils/api.types";
import { roomSequence } from "../hooks/useRoomPlayback";
import { ActionFeedback, actionCue } from "./ActionFeedback";
import ActionStrip from "./ActionStrip";
import Board from "../pages/Board";
import Prompt from "./Prompt";

afterEach(cleanup);
const before = makeGameState({
  viewer_color: "BLUE",
  state_index: 0,
  current_color: "RED",
  player_names: { RED: "阿红", BLUE: "小蓝" },
  robber_coordinate: [2, -2, 0],
  player_state: {
    P0_NUM_RESOURCES_IN_HAND: 3,
    P0_VICTORY_POINTS: 2,
    P1_ORE_IN_HAND: 2,
  },
});

function view(game: GameState) {
  return (
    <ActionFeedback game={game}>
      <ActionStrip game={game} />
      <Board
        width={360}
        height={540}
        gameState={game}
        show
        replayMode={false}
        isMovingRobber={false}
        buildOnNodeClick={() => () => {}}
        buildOnEdgeClick={() => () => {}}
        handleTileClick={() => {}}
      />
    </ActionFeedback>
  );
}

test("each step highlights the exact target, including reversed roads and blocked rolls", () => {
  const { container, rerender } = render(view(before));
  function show(...actions: GameState["action_records"]) {
    rerender(
      view({ ...before, state_index: actions.length, action_records: actions }),
    );
  }
  const records: GameState["action_records"] = [
    [["RED", "BUILD_SETTLEMENT", 0], null],
  ];
  show(...records);
  expect(container.querySelector(".node.fresh-build")).not.toBeNull();
  records.push([["RED", "BUILD_ROAD", [1, 0]], null]);
  show(...records);
  expect(container.querySelector(".edge.fresh-build")).not.toBeNull();
  expect(container.querySelector(".node.fresh-build")).toBeNull();
  records.push([
    ["RED", "ROLL", null],
    [5, 6],
  ]);
  show(...records);
  expect(container.querySelectorAll(".tile.rolled")).toHaveLength(1);
  records.push([["RED", "MOVE_ROBBER", [[0, 0, 0], "BLUE"]], null]);
  rerender(
    view({
      ...before,
      robber_coordinate: [0, 0, 0],
      state_index: 4,
      action_records: [...records],
    }),
  );
  expect(container.querySelector(".robber.moving")).not.toBeNull();
  records.push([
    ["RED", "ROLL", null],
    [6, 5],
  ]);
  rerender(
    view({
      ...before,
      robber_coordinate: [0, 0, 0],
      state_index: 5,
      action_records: records,
    }),
  );
  expect(container.querySelector(".tile.rolled")).toBeNull();
  expect(container.querySelector(".tile.blocked")).not.toBeNull();
});

test("card types use the viewer's own changes only, even when a card reaches zero", () => {
  const purchase = makeGameState({
    ...before,
    state_index: 1,
    action_records: [[["RED", "BUY_DEVELOPMENT_CARD", null], null]],
    player_state: {
      ...before.player_state,
      P0_KNIGHT_IN_HAND: 1,
      P0_ACTUAL_VICTORY_POINTS: 7,
      P0_NUM_RESOURCES_IN_HAND: 0,
    },
  });
  const { rerender } = render(view(before));
  rerender(view(purchase));
  const status = screen.getByRole("status");
  expect(status).toHaveTextContent("阿红");
  expect(status).toHaveTextContent("−3 张");
  expect(status).not.toHaveTextContent(/骑士|7 分/);
  expect(status.querySelector(".action-mark .card-art")).toHaveAttribute(
    "data-face",
    "DEVELOPMENT_BACK",
  );
  const robbery = makeGameState({
    ...purchase,
    state_index: 2,
    action_records: [
      ...purchase.action_records,
      [["RED", "PLAY_MONOPOLY", "ORE"], null],
    ],
    player_state: {
      ...purchase.player_state,
      P1_ORE_IN_HAND: 0,
      P0_NUM_RESOURCES_IN_HAND: 2,
    },
  });
  rerender(view(robbery));
  expect(status).toHaveTextContent("矿石 −2");
  expect(status.querySelector(".action-mark .card-art")).toHaveAttribute(
    "data-face",
    "MONOPOLY",
  );
  expect(actionCue(before, robbery)?.hand).toEqual({});
  expect(actionCue(robbery, robbery)).toBeNull();
});

test("multiple discard steps from one seat are combined without revealing what was discarded", () => {
  const done = makeGameState({
    ...before,
    state_index: 3,
    current_color: "BLUE",
    action_records: [
      [["RED", "DISCARD_RESOURCE", null], null],
      [["RED", "DISCARD_RESOURCE", null], null],
      [["RED", "MOVE_ROBBER", [[0, 0, 0]]], null],
    ],
  });
  const intermediate = {
    ...before,
    current_prompt: "DISCARD",
    is_road_building: false,
  };
  const steps = roomSequence(
    done,
    [1, 2].map((i) => ({
      state_index: i,
      current_prompt: intermediate.current_prompt,
      current_color: intermediate.current_color,
      current_turn_index: 0,
      is_initial_build_phase: false,
      is_road_building: false,
      player_state: { ...before.player_state, P0_NUM_RESOURCES_IN_HAND: 3 - i },
    })),
  );
  expect(steps.map((s) => s.state_index)).toEqual([2, 3]);
  expect(steps[0].current_playable_actions).toEqual([]);
  expect(steps[0].robber_coordinate).toEqual([2, -2, 0]);
  expect(actionCue(before, steps[0])?.seats[0].resources).toBe(-2);
  expect(actionCue(steps[0], steps[1])?.yourTurn).toBe(true);
});

test("waiting players see the outstanding trade and each response", () => {
  const trade = [0, 0, 0, 0, 2, 1, 0, 0, 0, 0];
  const state = makeGameState({
    ...before,
    colors: ["BLUE", "RED", "WHITE"],
    current_turn_index: 0,
    current_color: "WHITE",
    current_prompt: "DECIDE_TRADE",
    action_records: [
      [["BLUE", "OFFER_TRADE", trade], null],
      [["RED", "ACCEPT_TRADE", trade], null],
    ],
  });
  const { container } = render(
    <Prompt gameState={state} isBotThinking={false} />,
  );
  expect(container).toHaveTextContent("小蓝 报价 2 矿石 → 1 木材");
  expect(container).toHaveTextContent("阿红 接受");
  expect(container).toHaveTextContent("白方 回应中");
});

test("a confirmed exchange and its deltas face the viewer in the same direction", () => {
  const { rerender } = render(
    view({
      ...before,
      player_state: { ...before.player_state, P1_WOOD_IN_HAND: 0 },
    }),
  );
  rerender(
    view({
      ...before,
      state_index: 1,
      action_records: [
        [
          ["RED", "CONFIRM_TRADE", [1, 0, 0, 0, 0, 0, 0, 0, 0, 1, "BLUE"]],
          null,
        ],
      ],
      player_state: {
        ...before.player_state,
        P1_ORE_IN_HAND: 1,
        P1_WOOD_IN_HAND: 1,
      },
    }),
  );
  expect(screen.getByRole("status")).toHaveTextContent(
    "与 阿红 · 1矿石 → 1木材",
  );
  expect(screen.getByRole("status")).toHaveTextContent("木材 +1");
  expect(screen.getByRole("status")).toHaveTextContent("矿石 −1");
});

test("an overlapping background update never plays the already displayed move twice", () => {
  const game = makeGameState({
    ...before,
    state_index: 3,
    action_records: [
      [["BLUE", "END_TURN", null], null],
      [
        ["RED", "ROLL", null],
        [1, 3],
      ],
      [["RED", "END_TURN", null], null],
    ],
  });
  const frames = [1, 2].map((state_index) => ({
    state_index,
    current_color: before.current_color,
    current_prompt: "PLAY_TURN",
    current_turn_index: 0,
    is_initial_build_phase: false,
    is_road_building: false,
    player_state: before.player_state,
  }));
  expect(roomSequence(game, frames, 0).map((s) => s.state_index)).toEqual([
    1, 2, 3,
  ]);
  expect(roomSequence(game, frames, 1).map((s) => s.state_index)).toEqual([
    2, 3,
  ]);
});

test("city payments and points appear separately from a subsequent longest road award", () => {
  const { rerender, container } = render(
    view({
      ...before,
      player_state: { ...before.player_state, P0_NUM_RESOURCES_IN_HAND: 5 },
    }),
  );
  rerender(
    view({
      ...before,
      state_index: 1,
      action_records: [[["RED", "BUILD_CITY", 0], null]],
      player_state: {
        ...before.player_state,
        P0_VICTORY_POINTS: 3,
        P0_NUM_RESOURCES_IN_HAND: 0,
      },
    }),
  );
  const status = screen.getByRole("status");
  expect(status).toHaveTextContent("升级城市");
  expect(status).toHaveTextContent("+1 分");
  expect(status).toHaveTextContent("−5 张");
  expect(container.querySelector(".node.fresh-build")).not.toBeNull();
  rerender(
    view({
      ...before,
      state_index: 2,
      action_records: [
        [["RED", "BUILD_CITY", 0], null],
        [["BLUE", "BUILD_ROAD", [1, 0]], null],
      ],
      player_state: {
        ...before.player_state,
        P0_VICTORY_POINTS: 3,
        P0_NUM_RESOURCES_IN_HAND: 0,
        P1_HAS_ROAD: true,
      },
    }),
  );
  expect(status).toHaveTextContent("最长道路");
});

test("a broken road shows the two-point loss alongside the new holder", () => {
  const { rerender } = render(
    view({
      ...before,
      player_state: {
        ...before.player_state,
        P0_HAS_ROAD: true,
        P0_VICTORY_POINTS: 6,
        P1_VICTORY_POINTS: 3,
      },
    }),
  );
  rerender(
    view({
      ...before,
      state_index: 1,
      action_records: [[["BLUE", "BUILD_SETTLEMENT", 2], null]],
      player_state: {
        ...before.player_state,
        P0_HAS_ROAD: false,
        P0_VICTORY_POINTS: 4,
        P1_HAS_ROAD: true,
        P1_VICTORY_POINTS: 6,
      },
    }),
  );
  const status = screen.getByRole("status");
  expect(status).toHaveTextContent("阿红 失去最长道路 −2 分");
  expect(status).toHaveTextContent("你 最长道路 +3 分");
});

test("a new profile has time to see bot actions, while an explicit zero stays instant", () => {
  const key = "catan-coach.presentationDelayMs";
  localStorage.removeItem(key);
  expect(loadPresentationDelay()).toBe(850);
  localStorage.setItem(key, "0");
  expect(loadPresentationDelay()).toBe(0);
  localStorage.removeItem(key);
});
