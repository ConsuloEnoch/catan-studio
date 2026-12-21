import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMediaQuery } from "@mui/material";
import StudioHeader from "../components/StudioHeader";
import { ChatButton } from "../components/RoomChat";
import WinRateChart from "../components/WinRateChart";
import LuckSkillPanel from "../components/LuckSkillPanel";
import RoomReviewControls from "../components/RoomReviewControls";
import { useRoomReview } from "../hooks/useRoomReview";
import {
  actionRecordText,
  colorName,
  formatPercent,
  gradeLabel,
  SEAT_COLORS,
  useLocale,
} from "../i18n";
import type { Color, GameState } from "../utils/api.types";
import { decisionStats } from "../utils/decisionStats";
import { replayBoard } from "../utils/replayBoard";
import ZoomableBoard from "./ZoomableBoard";
import "./RoomReplay.scss";

export default function RoomReplay({
  code,
  game,
  onClose,
}: {
  code: string;
  game: GameState;
  onClose: () => void;
}) {
  const { locale, isZh } = useLocale();
  const review = useRoomReview(code);
  const { report } = review;
  const [ply, setPly] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [seat, setSeat] = useState(game.viewer_color!);
  const [luck, setLuck] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const compact = useMediaQuery("(max-width: 680px)");
  const last = game.action_records.length;
  const seek = useCallback(
    (value: number) => {
      setPlaying(false);
      setPly(Math.max(0, Math.min(last, value)));
    },
    [last],
  );
  const jumpToBoard = (value: number) => {
    seek(value);
    if (container.current) container.current.scrollTop = 0;
  };
  const toggle = useCallback(() => {
    if (ply === last) setPly(0);
    setPlaying((v) => !v);
  }, [ply, last]);
  useEffect(() => {
    if (!playing) return;
    if (ply === last) {
      setPlaying(false);
      return;
    }
    const timer = window.setTimeout(() => setPly(ply + 1), 800);
    return () => window.clearTimeout(timer);
  }, [playing, ply, last]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement ||
        e.altKey ||
        e.ctrlKey ||
        e.metaKey
      )
        return;
      if (e.key === "ArrowLeft") seek(ply - 1);
      else if (e.key === "ArrowRight") seek(ply + 1);
      else if (e.key === " " && !(e.target instanceof HTMLButtonElement))
        toggle();
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [seek, ply, toggle]);

  const board = useMemo(() => replayBoard(game, ply), [game, ply]);
  const frame = report.frames?.[ply];
  const timeline = report.timeline;
  const decisions = useMemo(
    () => report.decisions?.filter((d) => d.seat === seat) ?? [],
    [report.decisions, seat],
  );
  const mistakes = decisions.filter(
    (d) => d.grade === "mistake" || d.grade === "blunder",
  );
  const { counts, avgLoss } = decisionStats(decisions);
  const label = (color: Color) =>
    game.player_names?.[color] ?? colorName(color, locale);
  const step = (value: number) =>
    value === 0
      ? isZh
        ? "初始棋盘"
        : "Initial board"
      : actionRecordText(game, game.action_records[value - 1], locale);
  return (
    <main className="room-replay">
      <StudioHeader
        homePath="/rooms"
        badge={code}
        center={
          <strong>
            {isZh ? "赛后复盘" : "Postgame review"} ·{" "}
            {label(game.winning_color!)} {isZh ? "获胜" : "won"}
          </strong>
        }
        actions={
          <>
            <ChatButton />
            <button className="studio-action-btn" onClick={onClose}>
              {isZh ? "返回终局" : "Back to result"}
            </button>
          </>
        }
      />
      <div className="room-replay-grid" ref={container}>
        <section className="room-replay-stage">
          <ZoomableBoard replayMode replayState={board} />
          <div className="room-playhead">
            <p>
              {frame && (
                <span>
                  {isZh ? `第 ${frame.turn} 回合` : `Turn ${frame.turn}`}
                </span>
              )}{" "}
              {step(ply)}
            </p>
            <div>
              <button disabled={!ply} onClick={() => seek(ply - 1)}>
                {isZh ? "上一步" : "Prev"}
              </button>
              <button className="is-active" onClick={toggle}>
                {playing ? (isZh ? "暂停" : "Pause") : isZh ? "播放" : "Play"}
              </button>
              <button disabled={ply === last} onClick={() => seek(ply + 1)}>
                {isZh ? "下一步" : "Next"}
              </button>
              <input
                type="range"
                aria-label={isZh ? "回放步数" : "Replay position"}
                min={0}
                max={last}
                value={ply}
                onChange={(e) => seek(Number(e.target.value))}
              />
              <output>
                {ply} / {last}
              </output>
            </div>
          </div>
          {timeline && (
            <WinRateChart
              colors={game.colors}
              points={timeline.points}
              compact={compact}
              humanColor={game.viewer_color}
              currentPly={ply}
              decisions={decisions}
              onSelectPly={jumpToBoard}
            />
          )}
        </section>
        <aside className="room-review-side">
          <RoomReviewControls
            key={report.report_id}
            review={review}
            host={game.viewer_color === "RED"}
          />
          <h2>{isZh ? "胜率走势" : "Win probability"}</h2>
          <div className="review-seats">
            {game.colors.map((c) => {
              const stats = frame?.seats[c];
              return (
                <button
                  key={c}
                  onClick={() => {
                    setSeat(c);
                    setLuck(false);
                  }}
                  aria-pressed={c === seat && !luck}
                >
                  <b style={{ color: SEAT_COLORS[c] }}>{label(c)}</b>
                  <strong>
                    {timeline
                      ? formatPercent(timeline.points[ply].win_probs[c] ?? 0)
                      : "…"}
                  </strong>
                  {stats && (
                    <small>
                      {isZh
                        ? `${stats[0]} 分 · 资源 ${stats[1]} · 发展 ${stats[2]}`
                        : `${stats[0]} VP · Res ${stats[1]} · Dev ${stats[2]}`}
                    </small>
                  )}
                </button>
              );
            })}
          </div>
          {timeline?.fallback && (
            <p>
              {isZh
                ? "本局使用公开胜利点估计胜率，无法反映手牌收益。运气可参考产出偏差。"
                : "Public VP estimates omit hand value. See resource yield for dice luck."}
            </p>
          )}
          <div className="room-switch">
            <button aria-pressed={!luck} onClick={() => setLuck(false)}>
              {isZh ? "决策失误" : "Decisions"}
            </button>
            <button aria-pressed={luck} onClick={() => setLuck(true)}>
              {isZh ? "运气分析" : "Luck"}
            </button>
          </div>
          {luck ? (
            <>
              {report.harvest && (
                <section className="luck-card">
                  <strong className="luck-card__title">
                    {isZh
                      ? "掷骰产出 · 实际 / 期望（张）"
                      : "Dice yield · actual / expected"}
                  </strong>
                  {game.colors.map((c) => {
                    const yieldData = report.harvest?.[c];
                    if (!yieldData) return null;
                    const delta = yieldData.actual - yieldData.expected;
                    return (
                      <div key={c} className="review-yield">
                        <span style={{ color: SEAT_COLORS[c] }}>
                          {label(c)}
                        </span>
                        <span>
                          {yieldData.actual} / {yieldData.expected.toFixed(1)}
                        </span>
                        <b>
                          {delta > 0 ? "+" : ""}
                          {delta.toFixed(1)}
                        </b>
                      </div>
                    );
                  })}
                  <small>
                    {isZh
                      ? "期望按每次掷骰前的建筑、强盗位置和银行库存计算。"
                      : "Expectation accounts for buildings, robber and bank before each roll."}
                  </small>
                </section>
              )}
              {timeline && (
                <LuckSkillPanel
                  timeline={{ ...timeline, human_color: game.viewer_color! }}
                  report={null}
                  onSelectPly={jumpToBoard}
                />
              )}
            </>
          ) : (
            <>
              <h3>
                {label(seat)} ·{" "}
                {isZh
                  ? `${decisions.length} 次决策`
                  : `${decisions.length} decisions`}
              </h3>
              <p>
                {isZh
                  ? `偏差 ${counts.mistake} 次，重大失误 ${counts.blunder} 次。平均胜率损失 ${(avgLoss * 100).toFixed(2)} 个百分点。`
                  : `${counts.mistake} mistakes, ${counts.blunder} blunders. Average loss ${(avgLoss * 100).toFixed(2)} pp.`}
              </p>
              <small>
                {isZh
                  ? "点击席位切换玩家。只统计有选择的行动，损失按行动前的预期胜率差计算，超过 10 个百分点计为重大失误。"
                  : "Select a seat to inspect non-forced decisions. Blunders lose over 10 percentage points of expected win probability."}
              </small>
              {mistakes.map((d) => (
                <button
                  className="room-mistake"
                  key={d.ply}
                  aria-pressed={ply === d.ply}
                  onClick={() => jumpToBoard(d.ply)}
                >
                  <b>
                    #{d.ply} · {gradeLabel(d.grade, locale)}
                  </b>
                  <strong>
                    −{(100 * d.loss).toFixed(1)} {isZh ? "个百分点" : "pp"}
                  </strong>
                  <span>{step(d.ply)}</span>
                </button>
              ))}
              {report.complete && mistakes.length === 0 && (
                <p>
                  {isZh
                    ? "没有达到偏差阈值的行动。"
                    : "No mistakes above threshold."}
                </p>
              )}
            </>
          )}
        </aside>
      </div>
    </main>
  );
}
