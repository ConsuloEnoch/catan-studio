import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { TransformWrapper, TransformComponent } from "react-zoom-pan-pinch";
import memoize from "fast-memoize";
import { useMediaQuery, useTheme } from "@mui/material";

import useWindowSize from "../utils/useWindowSize";

import "./Board.scss";
import { store } from "../store";
import { isPlayersTurn } from "../utils/stateUtils";
import { postAction } from "../utils/apiClient";
import type { CatanState } from "../store";
import { useParams } from "react-router-dom";
import ACTIONS from "../actions";
import Board from "./Board";
import type {
  GameAction,
  MoveRobberAction,
  OpeningNodeScore,
  TileCoordinate,
} from "../utils/api.types";
import { robberActionsForTile } from "../utils/robber";
import RobberChoice from "../components/RobberChoice";
import type { BoardHighlight } from "../utils/boardTarget";

function buildNodeActions(state: CatanState) {
  if (!state.gameState) throw new Error("GameState is not ready!");

  if (!isPlayersTurn(state.gameState)) {
    return {};
  }

  const nodeActions: Record<number, GameAction> = {};
  const inInitialBuildPhase = state.gameState.is_initial_build_phase;
  if (inInitialBuildPhase) {
    state.gameState.current_playable_actions
      .filter((action) => action[1] === "BUILD_SETTLEMENT")
      .forEach((action) => {
        nodeActions[action[2]] = action;
      });
  } else if (state.isBuildingSettlement) {
    state.gameState.current_playable_actions
      .filter((action) => action[1] === "BUILD_SETTLEMENT")
      .forEach((action) => {
        nodeActions[action[2]] = action;
      });
  } else if (state.isBuildingCity) {
    state.gameState.current_playable_actions
      .filter((action) => action[1] === "BUILD_CITY")
      .forEach((action) => {
        nodeActions[action[2]] = action;
      });
  }
  return nodeActions;
}

function buildEdgeActions(state: CatanState) {
  if (!state.gameState) throw new Error("GameState is not ready!");
  if (!isPlayersTurn(state.gameState)) {
    return {};
  }

  const edgeActions: Record<`${number},${number}`, GameAction> = {};
  const inInitialBuildPhase = state.gameState.is_initial_build_phase;
  if (inInitialBuildPhase) {
    state.gameState.current_playable_actions
      .filter((action) => action[1] === "BUILD_ROAD")
      .forEach((action) => {
        edgeActions[`${action[2][0]},${action[2][1]}`] = action;
      });
  } else if (state.isBuildingRoad || state.isRoadBuilding) {
    state.gameState.current_playable_actions
      .filter((action) => action[1] === "BUILD_ROAD")
      .forEach((action) => {
        edgeActions[`${action[2][0]},${action[2][1]}`] = action;
      });
  }
  return edgeActions;
}

type ZoomableBoardProps = {
  replayMode: boolean;
  highlight?: BoardHighlight;
  hasRightDrawer?: boolean;
  bottomInset?: number;
  openingNodes?: OpeningNodeScore[];
  onHoverNode?: (nodeId: number | null) => void;
};

export default function ZoomableBoard({
  replayMode,
  highlight,
  hasRightDrawer = false,
  bottomInset = 136,
  openingNodes,
  onHoverNode,
}: ZoomableBoardProps) {
  const { gameId } = useParams();
  const { state, dispatch } = useContext(store);
  const { width, height } = useWindowSize();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [boxSize, setBoxSize] = useState<{ width: number; height: number } | null>(
    null,
  );
  const theme = useTheme();
  const desktop = useMediaQuery(theme.breakpoints.up("md"));
  const wide = useMediaQuery(theme.breakpoints.up("lg"));
  const leftInset = desktop ? 272 : 0;
  const rightInset = wide && (replayMode || hasRightDrawer) ? 356 : 0;
  const [show, setShow] = useState(false);
  const [robberChoices, setRobberChoices] = useState<MoveRobberAction[] | null>(
    null,
  );
  const gameState = state.gameState;

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 40 && rect.height > 40) {
        setBoxSize({ width: rect.width, height: rect.height });
      }
    };
    measure();
    if (typeof ResizeObserver === "undefined") {
      return;
    }
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [gameState?.game.id]);

  if (!gameState) throw new Error("GameState is not ready!");
  if (!gameId) throw new Error("expecting gameId in URL");

  const buildOnNodeClick = useCallback(
    memoize((_id, action) => async () => {
      if (action) {
        const next = await postAction(gameId, gameState.state_index, action);
        dispatch({ type: ACTIONS.SET_GAME_STATE, data: next });
      }
    }),
    [gameId, gameState.state_index, dispatch],
  );
  const buildOnEdgeClick = useCallback(
    memoize((_id, action) => async () => {
      if (action) {
        const next = await postAction(gameId, gameState.state_index, action);
        dispatch({ type: ACTIONS.SET_GAME_STATE, data: next });
      }
    }),
    [gameId, gameState.state_index, dispatch],
  );
  const playRobber = useCallback(
    (action: MoveRobberAction) => {
      setRobberChoices(null);
      postAction(gameId, gameState.state_index, action).then((next) => {
        dispatch({ type: ACTIONS.SET_GAME_STATE, data: next });
      });
    },
    [dispatch, gameId, gameState.state_index],
  );
  const handleTileClick = useCallback(
    (coordinate: TileCoordinate) => {
      if (!state.isMovingRobber) {
        return;
      }
      const matches = robberActionsForTile(
        gameState.current_playable_actions,
        coordinate,
      );
      if (matches.length > 1) {
        setRobberChoices(matches);
      } else if (matches.length === 1) {
        playRobber(matches[0]);
      }
    },
    [gameState.current_playable_actions, playRobber, state.isMovingRobber],
  );

  const nodeActions = replayMode ? {} : buildNodeActions(state);
  const edgeActions = replayMode ? {} : buildEdgeActions(state);
  const robberCoordinates = new Set(
    state.isMovingRobber
      ? gameState.current_playable_actions
          .filter((action) => action[1] === "MOVE_ROBBER")
          .map((action) => `${action[2][0]}`)
      : [],
  );

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setShow(true);
    }, 100);
    return () => window.clearTimeout(timer);
  }, []);

  if (!width || !height) return null;

  const boardW = boxSize ? boxSize.width : Math.max(240, width - leftInset - rightInset);
  const boardH = boxSize ? boxSize.height : Math.max(200, height - 58 - bottomInset);

  return (
    <TransformWrapper minScale={0.65} maxScale={2.4}>
      <div className="board-container" ref={containerRef}>
        <TransformComponent>
          <Board
            width={boardW}
            height={boardH}
            buildOnNodeClick={buildOnNodeClick}
            buildOnEdgeClick={buildOnEdgeClick}
            handleTileClick={handleTileClick}
            nodeActions={nodeActions}
            edgeActions={edgeActions}
            replayMode={replayMode}
            show={show}
            gameState={gameState}
            leftInset={0}
            rightInset={0}
            topInset={0}
            bottomInset={0}
            isMovingRobber={state.isMovingRobber}
            robberCoordinates={robberCoordinates}
            highlight={highlight}
            openingNodes={openingNodes}
            onHoverNode={onHoverNode}
          />
        </TransformComponent>
      </div>
      <RobberChoice
        actions={robberChoices}
        onChoose={playRobber}
        onClose={() => setRobberChoices(null)}
      />
    </TransformWrapper>
  );
}
