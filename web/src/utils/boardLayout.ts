import type { Direction, PlacedTile } from "./api.types";
import { getNodeDelta, SQRT3, tilePixelVector } from "./coordinates";

// Same pairs as the engine's PORT_DIRECTION_TO_NODEREFS. Directions are
// relative to the *water* hex hosting the port, not its neighbouring land.
const shores = {
  WEST: ["NORTHWEST", "SOUTHWEST"],
  NORTHWEST: ["NORTH", "NORTHWEST"],
  NORTHEAST: ["NORTHEAST", "NORTH"],
  EAST: ["SOUTHEAST", "NORTHEAST"],
  SOUTHEAST: ["SOUTH", "SOUTHEAST"],
  SOUTHWEST: ["SOUTHWEST", "SOUTH"],
} as const;

export function portGeometry(direction: Direction, size: number) {
  if (direction === "NORTH" || direction === "SOUTH") return null;
  const ends = shores[direction].map((corner) =>
    getNodeDelta(corner, SQRT3 * size, 2 * size),
  );
  // A short distance in from the centre of the sea hex, along the
  // perpendicular bisector of the one edge shared by both trading nodes.
  const x = (ends[0][0] + ends[1][0]) * 0.09;
  const y = (ends[0][1] + ends[1][1]) * 0.09;
  return { x, y, ends };
}

export function fitBoard(tiles: PlacedTile[], width: number, height: number) {
  let halfWidth = 0;
  let halfHeight = 0;
  for (const { coordinate, tile } of tiles) {
    if (tile.type === "WATER") continue;
    const [x, y] = tilePixelVector(coordinate, 1, 0, 0);
    const port = tile.type === "PORT" && portGeometry(tile.direction, 1);
    // Allow for half a building at the outermost vertex, including cities.
    halfWidth = Math.max(
      halfWidth,
      port ? Math.abs(x + port.x) + 0.51 : Math.abs(x) + SQRT3 / 2 + 0.36,
    );
    halfHeight = Math.max(
      halfHeight,
      port ? Math.abs(y + port.y) + 0.57 : Math.abs(y) + 1.36,
    );
  }
  if (!halfWidth || !halfHeight) return 0;
  return Math.max(
    0,
    Math.min(width / (2 * halfWidth), height / (2 * halfHeight)),
  );
}
