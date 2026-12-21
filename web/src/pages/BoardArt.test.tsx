import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import BoardTheme from "../components/BoardTheme";
import { RESOURCE_ORDER } from "../utils/resources";
import { fitBoard, portGeometry } from "../utils/boardLayout";
import type { Direction, PlacedTile } from "../utils/api.types";
import { SQRT3, tilePixelVector } from "../utils/coordinates";
import Tile, { NumberToken, numberToPips } from "./Tile";

afterEach(() => {
  cleanup();
  localStorage.removeItem("catan-studio.board-theme");
  delete document.documentElement.dataset.boardTheme;
});

test("tokens have one mark per producing dice combination, independent of font and skin", () => {
  const { container, rerender } = render(<NumberToken number={2} />);
  for (let sum = 2; sum <= 12; sum++) {
    let combinations = 0;
    for (let a = 1; a <= 6; a++) {
      for (let b = 1; b <= 6; b++) {
        if (a + b === sum && sum !== 7) combinations++;
      }
    }
    rerender(<NumberToken number={sum} />);
    expect(container.querySelectorAll(".pips svg")).toHaveLength(combinations);
    expect(!!container.querySelector(".number-token-red")).toBe(
      sum === 6 || sum === 8,
    );
  }
  for (const invalid of [1, 13, 6.5, NaN])
    expect(numberToPips(invalid)).toBe(0);
});

// Coordinates of the LAND hex across each port edge, relative to the port.
// Its two vertices at unit distance from the water centre must be the pier tips.
const neighbours: Array<[Direction, number, number]> = [
  ["WEST", -1, 0],
  ["NORTHWEST", 0, -1],
  ["NORTHEAST", 1, -1],
  ["EAST", 1, 0],
  ["SOUTHEAST", 0, 1],
  ["SOUTHWEST", -1, 1],
];

test("both pier tips touch exactly the two vertices shared with the facing land hex", () => {
  for (const [direction, q, r] of neighbours) {
    for (const size of [29.5, 60, 136]) {
      const [x, y] = tilePixelVector([q, -q - r, r], size, 0, 0);
      const { ends, x: cx, y: cy } = portGeometry(direction, size)!;
      const [a, b] = ends;
      expect(Math.hypot(a[0] - b[0], a[1] - b[1])).toBeCloseTo(size);
      for (const [px, py] of ends) {
        expect(Math.hypot(px, py)).toBeCloseTo(size);
        expect(Math.hypot(px - x, py - y)).toBeCloseTo(size);
      }
      expect(cx * x + cy * y).toBeGreaterThan(0);
      expect(cx * y - cy * x).toBeCloseTo(0);
    }
  }
  expect(portGeometry("NORTH", 30)).toBeNull();
  expect(portGeometry("SOUTH", 30)).toBeNull();
});

test("ports use the actual resource for rates and art, with no docks on empty sea", () => {
  const props = {
    coordinate: [1, -1, 0] as [number, number, number],
    center: [200, 200] as [number, number],
    size: 50,
    flashing: false,
  };
  const { container, rerender } = render(
    <Tile {...props} tile={{ type: "WATER" }} />,
  );
  expect(container.querySelector(".port")).toBeNull();
  for (const resource of [...RESOURCE_ORDER, null]) {
    rerender(
      <Tile
        {...props}
        tile={{ type: "PORT", id: 7, direction: "WEST", resource }}
      />,
    );
    expect(container.querySelector(".port")).toHaveTextContent(
      resource ? "2:1" : "3:1",
    );
    expect(container.querySelectorAll(".port-pier")).toHaveLength(2);
    expect(container.querySelector(".port")).toHaveAttribute(
      "data-resource",
      resource ?? "ANY",
    );
    if (resource)
      expect(container.querySelector(".card-art")).toHaveAttribute(
        "data-face",
        resource,
      );
    else expect(container.querySelector(".port-ship")).toBeInTheDocument();
    expect(container.querySelector(".number-token")).toBeNull();
  }
});

test("all standard ports fit a portrait, landscape and desktop play area", () => {
  const outerRing: [number, number, Direction][] = [
    [3, 0, "WEST"],
    [1, 2, "NORTHWEST"],
    [-1, 3, "NORTHWEST"],
    [-3, 3, "NORTHEAST"],
    [-3, 1, "EAST"],
    [-2, -1, "EAST"],
    [0, -3, "SOUTHEAST"],
    [2, -3, "SOUTHWEST"],
    [3, -2, "SOUTHWEST"],
  ];
  const ports: PlacedTile[] = outerRing.map(([q, r, direction], id) => ({
    coordinate: [q, -q - r, r],
    tile: {
      id,
      type: "PORT",
      resource: null,
      direction,
    },
  }));
  for (const [w, h] of [
    [320, 440],
    [690, 149],
    [624, 702],
  ]) {
    const size = fitBoard(ports, w, h);
    expect(size).toBeGreaterThan(0);
    for (const { tile, coordinate } of ports) {
      if (tile.type !== "PORT") throw new Error();
      const [x, y] = tilePixelVector(coordinate, size, 0, 0);
      const port = portGeometry(tile.direction, size)!;
      expect(Math.abs(x + port.x) + size * 0.41).toBeLessThan(w / 2);
      expect(Math.abs(y + port.y) + size * 0.5).toBeLessThan(h / 2);
    }
    expect(SQRT3 * size * 5).toBeLessThan(w);
  }
});

test("previewing does not commit a theme, applying persists it across screens", () => {
  const first = render(<BoardTheme />);
  const html = document.documentElement;
  expect(html.dataset.boardTheme).toBe("mucha");
  fireEvent.click(screen.getByRole("button", { name: "棋盘主题" }));
  for (const name of ["未来主义", "极简主义"]) {
    fireEvent.click(screen.getByRole("button", { name }));
    expect(html.dataset.boardTheme).toBe("mucha");
  }
  fireEvent.click(screen.getByRole("button", { name: "应用主题" }));
  expect(html.dataset.boardTheme).toBe("minimal");
  first.unmount();
  render(<BoardTheme />);
  expect(html.dataset.boardTheme).toBe("minimal");
});
