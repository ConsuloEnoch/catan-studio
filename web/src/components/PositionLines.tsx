import {
  colorName,
  formatPercent,
  readableActionText,
  translateNotice,
  translatePositionSummary,
  useLocale,
} from "../i18n";
import type {
  PositionLines as PositionLinesReport,
  SearchSnapshot,
} from "../utils/api.types";
import ReasonList from "./ReasonList";
import { PrivateTurn, WinningLine, versionLabel } from "./CoachStrategy";
import { DiscardAdvice, DevelopmentOdds } from "./CoachAdvice";
import SearchStatus from "./SearchStatus";

import "./coach.scss";
import "./PositionLines.scss";

export default function PositionLines({
  lines,
  error,
  snapshot,
  onStop,
  onResume,
  onHoverAction,
}: {
  lines: PositionLinesReport | null;
  error?: string | null;
  snapshot?: SearchSnapshot | null;
  onStop?: () => void;
  onResume?: () => void;
  onHoverAction?: (action: string | null) => void;
}) {
  const { locale, isZh } = useLocale();
  if (lines?.private_turn || snapshot?.private_turn) return <PrivateTurn />;
  const notice = translateNotice(lines?.notice ?? null, locale);
  if (lines?.discard_plan) {
    return <section className="position-lines" aria-label={isZh ? "弃牌复盘" : "Discard review"}>
      <DiscardAdvice key={lines.discard_plan.state_index} plan={lines.discard_plan} />
      {lines.played && <p className="position-meta">
        {isZh ? "该步实际操作 · " : "Played this step · "}{readableActionText(lines.played, locale)}
      </p>}
      <DevelopmentOdds estimates={lines.development_estimates} />
    </section>;
  }

  return (
    <section
      className={
        snapshot?.source === "search"
          ? "position-lines is-search"
          : "position-lines is-immediate"
      }
      aria-label={isZh ? "当前局面候选动作" : "Position lines"}
    >
      <header className="panel-heading">
        <h3>{isZh ? "当前局面分析" : "This position"}</h3>
        <p>
          {isZh
            ? "悬停候选走法即可在棋盘上高亮定位。"
            : "Hover a move to find it on the board."}
        </p>
      </header>
      {snapshot && (
        <SearchStatus snapshot={snapshot} onStop={onStop} onResume={onResume} />
      )}
      {error && <p className="panel-error">{error}</p>}
      <DevelopmentOdds estimates={lines?.development_estimates} />
      {!lines && !error && (
        <p className="analysis-meta">
          {isZh ? "正在读取该局面…" : "Reading this position…"}
        </p>
      )}
      {lines && lines.lines.length === 0 && (
        <p className="analysis-meta">
          {isZh ? "无合法动作。" : "No legal move."}
        </p>
      )}
      {lines && lines.lines.length > 0 && (
        <>
          <p className="position-meta tabular-nums">
            {isZh
              ? `${colorName(lines.seat, "zh")}行动 · 最佳 ${formatPercent(lines.win_probability ?? 0)}`
              : `${colorName(lines.seat, "en")} to move · best ${formatPercent(lines.win_probability ?? 0)}`}
            {lines.version && (
              <span title={lines.version}>
                {" "}
                · {versionLabel(lines.version)}
              </span>
            )}
          </p>
          {notice && <p className="position-notice">{notice}</p>}
          {lines.forced && (
            <p className="analysis-meta">
              {isZh
                ? "当前仅有唯一合法动作。"
                : "This move is the only legal one."}
            </p>
          )}
          <ol>
            {lines.lines.map((line, index) => {
              const played = line.action === lines.played;
              const rank = index < 5 || !played ? index + 1 : null;
              const summaryText = translatePositionSummary(
                line.summary,
                locale,
              );
              return (
                <li
                  key={line.action}
                  className={`move-card ${played ? "is-played" : ""} ${
                    index === 0 || line.winning_line?.length ? "is-top" : ""
                  }`}
                  onMouseEnter={() => onHoverAction?.(line.action)}
                  onMouseLeave={() => onHoverAction?.(null)}
                >
                  <div className="move-card-top">
                    <span className="position-rank">
                      {line.winning_line?.length
                        ? isZh
                          ? "必胜首步"
                          : "Winning move"
                        : rank !== null
                          ? `#${rank}`
                          : isZh
                            ? "实战"
                            : "Played"}
                      {played && (rank !== null || line.winning_line?.length)
                        ? isZh
                          ? " · 实战选择"
                          : " · played"
                        : ""}
                    </span>
                    <span className="position-probability">
                      {formatPercent(line.win_probability)}
                    </span>
                  </div>
                  <span className="move-action">
                    {readableActionText(line.action, locale)}
                  </span>
                  {summaryText && summaryText !== line.action && (
                    <span className="move-summary">{summaryText}</span>
                  )}
                  <span
                    className="chance"
                    aria-hidden="true"
                    style={{
                      ["--chance" as string]: `${Math.max(4, line.win_probability * 100)}%`,
                    }}
                  />
                  {line.loss > 0.0005 && (
                    <span className="move-loss tabular-nums">
                      {isZh
                        ? `落后最佳 ${(line.loss * 100).toFixed(1)}%`
                        : `${(line.loss * 100).toFixed(1)} points behind best`}
                    </span>
                  )}
                  {line.winning_line?.length ? (
                    <WinningLine line={line.winning_line} />
                  ) : (
                    <ReasonList reasons={line.reasons} />
                  )}
                </li>
              );
            })}
          </ol>
        </>
      )}
    </section>
  );
}
