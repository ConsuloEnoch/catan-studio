import { useContext, useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { GridLoader } from "react-spinners";
import CallSplitRoundedIcon from "@mui/icons-material/CallSplitRounded";
import ExpandLessRoundedIcon from "@mui/icons-material/ExpandLessRounded";
import ExpandMoreRoundedIcon from "@mui/icons-material/ExpandMoreRounded";

import ZoomableBoard from "./ZoomableBoard";
import LeftDrawer from "../components/LeftDrawer";
import RightDrawer from "../components/RightDrawer";
import StudioHeader from "../components/StudioHeader";
import LiveWinBar from "../components/LiveWinBar";
import ReplayBox from "../components/ReplayBox";
import PositionLines from "../components/PositionLines";
import ReviewPanel from "../components/ReviewPanel";
import ReviewControls from "../components/ReviewControls";
import { PrivateTurn, StrategySwitch } from "../components/CoachStrategy";
import WinRateChart from "../components/WinRateChart";
import LuckSkillPanel from "../components/LuckSkillPanel";
import { colorName, useLocale } from "../i18n";
import { store } from "../store";
import ACTIONS from "../actions";
import {
  branchGame,
  getPositionLines,
  getReview,
  getState,
  getTimeline,
} from "../utils/apiClient";
import type {
  BlunderReport,
  Color,
  GameTimelineResponse,
  PositionLines as PositionLinesReport,
  WinProbabilitiesResponse,
} from "../utils/api.types";
import { applySearch } from "../utils/applySearch";
import { boardTarget } from "../utils/boardTarget";
import { useSearchStream } from "../hooks/useSearchStream";
import { useDeepReports } from "../hooks/useDeepReports";
import { supportsGnn, useCoachStrategy } from "../hooks/useCoachStrategy";
import { isPlayersTurn } from "../utils/stateUtils";

import "./ReplayScreen.scss";

function ReplayScreen() {
  const { gameId } = useParams();
  const navigate = useNavigate();
  const { isZh } = useLocale();
  const { state, dispatch } = useContext(store);

  const [latestStateIndex, setLatestStateIndex] = useState<number>(0);
  const [stateIndex, setStateIndex] = useState<number>(0);
  const [winner, setWinner] = useState<Color | null>(null);
  const [stable, setStable] = useState<BlunderReport | null>(null);
  const reviews = useDeepReports(gameId);
  const report = reviews.selected ?? stable;
  const [reviewError, setReviewError] = useState(false);
  const [timeline, setTimeline] = useState<GameTimelineResponse | null>(null);
  const [position, setPosition] = useState<{
    key: string;
    lines: PositionLinesReport;
  } | null>(null);
  const [linesError, setLinesError] = useState<string | null>(null);
  const [hoverAction, setHoverAction] = useState<string | null>(null);
  const [rightTab, setRightTab] = useState<"review" | "lines" | "luck">(
    "review",
  );
  const [chartExpanded, setChartExpanded] = useState(true);
  const [isPlaying, setIsPlaying] = useState(false);
  const [branching, setBranching] = useState(false);
  const [branchError, setBranchError] = useState(false);
  const [headReady, setHeadReady] = useState(false);
  const [loadedPly, setLoadedPly] = useState<number | null>(null);
  const [stateError, setStateError] = useState(false);
  const hasPosition =
    loadedPly === stateIndex &&
    state.gameState?.game.id === gameId &&
    state.gameState?.state_index === stateIndex;

  const isOpeningSettlement = Boolean(
    hasPosition &&
    state.gameState?.is_initial_build_phase &&
    state.gameState?.current_prompt === "BUILD_INITIAL_SETTLEMENT",
  );

  const supported = supportsGnn(state.gameState);
  const { strategy, select } = useCoachStrategy(
    gameId,
    Boolean(supported && reviews.catalog?.gnn_available),
  );
  const privateTurn = Boolean(
    hasPosition &&
    state.gameState &&
    !state.gameState.is_initial_build_phase &&
    !isPlayersTurn(state.gameState),
  );
  const analyze =
    hasPosition && !privateTurn && !state.gameState?.winning_color;
  const analysisKey = `${gameId}/${stateIndex}/${strategy}`;
  const lines =
    analyze && position?.key === analysisKey ? position.lines : null;
  const needsStableFork =
    reviews.catalog?.version_available === false ||
    state.gameState?.version_available === false;

  const {
    snapshot: rawSnapshot,
    stop,
    resume,
  } = useSearchStream({
    gameId,
    strategy,
    enabled: analyze && !isOpeningSettlement && state.gameState?.current_prompt !== "DISCARD",
    stateIndex,
  });
  const snapshot =
    analyze && !isOpeningSettlement && rawSnapshot?.state_index === stateIndex
      ? rawSnapshot
      : null;
  const shownLines =
    !isOpeningSettlement && lines && snapshot?.state_index === stateIndex
      ? applySearch(lines, snapshot)
      : lines;

  const handlePrevState = () => setStateIndex((prev) => Math.max(prev - 1, 0));
  const handleNextState = () =>
    setStateIndex((prev) => Math.min(prev + 1, latestStateIndex));

  // Keyboard shortcuts for smooth replay scrubbing
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target instanceof Element &&
        target.closest(
          "button, input, textarea, select, [role='combobox'], [contenteditable='true']",
        )
      ) {
        return;
      }
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        setIsPlaying(false);
        setStateIndex((prev) => Math.max(prev - 1, 0));
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        setIsPlaying(false);
        setStateIndex((prev) => Math.min(prev + 1, latestStateIndex));
      } else if (event.key === " ") {
        event.preventDefault();
        setIsPlaying((p) => !p);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [latestStateIndex]);

  // Auto-play timer
  useEffect(() => {
    if (!isPlaying || !hasPosition) return;
    if (stateIndex >= latestStateIndex) {
      setIsPlaying(false);
      return;
    }
    const timer = window.setTimeout(() => {
      setStateIndex((prev) => Math.min(prev + 1, latestStateIndex));
    }, 650);
    return () => window.clearTimeout(timer);
  }, [isPlaying, hasPosition, stateIndex, latestStateIndex]);

  useEffect(() => {
    if (!gameId) return;
    let cancelled = false;
    (async () => {
      try {
        let next = await getReview(gameId);
        while (!cancelled) {
          setStable(next);
          if (next.complete) return;
          const cursor = next.through_index;
          next = await getReview(gameId);
          if (next.through_index === cursor) return;
        }
      } catch {
        if (!cancelled) {
          setReviewError(true);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [gameId]);

  useEffect(() => {
    if (!gameId) return;
    let cancelled = false;
    Promise.resolve(getTimeline?.(gameId))
      .then((res) => {
        if (!cancelled && res) {
          setTimeline(res);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [gameId]);

  useEffect(() => {
    if (!gameId || !analyze) return;
    let cancelled = false;
    setPosition(null);
    setLinesError(null);
    (async () => {
      try {
        const next =
          strategy === "gnn"
            ? await getPositionLines(gameId, stateIndex, strategy)
            : await getPositionLines(gameId, stateIndex);
        if (!cancelled) {
          setPosition({ key: analysisKey, lines: next });
        }
      } catch {
        if (!cancelled) {
          setLinesError(
            isZh ? "无法读取该局面。" : "This position could not be read.",
          );
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [gameId, stateIndex, isZh, strategy, analysisKey, analyze]);

  useEffect(() => {
    setHoverAction(null);
    setBranchError(false);
  }, [analysisKey]);

  useEffect(() => {
    if (!gameId) return;
    let cancelled = false;
    getState(gameId, "latest")
      .then((latestState) => {
        if (cancelled) return;
        setLatestStateIndex(latestState.state_index);
        setWinner(latestState.winning_color);
        setHeadReady(true);
      })
      .catch(() => {
        if (!cancelled) setStateError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [gameId]);

  useEffect(() => {
    if (!gameId) return;
    let cancelled = false;
    setLoadedPly(null);
    setStateError(false);
    getState(gameId, stateIndex)
      .then((gameState) => {
        if (cancelled) return;
        if (
          gameState.game.id !== gameId ||
          gameState.state_index !== stateIndex
        ) {
          setStateError(true);
          return;
        }
        dispatch({ type: ACTIONS.SET_GAME_STATE, data: gameState });
        setLoadedPly(stateIndex);
      })
      .catch(() => {
        if (!cancelled) setStateError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [gameId, stateIndex, dispatch]);

  const handleBranch = async () => {
    if (!gameId || branching || !hasPosition) return;
    setIsPlaying(false);
    setBranching(true);
    setBranchError(false);
    try {
      const res = needsStableFork
        ? await branchGame(gameId, stateIndex, true)
        : await branchGame(gameId, stateIndex);
      window.localStorage.setItem(
        `catan-coach.playMode.${res.game_id}`,
        "coach",
      );
      navigate(`/games/${res.game_id}`);
    } catch {
      setBranchError(true);
      setBranching(false);
    }
  };

  if (stateError) {
    return (
      <main className="studio-loading" role="alert">
        <button onClick={() => window.location.reload()}>
          {isZh ? "复盘加载失败，重新加载" : "Replay failed. Reload"}
        </button>
      </main>
    );
  }
  if (!state.gameState || state.gameState.game.id !== gameId) {
    return (
      <main className="studio-loading">
        <GridLoader color="#e0b354" size={20} />
      </main>
    );
  }

  // Synthesize current-ply win probability bar payload from timeline
  const currentPoint = timeline?.points.find((pt) => pt.ply === stateIndex);
  const barData: WinProbabilitiesResponse | null =
    currentPoint && timeline
      ? {
          state_index: currentPoint.ply,
          model: timeline.model,
          fallback: timeline.fallback,
          notice: timeline.notice,
          win_probabilities: currentPoint.win_probs,
          deltas: currentPoint.luck_delta,
          seats: timeline.colors.map((color) => ({
            color,
            win_probability: currentPoint.win_probs[color] ?? 0,
            delta: currentPoint.luck_delta[color] ?? 0,
            reasons: [],
          })),
          is_opening_settlement: false,
          opening_nodes: [],
        }
      : null;

  const badgeText = winner
    ? isZh
      ? `复盘 · ${colorName(winner, "zh")} 获胜`
      : `Review · ${colorName(winner, "en")} won`
    : isZh
      ? "对局复盘"
      : "Review";

  const dockHeight = chartExpanded ? 236 : 74;

  return (
    <main className="replay-screen">
      <StudioHeader
        badge={badgeText}
        center={<LiveWinBar colors={state.gameState.colors} data={barData} />}
        actions={
          <>
            <button
              type="button"
              className="studio-action-btn open-analysis"
              onClick={() =>
                dispatch({ type: ACTIONS.SET_RIGHT_DRAWER_OPENED, data: true })
              }
            >
              {isZh ? "报告" : "Reports"}
            </button>
            <button
              type="button"
              className="studio-action-btn is-primary"
              disabled={branching || !hasPosition}
              onClick={handleBranch}
            >
              <CallSplitRoundedIcon fontSize="small" />
              <span>
                {needsStableFork
                  ? isZh
                    ? "分叉到稳定版"
                    : "Branch with stable model"
                  : isZh
                    ? `从第 ${stateIndex} 步分叉试玩`
                    : `Branch from #${stateIndex}`}
              </span>
            </button>
          </>
        }
      />

      <div className="replay-workspace">
        {branchError && (
          <p className="panel-error" role="alert">
            {isZh
              ? "无法分叉，原存档未改动。"
              : "Could not branch. The original save is unchanged."}
          </p>
        )}
        <div
          className="replay-board-stage"
          aria-busy={!hasPosition}
          style={{ visibility: hasPosition ? "visible" : "hidden" }}
        >
          <ZoomableBoard
            replayMode={true}
            hasRightDrawer={true}
            bottomInset={dockHeight}
            highlight={boardTarget(hoverAction)}
          />
        </div>

        <section className={`replay-dock ${chartExpanded ? "is-open" : ""}`}>
          <div className="replay-dock__head">
            <span className="replay-dock__title">
              {isZh ? "全场胜率走势与运气曲线" : "Win-Rate & Luck Timeline"}
            </span>
            <span className="replay-dock__hint">
              {isZh
                ? "点击曲线任意点跳转 · 方向键/空格控制"
                : "Click curve to seek · Arrows / Space"}
            </span>
            <button
              type="button"
              className="dock-collapse-btn"
              onClick={() => setChartExpanded((v) => !v)}
              aria-label={
                chartExpanded
                  ? isZh
                    ? "折叠曲线"
                    : "Collapse chart"
                  : isZh
                    ? "展开曲线"
                    : "Expand chart"
              }
            >
              {chartExpanded ? (
                <ExpandMoreRoundedIcon fontSize="small" />
              ) : (
                <ExpandLessRoundedIcon fontSize="small" />
              )}
            </button>
          </div>

          {chartExpanded && (
            <WinRateChart
              colors={timeline?.colors ?? state.gameState.colors}
              points={timeline?.points ?? []}
              humanColor={timeline?.human_color}
              currentPly={stateIndex}
              decisions={report?.decisions}
              onSelectPly={(ply) => {
                setIsPlaying(false);
                setStateIndex(ply);
              }}
            />
          )}

          <ReplayBox
            stateIndex={stateIndex}
            latestStateIndex={latestStateIndex}
            isPlaying={isPlaying}
            onTogglePlay={() => setIsPlaying((p) => !p)}
            onNextMove={() => {
              setIsPlaying(false);
              handleNextState();
            }}
            onPrevMove={() => {
              setIsPlaying(false);
              handlePrevState();
            }}
            onSeekMove={(index) => {
              setIsPlaying(false);
              setStateIndex(index);
            }}
          />
        </section>
      </div>

      {hasPosition && <LeftDrawer winData={barData} />}

      <RightDrawer>
        <div className="drawer-tabs">
          <button
            type="button"
            className={rightTab === "review" ? "is-active" : ""}
            onClick={() => setRightTab("review")}
          >
            {isZh ? "失误定位" : "Mistakes"}
          </button>
          <button
            type="button"
            className={rightTab === "lines" ? "is-active" : ""}
            onClick={() => setRightTab("lines")}
          >
            {isZh ? "局面分析" : "Lines"}
          </button>
          <button
            type="button"
            className={rightTab === "luck" ? "is-active" : ""}
            onClick={() => setRightTab("luck")}
          >
            {isZh ? "运气统计" : "Luck"}
          </button>
        </div>

        <div className="drawer-tab-body">
          {rightTab !== "lines" && (
            <ReviewControls
              reviews={reviews}
              stable={stable}
              supported={supported}
              head={headReady ? latestStateIndex : null}
            />
          )}
          {rightTab === "review" && (
            <ReviewPanel
              report={report}
              error={
                reviews.selected || !reviewError
                  ? null
                  : isZh
                    ? "稳定版报告暂不可用。可查看已保存的深度报告。"
                    : "The stable report is unavailable. Saved deep reports can still be opened."
              }
              activePly={stateIndex}
              onSelectPly={(ply) => {
                setIsPlaying(false);
                setStateIndex(ply);
              }}
            />
          )}
          {rightTab === "lines" && (
            <>
              <StrategySwitch
                strategy={strategy}
                select={select}
                info={reviews.catalog}
                active={snapshot?.strategy ?? lines?.strategy}
                supported={supported}
                opening={isOpeningSettlement}
              />
              {hasPosition && state.gameState.winning_color ? (
                <p className="coach-private">
                  {isZh ? "对局已结束。" : "The game is over."}
                </p>
              ) : privateTurn ? (
                <PrivateTurn />
              ) : (
                <PositionLines
                  lines={shownLines}
                  error={linesError}
                  snapshot={snapshot}
                  onStop={stop}
                  onResume={resume}
                  onHoverAction={setHoverAction}
                />
              )}
            </>
          )}
          {rightTab === "luck" && (
            <LuckSkillPanel
              timeline={timeline}
              report={report}
              onSelectPly={(ply) => {
                setIsPlaying(false);
                setStateIndex(ply);
              }}
            />
          )}
        </div>
      </RightDrawer>
    </main>
  );
}

export default ReplayScreen;
