import { deferVisual, cancelVisual } from "virtual:studio-gesture";
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { GridLoader } from "react-spinners";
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
import { DiscardChoice } from "../components/CoachAdvice";
import { PrivateTurn, StrategySwitch } from "../components/CoachStrategy";
import { supportsGnn, useCoachInfo, useCoachStrategy } from "../hooks/useCoachStrategy";
import WinRateChart from "../components/WinRateChart";
import { ActionFeedback } from "../components/ActionFeedback";
import ActionStrip from "../components/ActionStrip";
import { useLocale } from "../i18n";
import { store } from "../store";
import ACTIONS from "../actions";
import {
  type StateIndex,
  branchGame,
  getAnalysis,
  getState,
  getTimeline,
  getWinProbabilities,
  postAction,
} from "../utils/apiClient";
import { getHumanColor, isPlayersTurn } from "../utils/stateUtils";
import type {
  LiveAnalysis,
  OpeningNodeScore,
  TimelinePoint,
  WinProbabilitiesResponse,
} from "../utils/api.types";
import { loadPlayMode, savePlayMode, type PlayMode } from "../utils/playMode";
import { useSearchStream } from "../hooks/useSearchStream";
import { boardTarget } from "../utils/boardTarget";
import { loadPresentationDelay, savePresentationDelay } from "../utils/searchBudget";

import "./GameScreen.scss";

import { ClassicNotice } from "@table/Motion";

