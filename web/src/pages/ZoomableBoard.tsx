import {
  memo,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  TransformWrapper,
  TransformComponent,
  useControls,
} from "react-zoom-pan-pinch";
import AddRoundedIcon from "@mui/icons-material/AddRounded";
import CenterFocusStrongRoundedIcon from "@mui/icons-material/CenterFocusStrongRounded";
import { useLocale } from "../i18n";
import memoize from "fast-memoize";
import { toEdgeId } from "./Edge";

import "./Board.scss";
import { store } from "../store";
import { isPlayersTurn } from "../utils/stateUtils";
import { usePlayAction } from "../hooks/usePlayAction";
import type { CatanState } from "../store";
import { useParams } from "react-router-dom";
import Board from "./Board";
import type {
  GameAction,
  GameState,
  MoveRobberAction,
  OpeningNodeScore,
  TileCoordinate,
} from "../utils/api.types";
import { robberActionsForTile } from "../utils/robber";
import RobberChoice from "../components/RobberChoice";
import type { BoardHighlight } from "../utils/boardTarget";

function ZoomButtons() {
  const { zoomIn, resetTransform } = useControls();
  const { isZh } = useLocale();
  return (
    <div className="board-zoom">
      <button
        type="button"
        aria-label={isZh ? "放大棋盘" : "Zoom in"}
        onClick={() => zoomIn(0.4, 120)}
      >
        <AddRoundedIcon fontSize="small" />
      </button>
      <button
        type="button"
        aria-label={isZh ? "还原棋盘" : "Reset zoom"}
        onClick={() => resetTransform(120)}
      >
        <CenterFocusStrongRoundedIcon fontSize="small" />
      </button>
    </div>
  );
}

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
  if (
    state.gameState.is_initial_build_phase ||
    state.isBuildingRoad ||
    state.isRoadBuilding
  ) {
    for (const action of state.gameState.current_playable_actions) {
      if (action[1] === "BUILD_ROAD") edgeActions[toEdgeId(action[2])] = action;
    }
  }
  return edgeActions;
}

type ZoomableBoardProps = {
  replayMode: boolean;
  replayState?: GameState;
  highlight?: BoardHighlight;
  hasRightDrawer?: boolean;
  bottomInset?: number;
  openingNodes?: OpeningNodeScore[];
  onHoverNode?: (nodeId: number | null) => void;
};

function ZoomableBoard({
  replayMode,
  replayState,
  highlight,
  openingNodes,
  onHoverNode,
}: ZoomableBoardProps) {
  const { gameId } = useParams();
  const { state } = useContext(store);
  const play = usePlayAction();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [boxSize, setBoxSize] = useState<{
    width: number;
    height: number;
  } | null>(null);
  const [robberChoices, setRobberChoices] = useState<MoveRobberAction[] | null>(
    null,
  );
  const gameState = replayState ?? state.gameState;

  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 40 && rect.height > 40) {
        setBoxSize((previous) =>
          previous?.width === rect.width && previous.height === rect.height
            ? previous
            : { width: rect.width, height: rect.height },
        );
      }
    };
    measure();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure);
      return () => window.removeEventListener("resize", measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [gameState?.game.id]);

  if (!gameState) throw new Error("GameState is not ready!");
  if (!gameId) throw new Error("expecting gameId in URL");

  const buildOnClick = useCallback(
    memoize((_id, action) => () => {
      if (action) void play(action);
    }),
    [play],
  );
  const playRobber = useCallback(
    (action: MoveRobberAction) => {
      setRobberChoices(null);
      void play(action);
    },
    [play],
  );
  const handleTileClick = useCallback(
    (coordinate: TileCoordinate) => {
      if (replayMode || !state.isMovingRobber) {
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
    [
      gameState.current_playable_actions,
      playRobber,
      state.isMovingRobber,
      replayMode,
    ],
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

  return (
    <TransformWrapper
      minScale={1}
      maxScale={3}
      panning={{ excluded: ["build-target"], velocityDisabled: true }}
      doubleClick={{ disabled: true }}
    >
      <div className="board-container" ref={containerRef}>
        <TransformComponent>
          {boxSize && (
            <Board
              width={boxSize.width}
              height={boxSize.height}
              buildOnNodeClick={buildOnClick}
              buildOnEdgeClick={buildOnClick}
              handleTileClick={handleTileClick}
              nodeActions={nodeActions}
              edgeActions={edgeActions}
              replayMode={replayMode}
              show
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
          )}
        </TransformComponent>
        {!replayMode && <ZoomButtons />}
      </div>
      <RobberChoice
        actions={robberChoices}
        onChoose={playRobber}
        onClose={() => setRobberChoices(null)}
      />
    </TransformWrapper>
  );
}

export default memo(ZoomableBoard);
