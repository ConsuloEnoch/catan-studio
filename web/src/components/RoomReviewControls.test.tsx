import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useRoomReview } from "../hooks/useRoomReview";
import { LocaleProvider } from "../i18n";
import { enterRoom, type RoomReport } from "../utils/rooms";
import RoomReviewControls from "./RoomReviewControls";

const post = vi.hoisted(() => vi.fn());
vi.mock("axios", () => ({ default: { post, isAxiosError: () => true } }));
const code = "ABC234DE";
const endpoint = "/api/rooms/" + code + "/review";
const immediate: RoomReport = {
  report_id: "initial",
  strategy: "immediate",
  simulations: 0,
  version: "v2",
  status: "complete",
  complete: true,
  head_index: 300,
  through_index: 300,
  decisions: [{ seat: "RED", ply: 17, loss: 0.14, grade: "blunder" }],
  options: { search: true, gnn: true, version: "v2" },
  reports: [],
};
const deep: RoomReport = {
  ...immediate,
  report_id: "advanced",
  strategy: "gnn",
  simulations: 12,
  complete: false,
  status: "running",
  through_index: 21,
  decisions: [{ seat: "RED", ply: 6, loss: 0.03, grade: "mistake" }],
};

function Probe({ host = true }: { host?: boolean }) {
  const review = useRoomReview(code);
  return (
    <LocaleProvider initialLocale="en">
      <RoomReviewControls
        key={review.report.report_id}
        review={review}
        host={host}
      />
      <output>
        Reviewed {review.report.decisions?.map((d) => d.ply).join(",")}
      </output>
    </LocaleProvider>
  );
}

beforeEach(async () => {
  post.mockResolvedValueOnce({ data: { code, token: "seat-token" } });
  await enterRoom("Player", { code });
  post.mockClear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  post.mockReset();
  localStorage.clear();
});

test("the host can choose GNN planning and configure its budget independently of the game bots", async () => {
  post
    .mockResolvedValueOnce({ data: immediate })
    .mockResolvedValueOnce({ data: deep });
  render(<Probe />);
  fireEvent.click(await screen.findByRole("button", { name: "Select model" }));
  const dialog = within(await screen.findByRole("dialog"));
  fireEvent.click(dialog.getByRole("button", { name: /GNN-S Grandmaster/ }));
  const budget = dialog.getByRole("spinbutton");
  expect(budget).toHaveValue(24);
  fireEvent.change(budget, { target: { value: "129" } });
  const submit = dialog.getByRole("button", { name: "Generate and share" });
  expect(submit).toBeDisabled();
  fireEvent.change(budget, { target: { value: "12" } });
  fireEvent.click(submit);
  expect(await screen.findByText("Reviewed 6")).toBeVisible();
  expect(screen.queryByText("Reviewed 17")).toBeNull();
  expect(screen.getByRole("progressbar")).toHaveAttribute("value", "21");
  expect(post).toHaveBeenLastCalledWith(
    endpoint + "/select",
    { strategy: "gnn", simulations: 12 },
    expect.objectContaining({
      headers: { Authorization: "Bearer seat-token" },
    }),
  );
});

test("guests follow a new report even after the old one completed, with no editing controls", async () => {
  vi.useFakeTimers();
  post
    .mockResolvedValueOnce({ data: immediate })
    .mockResolvedValueOnce({ data: { unchanged: true } })
    .mockResolvedValueOnce({ data: deep });
  render(<Probe host={false} />);
  await act(async () => {});
  expect(screen.getByText("Reviewed 17")).toBeVisible();
  await act(() => vi.advanceTimersByTimeAsync(4000));
  expect(post).toHaveBeenLastCalledWith(
    endpoint,
    {},
    expect.objectContaining({
      params: expect.objectContaining({ known: "initial", watch: 1 }),
    }),
  );
  expect(screen.getByText("Reviewed 17")).toBeVisible();
  await act(() => vi.advanceTimersByTimeAsync(4000));
  expect(screen.getByText("Reviewed 6")).toBeVisible();
  expect(screen.getByText(/GNN-S Grandmaster/)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Select model" })).toBeNull();
  expect(post.mock.calls.every((args) => args[0] === endpoint)).toBe(true);
});

test("unsupported GNN is disabled but an archived report can be selected by id", async () => {
  post
    .mockResolvedValueOnce({
      data: {
        ...immediate,
        options: { search: true, gnn: false, version: "v2" },
        reports: [
          { ...deep, status: "complete", complete: true, through_index: 300 },
        ],
      },
    })
    .mockResolvedValueOnce({
      data: { ...deep, status: "complete", complete: true, through_index: 300 },
    });
  render(<Probe />);
  fireEvent.click(await screen.findByRole("button", { name: "Select model" }));
  const dialog = within(await screen.findByRole("dialog"));
  expect(
    dialog.getByRole("button", { name: /Requires a standard/ }),
  ).toBeDisabled();
  const search = dialog.getByRole("button", { name: /Grandmaster search/ });
  expect(search).toBeEnabled();
  fireEvent.click(dialog.getByRole("button", { name: /View/ }));
  expect(post).toHaveBeenLastCalledWith(
    endpoint + "/select",
    { report_id: "advanced" },
    expect.anything(),
  );
  expect(await screen.findByText("Reviewed 6")).toBeVisible();
});

test("interrupted progress reads reconnect without issuing a second search", async () => {
  vi.useFakeTimers();
  post
    .mockResolvedValueOnce({ data: deep })
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({
      data: { ...deep, complete: true, status: "complete", through_index: 300 },
    });
  render(<Probe host={false} />);
  await act(async () => {});
  await act(() => vi.advanceTimersByTimeAsync(1000));
  expect(screen.getByRole("alert")).toBeVisible();
  await act(() => vi.advanceTimersByTimeAsync(3000));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByRole("progressbar")).toBeNull();
  expect(post.mock.calls.map((args) => args[0])).toEqual([
    endpoint,
    endpoint,
    endpoint,
  ]);
});

test("a paused job continues its own version and does not request a fresh analysis", async () => {
  post
    .mockResolvedValueOnce({ data: { ...deep, status: "paused" } })
    .mockResolvedValueOnce({ data: deep });
  render(<Probe />);
  fireEvent.click(await screen.findByRole("button", { name: "Resume" }));
  expect(await screen.findByText(/Analyzing/)).toBeVisible();
  expect(post).toHaveBeenLastCalledWith(
    endpoint + "/select",
    { report_id: "advanced" },
    expect.anything(),
  );
});
