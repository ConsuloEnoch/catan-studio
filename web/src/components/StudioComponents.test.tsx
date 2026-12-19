import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, test, vi } from "vitest";

import {
  botMeta,
  LocaleProvider,
  readableActionText,
  translateNotice,
  translatePositionSummary,
} from "../i18n";
import LiveWinBar from "./LiveWinBar";
import LuckSkillPanel from "./LuckSkillPanel";
import StudioHeader from "./StudioHeader";
import WinRateChart from "./WinRateChart";
import type {
  GameTimelineResponse,
  WinProbabilitiesResponse,
} from "../utils/api.types";

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

const winPayload: WinProbabilitiesResponse = {
  state_index: 5,
  model: "production-features",
  fallback: false,
  notice: null,
  win_probabilities: { RED: 0.4, BLUE: 0.25, ORANGE: 0.2, WHITE: 0.15 },
  deltas: { RED: 0.05, BLUE: -0.02, ORANGE: -0.01, WHITE: -0.02 },
  seats: [
    {
      color: "RED",
      win_probability: 0.4,
      delta: 0.05,
      reasons: [{ label: "production", delta: 0.04 }],
    },
    { color: "BLUE", win_probability: 0.25, delta: -0.02, reasons: [] },
    { color: "ORANGE", win_probability: 0.2, delta: -0.01, reasons: [] },
    { color: "WHITE", win_probability: 0.15, delta: -0.02, reasons: [] },
  ],
  is_opening_settlement: false,
  opening_nodes: [],
};

const sampleTimeline: GameTimelineResponse = {
  game_id: "g1",
  model: "production-features",
  fallback: false,
  notice: null,
  colors: ["RED", "BLUE", "ORANGE", "WHITE"],
  human_color: "RED",
  head_index: 2,
  points: [
    {
      ply: 0,
      turn: 0,
      actor: null,
      action_type: null,
      detail: null,
      dice_total: null,
      played: null,
      win_probs: { RED: 0.25, BLUE: 0.25, ORANGE: 0.25, WHITE: 0.25 },
      luck_delta: { RED: 0, BLUE: 0, ORANGE: 0, WHITE: 0 },
    },
    {
      ply: 1,
      turn: 1,
      actor: "RED",
      action_type: "ROLL",
      detail: "8",
      dice_total: 8,
      played: "ROLL",
      win_probs: { RED: 0.4, BLUE: 0.2, ORANGE: 0.2, WHITE: 0.2 },
      luck_delta: { RED: 0.15, BLUE: -0.05, ORANGE: -0.05, WHITE: -0.05 },
    },
  ],
  luck_summary: {
    RED: {
      net_luck: 0.15,
      biggest_gain: 0.15,
      biggest_gain_ply: 1,
      biggest_drop: 0,
      biggest_drop_ply: null,
    },
    BLUE: {
      net_luck: -0.05,
      biggest_gain: 0,
      biggest_gain_ply: null,
      biggest_drop: -0.05,
      biggest_drop_ply: 1,
    },
    ORANGE: {
      net_luck: -0.05,
      biggest_gain: 0,
      biggest_gain_ply: null,
      biggest_drop: -0.05,
      biggest_drop_ply: 1,
    },
    WHITE: {
      net_luck: -0.05,
      biggest_gain: 0,
      biggest_gain_ply: null,
      biggest_drop: -0.05,
      biggest_drop_ply: 1,
    },
  },
  dice_histogram: {
    "2": 0,
    "3": 0,
    "4": 0,
    "5": 0,
    "6": 0,
    "7": 0,
    "8": 1,
    "9": 0,
    "10": 0,
    "11": 0,
    "12": 0,
  },
};

test("header toggles between Chinese and English and persists locale", () => {
  render(
    <LocaleProvider>
      <MemoryRouter>
        <StudioHeader badge="对局中" />
      </MemoryRouter>
    </LocaleProvider>,
  );

  expect(screen.getByText("卡坦岛工作台")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "切换语言" }));
  expect(screen.getByText("Catan Studio")).toBeInTheDocument();
  expect(window.localStorage.getItem("catan-studio.locale")).toBe("en");
});

test("LiveWinBar displays 4 segments and supports challenge hiding", () => {
  const onToggle = vi.fn();
  const { rerender } = render(
    <LocaleProvider initialLocale="zh">
      <LiveWinBar
        colors={["RED", "BLUE", "ORANGE", "WHITE"]}
        data={winPayload}
        onToggleHidden={onToggle}
      />
    </LocaleProvider>,
  );

  expect(screen.getByText("40%")).toBeInTheDocument();
  expect(screen.getByText("25%")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "隐藏" }));
  expect(onToggle).toHaveBeenCalledOnce();

  rerender(
    <LocaleProvider initialLocale="zh">
      <LiveWinBar
        colors={["RED", "BLUE", "ORANGE", "WHITE"]}
        data={winPayload}
        hidden
        onToggleHidden={onToggle}
      />
    </LocaleProvider>,
  );
  expect(screen.getByText(/胜率已隐藏/)).toBeInTheDocument();
});

test("WinRateChart and LuckSkillPanel render and seek plies", () => {
  const onSelectPly = vi.fn();
  render(
    <LocaleProvider initialLocale="zh">
      <WinRateChart
        colors={sampleTimeline.colors}
        points={sampleTimeline.points}
        humanColor="RED"
        currentPly={1}
        onSelectPly={onSelectPly}
      />
      <LuckSkillPanel
        timeline={sampleTimeline}
        report={null}
        onSelectPly={onSelectPly}
      />
    </LocaleProvider>,
  );

  expect(screen.getByLabelText("全场胜率走势图")).toBeInTheDocument();
  expect(screen.getByText("骰子运气排行榜")).toBeInTheDocument();
  expect(screen.getByText("共 1 次")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /最欧 #1/ }));
  expect(onSelectPly).toHaveBeenCalledWith(1);
});

test.each([1200, 480])("timeline seeks across a centered %ipx SVG", (width) => {
  const onSelectPly = vi.fn();
  const points = Array.from({ length: 101 }, (_, ply) => ({ ...sampleTimeline.points[0], ply }));
  const {container} = render(
    <LocaleProvider initialLocale="en">
      <WinRateChart colors={sampleTimeline.colors} points={points} onSelectPly={onSelectPly}/>
    </LocaleProvider>,
  );
  const svg = container.querySelector("svg")!;
  svg.getBoundingClientRect = () => new DOMRect(60, 0, width, 122);
  const scale = Math.min(width / 760, 122 / 128);
  for (const ply of [0, 50, 100]) {
    const clientX = 60 + (width - 760 * scale) / 2 + (38 + 708 * ply / 100) * scale;
    fireEvent.click(svg, {clientX, clientY: 60});
    expect(onSelectPly).toHaveBeenLastCalledWith(ply);
  }
});

test("i18n formatters translate actions, summaries, notices, and bot tiers", () => {
  expect(readableActionText("BUILD_SETTLEMENT 12", "zh")).toBe("建村庄 #12");
  expect(readableActionText("ROLL", "zh")).toBe("掷骰子");
  expect(translatePositionSummary("6 wheat · 9 wood, then road toward 8 brick", "zh")).toBe(
    "6 小麦 · 9 木材，连路朝向 8 砖块",
  );
  expect(translateNotice("Bundled LightGBM model expects 4 players; using the vp-share Baseline.", "zh")).toContain(
    "4 人局训练",
  );
  expect(botMeta("COACH_SEARCH", "Coach Search", "zh").tier).toBe("宗师");
  expect(botMeta("COACH_MODEL", "Coach Model", "en").tier).toBe("Master");
});
