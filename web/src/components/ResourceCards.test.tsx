import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { LocaleProvider } from "../i18n";
import ResourceCards from "./ResourceCards";
import { ActionFeedback } from "./ActionFeedback";
import { makeGameState } from "../test/fixtures";
import type { GameState } from "../utils/api.types";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const OWN_HAND = {
  P0_WOOD_IN_HAND: 2,
  P0_BRICK_IN_HAND: 0,
  P0_SHEEP_IN_HAND: 1,
  P0_WHEAT_IN_HAND: 0,
  P0_ORE_IN_HAND: 0,
  P0_KNIGHT_IN_HAND: 1,
  P0_VICTORY_POINT_IN_HAND: 0,
  P0_MONOPOLY_IN_HAND: 0,
  P0_YEAR_OF_PLENTY_IN_HAND: 0,
  P0_ROAD_BUILDING_IN_HAND: 0,
};

const THEIR_HAND = {
  P1_NUM_RESOURCES_IN_HAND: 5,
  P1_NUM_DEVELOPMENT_CARDS_IN_HAND: 2,
};

function hand(game: GameState) {
  return (
    <LocaleProvider initialLocale="en">
      <ActionFeedback game={game}>
        <div className="bottom-dock">
          <ResourceCards playerKey="P0" playerState={game.player_state} />
          <ResourceCards playerKey="P1" playerState={THEIR_HAND} faceDown />
        </div>
      </ActionFeedback>
    </LocaleProvider>
  );
}

test("receipts and payments survive turn changes, and a final card exits after the red cue", () => {
  vi.useFakeTimers();
  const start = makeGameState({
    viewer_color: "RED",
    state_index: 0,
    player_state: OWN_HAND,
  });
  const { container, rerender } = render(hand(start));
  expect(container.querySelector(".card-delta")).toBeNull();
  const changed: GameState = {
    ...start,
    state_index: 1,
    player_state: { ...OWN_HAND, P0_WOOD_IN_HAND: 0, P0_BRICK_IN_HAND: 1 },
    action_records: [
      [["RED", "MARITIME_TRADE", ["WOOD", "WOOD", null, null, "BRICK"]], null],
    ],
  };
  rerender(hand(changed));
  expect(screen.getByTitle("Wood: 0")).toHaveClass("hand-loss", "hand-spent");
  expect(screen.getByTitle("Wood: 0").querySelector(".loss")).toHaveTextContent(
    "−2",
  );
  expect(
    screen.getByTitle("Brick: 1").querySelector(".gain"),
  ).toHaveTextContent("+1");
  expect(container.querySelectorAll(".card-travel")).toHaveLength(2);
  expect(container.querySelector(".hidden-cards .card-delta")).toBeNull();
  rerender(
    hand({
      ...changed,
      state_index: 2,
      action_records: [
        ...changed.action_records,
        [["RED", "END_TURN", null], null],
      ],
    }),
  );
  act(() => vi.advanceTimersByTime(1200));
  expect(container.querySelectorAll(".card-delta")).toHaveLength(2);
  act(() => vi.advanceTimersByTime(800));
  expect(screen.queryByTitle("Wood: 0")).toBeNull();
  expect(container.querySelector(".card-delta")).toBeNull();
  expect(screen.getByTitle("Brick: 1")).toBeInTheDocument();
});

test("a second change to the same card owns a fresh timer, and a reload starts quietly", () => {
  vi.useFakeTimers();
  const start = makeGameState({
    viewer_color: "RED",
    state_index: 0,
    player_state: OWN_HAND,
  });
  const { container, rerender, unmount } = render(hand(start));
  const gain: GameState = {
    ...start,
    state_index: 1,
    player_state: { ...OWN_HAND, P0_WOOD_IN_HAND: 3 },
    action_records: [
      [
        ["RED", "ROLL", null],
        [2, 3],
      ],
    ],
  };
  rerender(hand(gain));
  act(() => vi.advanceTimersByTime(900));
  const spent: GameState = {
    ...gain,
    state_index: 2,
    player_state: OWN_HAND,
    action_records: [
      ...gain.action_records,
      [["RED", "BUILD_ROAD", [0, 1]], null],
    ],
  };
  rerender(hand(spent));
  act(() => vi.advanceTimersByTime(1100));
  expect(container.querySelector(".wood-cards .loss")).toHaveTextContent("−1");
  unmount();
  expect(render(hand(spent)).container.querySelector(".card-delta")).toBeNull();
});

test("shows every card of a hand it is allowed to read", () => {
  const { container } = render(
    <LocaleProvider initialLocale="en">
      <ResourceCards playerState={OWN_HAND} playerKey="P0" />
    </LocaleProvider>,
  );

  expect(container.querySelectorAll(".wood-cards")).toHaveLength(1);
  expect(container.querySelectorAll(".sheep-cards")).toHaveLength(1);
  expect(container.querySelectorAll(".hidden-cards")).toHaveLength(0);
  expect(screen.getByTitle("Knight: 1")).toBeInTheDocument();
});

test("shows an opponent's hand as two face-down counts", () => {
  const { container } = render(
    <LocaleProvider initialLocale="en">
      <ResourceCards playerState={THEIR_HAND} playerKey="P1" />
    </LocaleProvider>,
  );

  expect(container.querySelectorAll(".wood-cards")).toHaveLength(0);
  expect(screen.getByTitle("5 Resource Card(s)")).toBeInTheDocument();
  expect(screen.getByTitle("2 Dev Card(s)")).toBeInTheDocument();
});

test("draws nothing for an empty hand", () => {
  const { container } = render(
    <LocaleProvider initialLocale="en">
      <ResourceCards
        playerState={{
          P1_NUM_RESOURCES_IN_HAND: 0,
          P1_NUM_DEVELOPMENT_CARDS_IN_HAND: 0,
        }}
        playerKey="P1"
      />
    </LocaleProvider>,
  );

  expect(container.querySelectorAll(".card")).toHaveLength(0);
});

test("an explicitly hidden seat never renders card identities even with an older payload", () => {
  const { container } = render(
    <LocaleProvider initialLocale="en">
      <ResourceCards
        playerState={{
          ...OWN_HAND,
          P0_NUM_RESOURCES_IN_HAND: 3,
          P0_NUM_DEVELOPMENT_CARDS_IN_HAND: 1,
        }}
        playerKey="P0"
        faceDown
      />
    </LocaleProvider>,
  );
  expect(screen.queryByTitle("Knight: 1")).not.toBeInTheDocument();
  expect(screen.queryByTitle("Wood: 2")).not.toBeInTheDocument();
  expect(
    Array.from(container.querySelectorAll(".card-art"), (el) =>
      el.getAttribute("data-face"),
    ),
  ).toEqual(["RESOURCE_BACK", "DEVELOPMENT_BACK"]);
  expect(screen.getByTitle("3 Resource Card(s)")).toBeInTheDocument();
  expect(screen.getByTitle("1 Dev Card(s)")).toBeInTheDocument();
});