function GameScreen({ replayMode }: { replayMode: boolean }) {
  const { gameId, stateIndex } = useParams();
  const navigate = useNavigate();
  const { isZh } = useLocale();
  const { state, dispatch } = useContext(store);

  const [isBotThinking, setIsBotThinking] = useState(false);
  const [playMode, setPlayMode] = useState<PlayMode>("challenge");
  const [analysisResult, setAnalysis] = useState<{
    key: string;
    data: LiveAnalysis;
  } | null>(null);
  const [failedAnalysis, setFailedAnalysis] = useState("");
  const [discardIndex, selectDiscard] = useState(0);
  const [branching, setBranching] = useState(false);
  const [branchError, setBranchError] = useState(false);
  const [winResponse, setWinData] = useState<WinProbabilitiesResponse | null>(null);
  const [livePoints, setLivePoints] = useState<TimelinePoint[]>([]);
  const [showWinBarOverride, setShowWinBarOverride] = useState(false);
  const [heatmapEnabled, setHeatmapEnabled] = useState(true);
  const [rightTab, setRightTab] = useState<"coach" | "trend">("coach");
  const [hoverAction, setHoverAction] = useState<string | null>(null);
  const [presentationDelay, setPresentationDelay] = useState(loadPresentationDelay);
  const botRequest = useRef<{ gameId: string } | null>(null);
  const activeGameId = useRef(gameId);
  const [loadedRoute, setLoadedRoute] = useState<string | null>(null);
  const [loadError, setLoadError] = useState(false);
  const route = `${gameId}/${stateIndex ?? "latest"}`;
  const ready = loadedRoute === route && state.gameState?.game.id === gameId;
  const winData =
    ready && winResponse?.state_index === state.gameState?.state_index ? winResponse : null;

  useEffect(() => {
    activeGameId.current = gameId;
    return () => {
      if (activeGameId.current === gameId) {
        activeGameId.current = undefined;
      }
      cancelVisual(botRequest);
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
    const next = Number.isFinite(milliseconds) ? Math.min(5000, Math.max(0, milliseconds)) : 300;
    setPresentationDelay(next);
    savePresentationDelay(next);
  }, []);

  const coach = !replayMode && playMode === "coach";
  const info = useCoachInfo(coach);
  const supported = supportsGnn(state.gameState);
  const { strategy, select } = useCoachStrategy(gameId, Boolean(supported && info?.gnn_available));
  const unavailable = !replayMode && state.gameState?.version_available === false;
  const publicPosition =
    ready &&
    Boolean(
      state.gameState && (isPlayersTurn(state.gameState) || state.gameState.is_initial_build_phase),
    );
  const canAnalyze = publicPosition && coach && !unavailable && !state.gameState?.winning_color;
  const analysisKey = `${gameId}/${state.gameState?.state_index}/${strategy}`;
  const analysis = canAnalyze && analysisResult?.key === analysisKey ? analysisResult.data : null;
  const winBarHidden = !coach && !replayMode && !showWinBarOverride;
  const isOpeningSettlement = Boolean(
    state.gameState?.is_initial_build_phase &&
    state.gameState?.current_prompt === "BUILD_INITIAL_SETTLEMENT",
  );

  const {
    snapshot: search,
    stop,
    resume,
  } = useSearchStream({
    gameId,
    strategy,
    enabled: canAnalyze && !isOpeningSettlement && state.gameState?.current_prompt !== "DISCARD",
    stateIndex: state.gameState?.state_index,
  });
  const snapshot =
    !isOpeningSettlement && search?.state_index === state.gameState?.state_index ? search : null;

  useEffect(() => {
    setHoverAction(null);
    selectDiscard(0);
  }, [analysisKey]);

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
    if (!gameId || winBarHidden || !ready || !state.gameState || state.gameState.game.id !== gameId) {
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
                pt.ply === res.state_index ? { ...pt, win_probs: res.win_probabilities } : pt,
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
  }, [
    winBarHidden,
    ready,
    gameId,
    replayMode,
    state.gameState?.game.id,
    state.gameState?.state_index,
  ]);

  useEffect(() => {
    if (!gameId || !canAnalyze || !state.gameState) {
      return;
    }
    let cancelled = false;
    setAnalysis(null);
    setFailedAnalysis("");
    const ply = state.gameState.state_index;
    (async () => {
      try {
        const result =
          strategy === "gnn"
            ? await getAnalysis(gameId, ply, strategy)
            : await getAnalysis(gameId, ply);
        if (!cancelled) {
          setAnalysis({ key: analysisKey, data: result });
        }
      } catch {
        if (!cancelled) {
          setAnalysis(null);
          setFailedAnalysis(analysisKey);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [canAnalyze, gameId, strategy, analysisKey, state.gameState]);

  useEffect(() => {
    if (!gameId) return;
    let cancelled = false;
    setLoadedRoute(null);
    setLoadError(false);
    setBranchError(false);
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
      ready &&
      gameId &&
      !replayMode &&
      state.gameState?.game.id === gameId &&
      state.gameState?.winning_color !== null &&
      state.gameState?.winning_color !== undefined
    ) {
      navigate(`/replays/${gameId}`, { replace: true });
    }
  }, [gameId, navigate, ready, replayMode, state.gameState?.game.id, state.gameState?.winning_color]);

  useEffect(() => {
    if (
      !ready ||
      !state.gameState ||
      state.gameState.game.id !== gameId ||
      replayMode ||
      unavailable ||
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
          setTimeout(
            () => {
              const display = () => {
                if (activeGameId.current !== gameId || botRequest.current !== request) {
                  finishRequest();
                  return;
                }
                finishRequest();
                dispatch({ type: ACTIONS.SET_GAME_STATE, data: nextState });
              };
              if (!deferVisual(botRequest, display)) display();
            },
            nextState.version_available === false || presentationDelay === 0
              ? 0
              : presentationDelay *
                  ([
                    "END_TURN",
                    "MOVE_ROBBER",
                    "PLAY_KNIGHT_CARD",
                    "PLAY_ROAD_BUILDING",
                    "PLAY_MONOPOLY",
                    "PLAY_YEAR_OF_PLENTY",
                  ].includes(state.gameState?.action_records.at(-1)?.[0][1] ?? "")
                    ? 1.38
                    : 1),
          );
        } catch {
          if (botRequest.current === request) setLoadError(true);
          finishRequest();
        }
      })();
    }
  }, [gameId, ready, replayMode, state.gameState, dispatch, presentationDelay, unavailable]);

  // Keep opening heatmap badges locked to the board heuristic instead of raw GBDT search.
  const openingNodesForBoard: OpeningNodeScore[] | undefined = useMemo(() => {
    if (!heatmapEnabled || !winData?.is_opening_settlement) {
      return undefined;
    }
    if (!publicPosition || (!coach && !replayMode)) {
      return undefined;
    }
    return winData.opening_nodes;
  }, [heatmapEnabled, winData, coach, replayMode, publicPosition]);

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
  if (unavailable && gameId) {
    const fork = async () => {
      setBranching(true);
      setBranchError(false);
      try {
        const result = await branchGame(gameId, gameState.state_index, true);
        if (activeGameId.current === gameId) navigate(`/games/${result.game_id}`);
      } catch {
        setBranchError(true);
        setBranching(false);
      }
    };
    return (
      <main className="studio-loading version-blocked">
        <p role="alert">
          {isZh
            ? "原模型不可用。恢复对应版本后可续局，或另存为稳定版分叉。"
            : "The original model is unavailable. Restore it to resume or create a stable branch."}
        </p>
        <button
          className="studio-action-btn is-primary"
          type="button"
          disabled={branching}
          onClick={fork}
        >
          {isZh ? "分叉到稳定版" : "Branch with stable model"}
        </button>
        <button
          className="studio-action-btn"
          type="button"
          onClick={() => navigate(`/replays/${gameId}`)}
        >
          {isZh ? "查看历史报告" : "View saved reports"}
        </button>
        {branchError && (
          <p role="alert">{isZh ? "分叉失败，请重试。" : "Could not branch. Try again."}</p>
        )}
      </main>
    );
  }
  const stageBadge = gameState.is_initial_build_phase
    ? isZh
      ? "开局选点阶段"
      : "Opening Setup"
    : isZh
      ? `第 ${gameState.num_turns ?? 0} 回合`
      : `Turn ${gameState.num_turns ?? 0}`;

  const humanColor = getHumanColor(gameState);

  return (
    <DiscardChoice.Provider value={[discardIndex, selectDiscard]}>
      <ActionFeedback game={gameState}>
        <main className={`game-screen ${coach ? "has-right-drawer" : ""}`}>
          <StudioHeader
            badge={stageBadge}
            center={
              <LiveWinBar
                colors={gameState.colors}
                data={winData}
                hidden={winBarHidden}
                onToggleHidden={
                  !coach && !replayMode ? () => setShowWinBarOverride((v) => !v) : undefined
                }
              />
            }
            actions={
              !replayMode ? (
                <>
                  {coach && (
                    <button
                      type="button"
                      className="studio-action-btn open-analysis"
                      onClick={() =>
                        dispatch({
                          type: ACTIONS.SET_RIGHT_DRAWER_OPENED,
                          data: true,
                        })
                      }
                    >
                      {isZh ? "建议" : "Advice"}
                    </button>
                  )}
                  {gameState.is_initial_build_phase && (
                    <button
                      type="button"
                      className={`studio-action-btn ${heatmapEnabled && coach ? "is-active" : ""}`}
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
                        dispatch({
                          type: ACTIONS.SET_RIGHT_DRAWER_OPENED,
                          data: true,
                        });
                      } else {
                        changePlayMode("challenge");
                        dispatch({
                          type: ACTIONS.SET_RIGHT_DRAWER_OPENED,
                          data: false,
                        });
                      }
                    }}
                  >
                    <PsychologyRoundedIcon fontSize="small" />
                    <span>
                      {coach ? (isZh ? "教练已开" : "Coach On") : isZh ? "实时教练" : "Coach"}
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
            {!replayMode && (
              <ActionStrip
                game={gameState}
                onExpire={async () => {
                  if (
                    !gameId ||
                    unavailable ||
                    gameState.bot_colors.includes(gameState.current_color)
                  )
                    return;
                  const index = gameState.state_index;
                  const next = await postAction(gameId, index, { timeout: true }).catch(() =>
                    getState(gameId),
                  );
                  if (activeGameId.current === gameId && next.state_index > index)
                    dispatch({ type: ACTIONS.SET_GAME_STATE, data: next });
                }}
              />
            )}
            <div className="board-stage">
              {!replayMode && <ClassicNotice game={gameState} />}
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
                loadingPlan={canAnalyze && !analysis && failedAnalysis !== analysisKey}
                analysis={analysis?.private_turn || snapshot?.private_turn ? null : analysis}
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
                  <>
                    <StrategySwitch
                      strategy={strategy}
                      select={select}
                      info={info}
                      active={snapshot?.strategy ?? analysis?.strategy}
                      supported={supported}
                      opening={isOpeningSettlement}
                    />
                    {!publicPosition ? (
                      <PrivateTurn />
                    ) : failedAnalysis === analysisKey && !snapshot ? (
                      <p role="alert" className="panel-error">
                        {strategy === "gnn"
                          ? isZh
                            ? "GNN 分析暂不可用，可切换到稳定版。"
                            : "GNN analysis unavailable. You can switch to Stable."
                          : isZh
                            ? "无法分析当前局面，请重新开启教练。"
                            : "Analysis unavailable. Reopen the coach to retry."}
                      </p>
                    ) : (
                      <AnalysisPanel
                        analysis={analysis}
                        snapshot={snapshot}
                        openingNodes={winData?.opening_nodes}
                        onStop={stop}
                        onResume={resume}
                        onHoverAction={setHoverAction}
                      />
                    )}
                  </>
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
      </ActionFeedback>
    </DiscardChoice.Provider>
  );
}

export default GameScreen;
