import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { GridLoader } from "react-spinners";
import { useSnackbar } from "notistack";
import AutoGraphRoundedIcon from "@mui/icons-material/AutoGraphRounded";
import LocalFireDepartmentRoundedIcon from "@mui/icons-material/LocalFireDepartmentRounded";
import PsychologyRoundedIcon from "@mui/icons-material/PsychologyRounded";

import ZoomableBoard from "./ZoomableBoard";
import ActionsToolbar from "./ActionsToolbar";
import LeftDrawer from "../components/LeftDrawer";
import RightDrawer from "../components/RightDrawer";
import StudioHeader from "../components/StudioHeader";
import LiveWinBar from "../components/LiveWinBar";
import AnalysisPanel from "../components/AnalysisPanel";
import WinRateChart from "../components/WinRateChart";
import { dispatchSnackbar } from "../components/Snackbar";
import { useLocale } from "../i18n";
import { store } from "../store";
import ACTIONS from "../actions";
import {
  type StateIndex,
  getAnalysis,
  getState,
  getTimeline,
  getWinProbabilities,
  postAction,
} from "../utils/apiClient";
import { getHumanColor } from "../utils/stateUtils";
import type {
  LiveAnalysis,
  OpeningNodeScore,
  TimelinePoint,
  WinProbabilitiesResponse,
} from "../utils/api.types";
import { loadPlayMode, savePlayMode, type PlayMode } from "../utils/playMode";
import { useSearchStream } from "../hooks/useSearchStream";
import { boardTarget } from "../utils/boardTarget";
import {
  loadPresentationDelay,
  savePresentationDelay,
} from "../utils/searchBudget";

import "./GameScreen.scss";

