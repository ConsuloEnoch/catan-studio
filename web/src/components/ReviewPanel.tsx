import { useMemo, useState } from "react";

import {
  formatPercent,
  gradeLabel,
  readableActionText,
  translateNotice,
  useLocale,
} from "../i18n";
import type { BlunderReport } from "../utils/api.types";
import ReasonList from "./ReasonList";
import { WinningLine } from "./CoachStrategy";
import { decisionStats } from "../utils/decisionStats";

import "./coach.scss";
import "./ReviewPanel.scss";

export default function ReviewPanel({
  report,
  error,
  activePly,
  onSelectPly,
}: {
  report: BlunderReport | null;
  error?: string | null;
  activePly?: number;
  onSelectPly: (ply: number) => void;
}) {
  const { locale, isZh } = useLocale();
  const [byLoss, setByLoss] = useState(false);

  const decisions = useMemo(() => {
    const rows = report?.decisions ?? [];
    if (!byLoss) {
      return rows;
    }
    return [...rows].sort(
      (left, right) => right.loss - left.loss || left.ply - right.ply,
    );
  }, [byLoss, report]);

  const notice = translateNotice(report?.notice ?? null, locale);
  const summary =
    report?.complete && decisions.length > 0 ? decisionStats(decisions) : null;

  return (
    <section
      className="review-panel"
      aria-label={isZh ? "你的关键决策" : "Your choices"}
    >
      <header className="panel-heading">
        <h3>{isZh ? "关键决策与失误" : "Your choices"}</h3>
        <p>
          {isZh
            ? "点击任意决策即可跳回对应棋盘局面。"
            : "Select any decision to jump directly to that board position."}
        </p>
      </header>
      {error && <p className="panel-error">{error}</p>}
      {!report && !error && (
        <p className="review-meta">
          {isZh ? "正在扫描整局决策…" : "Reading your choices…"}
        </p>
      )}
      {report && (
        <>
          {notice && <p className="review-notice">{notice}</p>}
          {summary && (
            <div className="review-summary tabular-nums">
              <span>
                {isZh ? "决策评分" : "Accuracy"}{" "}
                <strong>{summary.accuracy.toFixed(0)}</strong>
              </span>
              <span>
                {isZh ? "重大失误" : "Blunders"}{" "}
                <strong>{summary.counts.blunder}</strong>
              </span>
            </div>
          )}
          {!report.complete && (
            <p className="review-meta">
              {isZh
                ? `正在后台扫描 (${report.through_index}/${report.head_index})…`
                : `Still reading the rest of the game (${report.through_index}/${report.head_index})…`}
            </p>
          )}
          <div
            className="review-sort"
            role="group"
            aria-label={isZh ? "排序方式" : "Sort choices"}
          >
            <button
              type="button"
              aria-pressed={!byLoss}
              onClick={() => setByLoss(false)}
            >
              {isZh ? "按回合顺序" : "In order"}
            </button>
            <button
              type="button"
              aria-pressed={byLoss}
              onClick={() => setByLoss(true)}
            >
              {isZh ? "按损失降序" : "Costliest"}
            </button>
          </div>
          {report.complete && decisions.length === 0 && (
            <p className="review-meta">
              {isZh ? "本局没有可评估的非强制决策。" : "No choices to review."}
            </p>
          )}
          <ol className="review-decisions">
            {decisions.map((decision) => (
              <li key={decision.ply}>
                <button
                  type="button"
                  className={`review-decision grade-${decision.grade} ${
                    activePly === decision.ply ? "is-active" : ""
                  }`}
                  onClick={() => onSelectPly(decision.ply)}
                >
                  <span className="review-kicker">
                    <span className="tabular-nums">
                      {isZh ? `第 ${decision.ply} 步` : `Ply ${decision.ply}`}
                    </span>
                    <span className={`review-grade is-${decision.grade}`}>
                      {gradeLabel(decision.grade, locale)}
                    </span>
                  </span>
                  <span className="review-played">
                    {readableActionText(decision.played, locale)}
                  </span>
                  <span className="review-score tabular-nums">
                    {formatPercent(decision.win_probability)}
                    {decision.loss > 0
                      ? isZh
                        ? ` · 损失 ${(decision.loss * 100).toFixed(1)}%`
                        : ` · ${(decision.loss * 100).toFixed(1)} pts behind`
                      : ""}
                  </span>
                  {decision.loss > 0 && (
                    <span className="review-best">
                      {isZh
                        ? `更优建议：${readableActionText(decision.best, locale)}`
                        : `Preferred ${readableActionText(decision.best, locale)}`}
                    </span>
                  )}
                  {decision.winning_line?.length ? (
                    <WinningLine line={decision.winning_line} />
                  ) : (
                    <ReasonList reasons={decision.reasons} />
                  )}
                </button>
              </li>
            ))}
          </ol>
        </>
      )}
    </section>
  );
}
