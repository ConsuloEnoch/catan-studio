import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import { LocaleProvider } from "../i18n";
import type { PlayerParam } from "../utils/apiClient";
import type { Room } from "../utils/rooms";
import RoomBotSeat from "./RoomBotSeat";

const player = (key: string, params: PlayerParam[] = []) => ({
  key,
  name: key,
  is_bot: true,
  source: "builtin",
  description: "",
  params,
});
const lobby: Room = {
  code: "ABCD2345",
  revision: 3,
  capacity: 4,
  vps: 10,
  players: { RED: "Me", BLUE: "Mai" },
  viewer: "RED",
  state: null,
  online: ["RED", "BLUE"],
  bots: {
    WHITE: {
      key: "COACH_SEARCH",
      params: { simulations: 12, gnn: true, know_resources: false },
    },
  },
  bot_options: {
    trained: true,
    gnn_available: true,
    players: [
      player("F"),
      player("W"),
      player("COACH_SEARCH", [
        {
          name: "simulations",
          type: "int",
          default: 24,
          min: 0,
          max: 128,
          help: "",
        },
        { name: "know_resources", type: "bool", default: true, help: "" },
        { name: "gnn", type: "bool", default: false, help: "" },
      ]),
    ],
  },
};

function renderSeats(room: Room) {
  const configure = vi.fn().mockResolvedValue(undefined);
  render(
    <LocaleProvider initialLocale="en">
      <ul>
        <RoomBotSeat
          room={room}
          index={2}
          color="ORANGE"
          configure={configure}
        />
        <RoomBotSeat
          room={room}
          index={3}
          color="WHITE"
          configure={configure}
        />
      </ul>
    </LocaleProvider>,
  );
  return configure;
}

afterEach(cleanup);

test("host edits only the selected bot with the single-player advanced controls", async () => {
  const user = userEvent.setup();
  const setBot = renderSeats(lobby);
  await user.click(
    screen.getByRole("button", { name: "Configure Orange bot" }),
  );
  const dialog = within(await screen.findByRole("dialog"));
  await user.click(
    dialog.getByRole("combobox", { name: "Difficulty and model for seat 3" }),
  );
  await user.click(await screen.findByRole("option", { name: /Coach Search/ }));
  expect(
    dialog.getByLabelText("Known opponent resources for seat 3"),
  ).toBeChecked();
  expect(dialog.getByLabelText("Use GNN for seat 3")).not.toBeChecked();
  await user.click(dialog.getByLabelText("Use GNN for seat 3"));
  await user.click(
    dialog.getByLabelText("Known opponent resources for seat 3"),
  );
  await user.click(dialog.getByLabelText("Advanced params"));
  const simulations = dialog.getByLabelText("simulations");
  await user.clear(simulations);
  await user.type(simulations, "129");
  expect(dialog.getByRole("button", { name: "Save bot" })).toBeDisabled();
  await user.clear(simulations);
  await user.type(simulations, "16");
  await user.click(dialog.getByRole("button", { name: "Save bot" }));
  expect(setBot).toHaveBeenCalledExactlyOnceWith("ORANGE", {
    key: "COACH_SEARCH",
    params: { gnn: true, know_resources: false, simulations: 16 },
  });
  expect(lobby.bots?.WHITE?.params.simulations).toBe(12);
});

test("reopens with saved parameters and allows releasing the seat", async () => {
  const user = userEvent.setup();
  const setBot = renderSeats(lobby);
  await user.click(screen.getByRole("button", { name: "Configure White bot" }));
  expect(screen.getByLabelText("Use GNN for seat 4")).toBeChecked();
  expect(
    screen.getByLabelText("Known opponent resources for seat 4"),
  ).not.toBeChecked();
  await user.click(screen.getByRole("button", { name: "Open to players" }));
  expect(setBot).toHaveBeenCalledExactlyOnceWith("WHITE", null);
});

test("guests see the chosen strategy without editing controls", () => {
  renderSeats({ ...lobby, viewer: "BLUE", bot_options: null });
  expect(screen.getByText(/GNN-S/)).toBeVisible();
  expect(screen.queryByRole("button")).toBeNull();
});