function GameScreen({ replayMode }: { replayMode: boolean }) {
  const { gameId, stateIndex } = useParams();
  const navigate = useNavigate();
  const { locale, isZh } = useLocale();
  const { state, dispatch } = useContext(store);
  const { enqueueSnackbar, closeSnackbar } = useSnackbar();

  const [isBotThinking, setIsBotThinking] = useState(false);
  const [playMode, setPlayMode] = useState<PlayMode>("challenge");
  const [analysis, setAnalysis] = useState<LiveAnalysis | null>(null);
  const [winResponse, setWinData] = useState<WinProbabilitiesResponse | null>(null);
  const [livePoints, setLivePoints] = useState<TimelinePoint[]>([]);
  const [showWinBarOverride, setShowWinBarOverride] = useState(false);
  const [heatmapEnabled, setHeatmapEnabled] = useState(true);
  const [rightTab, setRightTab] = useState<"coach" | "trend">("coach");
  const [hoverAction, setHoverAction] = useState<string | null>(null);
  const [presentationDelay, setPresentationDelay] = useState(
    loadPresentationDelay,
  );
  const botRequest = useRef<{ gameId: string } | null>(null);
  const activeGameId = useRef(gameId);
  const [loadedRoute, setLoadedRoute] = useState<string | null>(null);
  const [loadError, setLoadError] = useState(false);
  const route = `${gameId}/${stateIndex ?? "latest"}`;
  const ready = loadedRoute === route && state.gameState?.game.id === gameId;
  const winData = ready && winResponse?.state_index === state.gameState?.state_index
    ? winResponse : null;

  useEffect(() => {
    activeGameId.current = gameId;
    return () => {
      if (activeGameId.current === gameId) {
        activeGameId.current = undefined;
      }
      if (botRequest.current?.gameId === gameId) {
        botRequest.current = null;
      }
    };
  }, [gameId]);

  useEffect(() => {
    if (!gameId || replayMode) {
      setPlayMode("challenge");
      setAnalysis(null);
      setWinData(null);
      setLivePoints([]);
      setShowWinBarOverride(false);
      return;
    }
    const mode = loadPlayMode(gameId);
    setPlayMode(mode);
    setAnalysis(null);
    setWinData(null);
    setLivePoints([]);
    setShowWinBarOverride(false);
  }, [gameId, replayMode]);

  const changePlayMode = useCallback(
    (mode: PlayMode) => {
      if (!gameId) return;
      setPlayMode(mode);
      savePlayMode(gameId, mode);
      if (mode === "challenge") {
        setAnalysis(null);
        setShowWinBarOverride(false);
      } else {
        setRightTab("coach");
      }
    },
    [gameId],
  );

  const changePresentationDelay = useCallback((milliseconds: number) => {
    const next = Number.isFinite(milliseconds)
      ? Math.min(5000, Math.max(0, milliseconds))
      : 300;
    setPresentationDelay(next);
    savePresentationDelay(next);
  }, []);

  const coach = !replayMode && playMode === "coach";
  const winBarHidden = !coach && !replayMode && !showWinBarOverride;

  const { snapshot: search, stop, resume } = useSearchStream({
    gameId,
    enabled:
      ready && coach &&
      state.gameState?.game.id === gameId &&
      !state.gameState?.winning_color,
    stateIndex: state.gameState?.state_index,
  });
  const snapshot = search?.state_index === state.gameState?.state_index ? search : null;

  useEffect(() => {
    setHoverAction(null);
  }, [state.gameState?.state_index]);

  // Load initial timeline points once per game so live chart has full history.
  useEffect(() => {
    if (!gameId || !ready || !coach) return;
    let cancelled = false;
    Promise.resolve(getTimeline?.(gameId))
      .then((res) => {
        if (!cancelled && res?.points) {
          setLivePoints((current) => [
            ...res.points,
            ...current.filter((pt) => pt.ply > res.head_index),
          ]);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [ready, gameId, coach]);

  // Fetch all-seat normalized win probabilities & opening heatmap on each ply.
  useEffect(() => {
    if (
      !gameId ||
      winBarHidden || !ready || !state.gameState ||
      state.gameState.game.id !== gameId
    ) {
      return;
    }
    let cancelled = false;
    const ply = state.gameState.state_index;
    const turn = state.gameState.num_turns ?? 0;
    Promise.resolve(getWinProbabilities(gameId, ply))
      .then((res) => {
        if (cancelled || !res || res.state_index !== ply) return;
        setWinData(res);
        if (!replayMode) {
          setLivePoints((current) => {
            if (current.some((pt) => pt.ply === res.state_index)) {
              return current.map((pt) =>
                pt.ply === res.state_index
                  ? { ...pt, win_probs: res.win_probabilities }
                  : pt,
              );
            }
            const nextPoint: TimelinePoint = {
              ply: res.state_index,
              turn,
              actor: state.gameState?.current_color ?? null,
              action_type: null,
              detail: null,
              dice_total: null,
              played: null,
              win_probs: res.win_probabilities,
              luck_delta: {},
            };
            return [...current, nextPoint].sort((a, b) => a.ply - b.ply);
          });
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [winBarHidden, ready, gameId, replayMode, state.gameState?.game.id, state.gameState?.state_index]);

  useEffect(() => {
    if (
      !gameId ||
      replayMode ||
      playMode !== "coach" ||
      !ready ||
      !state.gameState ||
      state.gameState.game.id !== gameId ||
      state.gameState.winning_color
    ) {
      return;
    }
    let cancelled = false;
    setAnalysis(null);
    const ply = state.gameState.state_index;
    (async () => {
      try {
        const result = await getAnalysis(gameId, ply);
        if (!cancelled) {
          setAnalysis(result);
        }
      } catch {
        if (!cancelled) {
          setAnalysis(null);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [ready, gameId, replayMode, playMode, state.gameState]);

  useEffect(() => {
    if (!gameId) return;
    let cancelled = false;
    setLoadedRoute(null);
    setLoadError(false);
    setIsBotThinking(false);
    getState(gameId, stateIndex as StateIndex)
      .then((gameState) => {
        if (cancelled) return;
        if (gameState.game.id !== gameId) {
          setLoadError(true);
          return;
        }
        dispatch({ type: ACTIONS.SET_GAME_STATE, data: gameState });
        setLoadedRoute(route);
      })
      .catch(() => {
        if (!cancelled) setLoadError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [gameId, stateIndex, route, dispatch]);

  useEffect(() => {
    if (
      ready && gameId &&
      !replayMode &&
      state.gameState?.game.id === gameId &&
      state.gameState?.winning_color !== null &&
      state.gameState?.winning_color !== undefined
    ) {
      navigate(`/replays/${gameId}`, { replace: true });
    }
  }, [
    gameId,
    navigate,
    ready,
    replayMode,
    state.gameState?.game.id,
    state.gameState?.winning_color,
  ]);

  useEffect(() => {
    if (
      !ready || !state.gameState ||
      state.gameState.game.id !== gameId ||
      replayMode ||
      !gameId ||
      botRequest.current?.gameId === gameId
    ) {
      return;
    }
    if (
      state.gameState.bot_colors.includes(state.gameState.current_color) &&
      !state.gameState.winning_color
    ) {
      const request = { gameId };
      const expectedPly = state.gameState.state_index;
      botRequest.current = request;
      const finishRequest = () => {
        if (botRequest.current === request) {
          botRequest.current = null;
          setIsBotThinking(false);
        }
      };
      (async () => {
        setIsBotThinking(true);
        try {
          const nextState = await postAction(gameId, expectedPly);
          if (activeGameId.current !== gameId) {
            finishRequest();
            return;
          }
          setTimeout(() => {
            if (
              activeGameId.current !== gameId ||
              botRequest.current !== request
            ) {
              finishRequest();
              return;
            }
            finishRequest();
            dispatch({ type: ACTIONS.SET_GAME_STATE, data: nextState });
            if (getHumanColor(nextState)) {
              dispatchSnackbar(enqueueSnackbar, closeSnackbar, nextState, locale);
            }
          }, presentationDelay);
        } catch {
          if (botRequest.current === request) setLoadError(true);
          finishRequest();
        }
      })();
    }
  }, [
    gameId,
    ready,
    replayMode,
    state.gameState,
    dispatch,
    enqueueSnackbar,
    closeSnackbar,
    presentationDelay,
    locale,
  ]);

  // Merge live progressive search updates into opening heatmap badges when active.
  const openingNodesForBoard: OpeningNodeScore[] | undefined = useMemo(() => {
    if (!heatmapEnabled || !winData?.is_opening_settlement) {
      return undefined;
    }
    if (!coach && !replayMode) {
      return undefined;
    }
    const base = winData.opening_nodes;
    if (!snapshot || snapshot.source !== "search") {
      return base;
    }
    const searchMap = new Map(
      snapshot.lines.map((line) => [line.action, line]),
    );
    const updated = base.map((item) => {
      const hit = searchMap.get(item.action);
      return hit
        ? { ...item, win_probability: hit.win_probability, loss: hit.loss }
        : item;
    });
    updated.sort((a, b) => b.win_probability - a.win_probability || a.rank - b.rank);
    return updated.map((item, idx) => ({ ...item, rank: idx + 1 }));
  }, [heatmapEnabled, winData, coach, replayMode, snapshot]);

  const handleHoverNode = useCallback((nodeId: number | null) => {
    setHoverAction(nodeId !== null ? `BUILD_SETTLEMENT ${nodeId}` : null);
  }, []);

  if (loadError) {
    return (
      <main className="studio-loading" role="alert">
        {isZh ? "对局已变化或读取失败。" : "Game changed or could not be loaded."}
        <button onClick={() => window.location.reload()}>{isZh ? "重新加载" : "Reload"}</button>
      </main>
    );
  }
  if (!ready || !state.gameState) {
    return (
      <main className="studio-loading">
        <GridLoader color="#e0b354" size={20} />
      </main>
    );
  }

  const gameState = state.gameState;
  const stageBadge = gameState.is_initial_build_phase
    ? isZh
      ? "开局选点阶段"
      : "Opening Setup"
    : isZh
      ? `第 ${gameState.num_turns ?? 0} 回合`
      : `Turn ${gameState.num_turns ?? 0}`;

  const humanColor = getHumanColor(gameState);

  return (
    <main className={`game-screen ${coach ? "has-right-drawer" : ""}`}>
      <StudioHeader
        badge={stageBadge}
        center={
          <LiveWinBar
            colors={gameState.colors}
            data={winData}
            hidden={winBarHidden}
            onToggleHidden={
              !coach && !replayMode
                ? () => setShowWinBarOverride((v) => !v)
                : undefined
            }
          />
        }
        actions={
          !replayMode ? (
            <>
              {gameState.is_initial_build_phase && (
                <button
                  type="button"
                  className={`studio-action-btn ${
                    heatmapEnabled && coach ? "is-active" : ""
                  }`}
                  onClick={() => {
                    if (!coach) {
                      changePlayMode("coach");
                      setHeatmapEnabled(true);
                    } else {
                      setHeatmapEnabled((v) => !v);
                    }
                  }}
                >
                  <LocalFireDepartmentRoundedIcon fontSize="small" />
                  <span>{isZh ? "热力图" : "Heatmap"}</span>
                </button>
              )}
              <button
                type="button"
                className={`studio-action-btn ${coach ? "is-active" : ""}`}
                onClick={() => {
                  if (!coach) {
                    changePlayMode("coach");
                    dispatch({ type: ACTIONS.SET_RIGHT_DRAWER_OPENED, data: true });
                  } else {
                    changePlayMode("challenge");
                    dispatch({ type: ACTIONS.SET_RIGHT_DRAWER_OPENED, data: false });
                  }
                }}
              >
                <PsychologyRoundedIcon fontSize="small" />
                <span>
                  {coach
                    ? isZh
                      ? "教练已开"
                      : "Coach On"
                    : isZh
                      ? "实时教练"
                      : "Coach"}
                </span>
              </button>
              <button
                type="button"
                className="studio-action-btn"
                onClick={() => navigate(`/replays/${gameId}`)}
              >
                <AutoGraphRoundedIcon fontSize="small" />
                <span>{isZh ? "复盘" : "Review"}</span>
              </button>
            </>
          ) : undefined
        }
      />

      <div className="game-workspace">
        <div className="board-stage">
          <ZoomableBoard
            replayMode={replayMode}
            hasRightDrawer={coach}
            highlight={boardTarget(hoverAction)}
            openingNodes={openingNodesForBoard}
            onHoverNode={handleHoverNode}
          />
          <ActionsToolbar
            isBotThinking={isBotThinking}
            replayMode={replayMode}
            analysis={coach ? analysis : null}
          />
        </div>
      </div>

      <LeftDrawer
        winData={winData}
        hideWinRate={winBarHidden}
        playMode={replayMode ? undefined : playMode}
        onPlayModeChange={replayMode ? undefined : changePlayMode}
        presentationDelay={replayMode ? undefined : presentationDelay}
        onPresentationDelay={replayMode ? undefined : changePresentationDelay}
      />

      {coach && (
        <RightDrawer>
          <div className="drawer-tabs">
            <button
              type="button"
              className={rightTab === "coach" ? "is-active" : ""}
              onClick={() => setRightTab("coach")}
            >
              {isZh ? "行动建议" : "Coach"}
            </button>
            <button
              type="button"
              className={rightTab === "trend" ? "is-active" : ""}
              onClick={() => setRightTab("trend")}
            >
              {isZh ? "实时走势" : "Win Trend"}
            </button>
          </div>
          <div className="drawer-tab-body">
            {rightTab === "coach" ? (
              <AnalysisPanel
                analysis={analysis}
                snapshot={snapshot}
                openingNodes={winData?.opening_nodes}
                onStop={stop}
                onResume={resume}
                onHoverAction={setHoverAction}
              />
            ) : (
              <div className="live-trend-wrap">
                <header className="panel-heading">
                  <h3>{isZh ? "本局胜率走势" : "Live Win Trend"}</h3>
                  <p>
                    {isZh
                      ? "随着对局推进自动记录各席位胜率变化。"
                      : "Tracks each seat's win probability as the game unfolds."}
                  </p>
                </header>
                <WinRateChart
                  colors={gameState.colors}
                  points={livePoints}
                  humanColor={humanColor || undefined}
                  currentPly={gameState.state_index}
                  compact
                />
              </div>
            )}
          </div>
        </RightDrawer>
      )}
    </main>
  );
}

export default GameScreen;
