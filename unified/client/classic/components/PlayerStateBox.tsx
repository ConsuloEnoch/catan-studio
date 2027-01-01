import cn from "classnames";

import { colorName, formatDelta, formatPercent, SEAT_COLORS, useLocale } from "../i18n";
import { type Color, type PlayerState } from "../utils/api.types";
import ResourceCards from "./ResourceCards";
import { SeatStats } from "@table/SeatStats";
import { useActionCue, type VisualCue } from "./ActionFeedback";

import "./PlayerStateBox.scss";

export default function PlayerStateBox({
  playerState,
  playerKey,
  color,
  name,
  finalScore,
  isCurrent = false,
  isHuman = false,
  winProbability,
  winDelta,
  target = 10,
  status,
  extra,
  feedback,
  hideWinRate = false,
}: {
  playerState: PlayerState;
  playerKey: string;
  color: Color;
  name?: string;
  finalScore?: number;
  isCurrent?: boolean;
  isHuman?: boolean;
  winProbability?: number;
  winDelta?: number;
  hideWinRate?: boolean;
  target?: number;
  status?: string;
  extra?: string;
  feedback?: VisualCue | null;
}) {
  const { locale, isZh } = useLocale();
  const contextCue = useActionCue();
  const cue = feedback ?? contextCue;
  const change = cue?.seats.find((s) => s.color === color);
  const numberValue = (suffix: string) => {
    const value = playerState[`${playerKey}_${suffix}`];
    return typeof value === "number" ? value : 0;
  };
  const actualVps =
    finalScore ??
    numberValue(
      !isHuman || playerState[`${playerKey}_ACTUAL_VICTORY_POINTS`] === undefined
        ? "VICTORY_POINTS"
        : "ACTUAL_VICTORY_POINTS",
    );
  const hasArmy = Boolean(playerState[`${playerKey}_HAS_ARMY`]);
  const hasRoad = Boolean(playerState[`${playerKey}_HAS_ROAD`]);

  return (
    <div
      className={cn("player-state-box", color, {
        "is-current": isCurrent,
        "is-human": isHuman,
      })}
    >
      {cue &&
        (cue.action[0] === color ||
          (isHuman && cue.yourTurn) ||
          cue.victim === color ||
          !!change?.resources ||
          !!change?.points) && (
          <span
            className={cue.victim === color ? "seat-flash hit-seat" : "seat-flash"}
            key={cue.index}
            aria-hidden
            style={{ color: isCurrent ? "#f0ca72" : SEAT_COLORS[color] }}
          />
        )}
      <div className="seat-header">
        <div className="seat-identity">
          <span className="seat-dot" style={{ background: SEAT_COLORS[color] }} />
          <span className="seat-name" title={name}>
            {name || colorName(color, locale)}
          </span>
          {isHuman && <span className="seat-tag is-you">{isZh ? "你" : "YOU"}</span>}
          {isCurrent && <span className="seat-tag is-turn">{isZh ? "行动中" : "TURN"}</span>}
        </div>
        {!hideWinRate && winProbability !== undefined && (
          <div className="seat-winrate tabular-nums">
            <span className="seat-winrate__val">{formatPercent(winProbability)}</span>
            {winDelta !== undefined && Math.abs(winDelta) >= 0.005 && (
              <span
                className={winDelta > 0 ? "seat-winrate__delta is-up" : "seat-winrate__delta is-down"}
              >
                {formatDelta(winDelta)}
              </span>
            )}
          </div>
        )}
      </div>

      {status && <span className="seat-presence">{status}</span>}
      <ResourceCards playerState={playerState} playerKey={playerKey} faceDown={!isHuman} />

      <div className="scores">
        <div
          className={cn("score-pill", { "is-awarded": hasArmy })}
          title={isZh ? "已打出骑士数" : "Knights Played"}
        >
          <span className="score-pill__val tabular-nums">{numberValue("PLAYED_KNIGHT")}</span>
          <small>{isZh ? "骑士" : "Knights"}</small>
        </div>
        <div
          className={cn("score-pill", { "is-awarded": hasRoad })}
          title={
            hasRoad
              ? isZh
                ? "持有最长道路，2 分已计入总分"
                : "Longest Road holder, 2 VP included in the score"
              : isZh
                ? "最长连续道路的长度，至少 5 段可获奖"
                : "Longest continuous road. Minimum 5 pieces for the award."
          }
        >
          <span className="score-pill__val tabular-nums">{numberValue("LONGEST_ROAD_LENGTH")}</span>
          <small>
            {isZh ? "最长路" : "Road"}
            {hasRoad && (isZh ? " +2分" : " +2 VP")}
          </small>
        </div>
        <div
          className={cn("score-pill is-vp", { "is-awarded": actualVps >= target })}
          title={isZh ? "胜利点数" : "Victory Points"}
        >
          <span
            key={actualVps}
            className={cn("score-pill__val tabular-nums", {
              "changed-score": !!change?.points,
            })}
          >
            {actualVps}
            <small className="vp-goal">/{target}</small>
          </span>
          <small>{isZh ? "胜利点" : "VP"}</small>
        </div>
      </div>
      <SeatStats playerState={playerState} playerKey={playerKey} />
      {extra && <div className="seat-bonus">{extra}</div>}
      {!hideWinRate && winProbability != null && (
        <div className="seat-chance" aria-hidden>
          <i
            style={{
              width: Math.min(100, winProbability * 100) + "%",
              background: SEAT_COLORS[color],
            }}
          />
        </div>
      )}
    </div>
  );
}
