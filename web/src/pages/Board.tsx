import classnames from "classnames";

import { fitBoard } from "../utils/boardLayout";
import type {
  GameAction,
  GameState,
  OpeningNodeScore,
  TileCoordinate,
} from "../utils/api.types";
import { sameEdge, type BoardHighlight } from "../utils/boardTarget";
import { useActionCue } from "../components/ActionFeedback";
import Tile from "./Tile";
import Node from "./Node";
import Edge, { toEdgeId, type EdgeId } from "./Edge";
import Robber from "./Robber";

import "./Board.scss";

type BoardProps = {
  width: number;
  height: number;
  buildOnNodeClick: (
    id: number,
    action?: GameAction,
  ) => React.MouseEventHandler<HTMLDivElement>;
  buildOnEdgeClick: (
    id: [number, number],
    action?: GameAction,
  ) => React.MouseEventHandler<HTMLDivElement>;
  handleTileClick: (coordinate: TileCoordinate) => void;
  nodeActions?: Record<number, GameAction>;
  edgeActions?: Record<EdgeId, GameAction>;
  replayMode: boolean;
  gameState: GameState;
  leftInset?: number;
  rightInset?: number;
  topInset?: number;
  bottomInset?: number;
  show: boolean;
  isMovingRobber: boolean;
  robberCoordinates?: Set<string>;
  highlight?: BoardHighlight;
  openingNodes?: OpeningNodeScore[];
  onHoverNode?: (nodeId: number | null) => void;
};

export default function Board({
  width,
  height,
  buildOnNodeClick,
  buildOnEdgeClick,
  handleTileClick,
  nodeActions,
  edgeActions,
  replayMode,
  gameState,
  leftInset = 0,
  rightInset = 0,
  topInset = 58,
  bottomInset = 138,
  show,
  isMovingRobber,
  robberCoordinates,
  highlight,
  openingNodes,
  onHoverNode,
}: BoardProps) {
  const cue = useActionCue();
  const action =
    !replayMode && cue?.index === gameState.state_index ? cue.action : null;
  const moving = action?.[1] === "MOVE_ROBBER";
  const containerHeight = height - topInset - bottomInset;
  const containerWidth = width - leftInset - rightInset;
  const center: [number, number] = [containerWidth / 2, containerHeight / 2];
  const size = fitBoard(gameState.tiles, containerWidth, containerHeight);
  if (!size) {
    return null;
  }

  const heatMap = new Map<number, OpeningNodeScore>();
  if (openingNodes && openingNodes.length > 0) {
    for (const item of openingNodes) {
      heatMap.set(item.node_id, item);
    }
  }
  const totalCandidates = openingNodes?.length ?? 0;

  const tiles = gameState.tiles.map(({ coordinate, tile }) => {
    const tileKey = `${coordinate}`;
    const spotlight = highlight?.tileKey === tileKey;
    const robber = tileKey === String(gameState.robber_coordinate);
    const rolled =
      action?.[1] === "ROLL" &&
      tile.type === "RESOURCE_TILE" &&
      tile.number === cue?.total;
    return (
      <Tile
        key={rolled ? tileKey + "-" + cue?.index : tileKey}
        effect={
          rolled
            ? robber
              ? "blocked"
              : "rolled"
            : moving && robber
              ? "raided"
              : undefined
        }
        center={center}
        coordinate={coordinate}
        tile={tile}
        size={size}
        flashing={spotlight || !!robberCoordinates?.has(tileKey)}
        spotlight={spotlight}
        onClick={
          !isMovingRobber || robberCoordinates?.has(`${coordinate}`)
            ? () => handleTileClick(coordinate)
            : undefined
        }
      />
    );
  });
  const nodes = Object.values(gameState.nodes).map(
    ({ color, building, direction, tile_coordinate, id }) => {
      const spotlight = highlight?.nodeId === id;
      const heatScore = heatMap.get(id);
      const heatPercentile =
        heatScore && totalCandidates > 1
          ? 1 - (heatScore.rank - 1) / (totalCandidates - 1)
          : 1;
      return (
        <Node
          id={id}
          landed={
            (action?.[1] === "BUILD_SETTLEMENT" ||
              action?.[1] === "BUILD_CITY") &&
            action[2] === id
          }
          key={id}
          center={center}
          size={size}
          coordinate={tile_coordinate}
          direction={direction}
          building={building}
          playable={!replayMode && !!nodeActions?.[id]}
          color={color}
          flashing={
            spotlight || (!replayMode && !!nodeActions && id in nodeActions)
          }
          spotlight={spotlight}
          heatScore={heatScore}
          heatPercentile={heatPercentile}
          onHover={onHoverNode}
          onClick={buildOnNodeClick(
            id,
            nodeActions ? nodeActions[id] : undefined,
          )}
        />
      );
    },
  );
  const edges = Object.values(gameState.edges).map(
    ({ color, direction, tile_coordinate, id }) => {
      const spotlight = sameEdge(id, highlight?.edgeId ?? null);
      return (
        <Edge
          landed={
            action?.[1] === "BUILD_ROAD" && toEdgeId(action[2]) === toEdgeId(id)
          }
          id={`${id[0]},${id[1]}`}
          key={`${id}`}
          center={center}
          size={size}
          coordinate={tile_coordinate}
          direction={direction}
          color={color}
          playable={!replayMode && !!edgeActions?.[toEdgeId(id)]}
          flashing={spotlight || (!!edgeActions && toEdgeId(id) in edgeActions)}
          spotlight={spotlight}
          onClick={buildOnEdgeClick(
            id,
            edgeActions ? edgeActions[toEdgeId(id)] : undefined,
          )}
        />
      );
    },
  );
  return (
    <div
      className={classnames("board", { show })}
      style={{ "--tile-radius": size + "px" } as React.CSSProperties}
    >
      {tiles}
      {edges}
      {nodes}
      <Robber
        onDesert={gameState.tiles.some(
          ({ tile, coordinate }) =>
            tile.type === "DESERT" &&
            String(coordinate) === String(gameState.robber_coordinate),
        )}
        moving={moving}
        alerted={action?.[1] === "ROLL" && cue?.total === 7}
        center={center}
        size={size}
        coordinate={gameState.robber_coordinate}
      />
    </div>
  );
}
