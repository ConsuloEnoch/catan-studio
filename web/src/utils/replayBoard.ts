import type { Building, Color, GameState } from "./api.types";
import { toEdgeId } from "../pages/Edge";

// Board changes are public. Derive them from the already redacted log so that
// moving the playhead never needs a server round trip or a full private state.
export function replayBoard(game: GameState, ply: number): GameState {
  const buildings = new Map<number, { color: Color; building: Building }>();
  const roads = new Map<string, Color>();
  let robber =
    game.tiles.find((t) => t.tile.type === "DESERT")?.coordinate ??
    game.robber_coordinate;
  const records = game.action_records.slice(0, ply);
  for (const [[color, type, value]] of records) {
    if (type === "BUILD_SETTLEMENT" || type === "BUILD_CITY") {
      buildings.set(value, {
        color,
        building: type === "BUILD_CITY" ? "CITY" : "SETTLEMENT",
      });
    } else if (type === "BUILD_ROAD") roads.set(toEdgeId(value), color);
    else if (type === "MOVE_ROBBER") robber = value[0];
  }
  return {
    ...game,
    state_index: ply,
    action_records: records,
    current_playable_actions: [],
    winning_color: ply === game.state_index ? game.winning_color : null,
    robber_coordinate: robber,
    nodes: Object.fromEntries(
      Object.entries(game.nodes).map(([key, node]) => [
        key,
        {
          ...node,
          ...(buildings.get(node.id) ?? { color: null, building: null }),
        },
      ]),
    ),
    edges: game.edges.map((edge) => ({
      ...edge,
      color: roads.get(toEdgeId(edge.id)) ?? null,
    })),
  };
}
