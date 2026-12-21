import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { LocaleProvider, readableActionText } from "../i18n";
import type { DiscardPlan } from "../utils/api.types";
import DiscardPlannerDialog from "./DiscardPlannerDialog";
import { DevelopmentOdds } from "./CoachAdvice";
import PlayerSetup from "./PlayerSetup";

afterEach(cleanup);

const plan: DiscardPlan = {
  state_index: 302,
  required: 6,
  combinations: 77,
  options: [
    {
      discard: ["WOOD", "WOOD", "WOOD", "BRICK", "BRICK", "SHEEP"],
      keep: ["WOOD", "BRICK", "WHEAT", "WHEAT", "ORE", "ORE", "ORE"],
      affords: ["city", "road"],
      win_probability: 0.872,
    },
  ],
};
const props = {
  open: true,
  onClose: vi.fn(),
  onConfirm: vi.fn(),
  remainingDiscardCount: 6,
  discardResourceCounts: { WOOD: 4, BRICK: 3, SHEEP: 1, WHEAT: 2, ORE: 3 },
};

test("Chinese advice gives both hands, and a late response never replaces manual picks", () => {
  const view = render(<DiscardPlannerDialog {...props} loadingPlan />);
  fireEvent.click(screen.getByRole("button", { name: "多弃 1 张矿石" }));
  view.rerender(<DiscardPlannerDialog {...props} plan={plan} />);
  expect(screen.getByText("已选 1 / 6 张")).toBeVisible();
  expect(screen.getByText("弃 6 张")).toBeVisible();
  expect(screen.getByText("留 7 张")).toBeVisible();
  expect(screen.getByText(/升级城市或修路/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "按方案填入" }));
  expect(screen.getByText("已选 6 / 6 张")).toBeVisible();
  expect(props.onConfirm).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "确认弃牌" }));
  expect(props.onConfirm).toHaveBeenCalledWith(plan.options[0].discard);
});

test("an impossible recommendation does not offer autofill", () => {
  render(
    <DiscardPlannerDialog
      {...props}
      plan={plan}
      discardResourceCounts={{ WOOD: 2, BRICK: 6 }}
    />,
  );
  expect(screen.queryByRole("button", { name: "按方案填入" })).toBeNull();
});

test("development estimates are labelled as marginal probabilities, not revealed cards", () => {
  render(
    <LocaleProvider initialLocale="zh">
      <DevelopmentOdds
        estimates={[
          {
            color: "ORANGE",
            count: 2,
            at_least_one: {
              KNIGHT: 0.785714,
              VICTORY_POINT: 0.42857,
              MONOPOLY: 0.0952,
              ROAD_BUILDING: 0.1857,
              YEAR_OF_PLENTY: 0.1857,
            },
          },
        ]}
      />
    </LocaleProvider>,
  );
  fireEvent.click(screen.getByText("对手发展卡推测"));
  expect(screen.getByText(/至少持有一张/)).toBeVisible();
  expect(screen.getByText("78.6%")).toBeVisible();
  expect(screen.getByText("42.9%")).toBeVisible();
});

test("individual discards identify the material in both languages", () => {
  expect(readableActionText("DISCARD_RESOURCE ORE", "zh")).toBe("弃 1 张矿石");
  expect(readableActionText("DISCARD_RESOURCE WHEAT", "en")).toBe(
    "Discard 1 Wheat",
  );
  expect(readableActionText("DISCARD_RESOURCE", "zh")).toBe("弃牌");
});

test.each(["COACH_MODEL", "COACH_SEARCH"])(
  "resource knowledge is visible and switchable for %s",
  (key) => {
    const change = vi.fn();
    render(
      <PlayerSetup
        color="RED"
        index={1}
        player={{ key, params: {} }}
        available={[
          {
            key,
            name: key,
            is_bot: true,
            description: "",
            source: "local",
            params: [
              { name: "know_resources", type: "bool", default: true, help: "" },
            ],
          },
        ]}
        humanKeys={new Set(["HUMAN"])}
        humanCount={1}
        canRemove={false}
        onPlayerChange={vi.fn()}
        onRemove={vi.fn()}
        onParamChange={change}
      />,
    );
    const box = screen.getByRole("checkbox", { name: "座位 2 知晓对手资源" });
    expect(box).toBeChecked();
    fireEvent.click(box);
    expect(change).toHaveBeenCalledWith("know_resources", false);
  },
);
