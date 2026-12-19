import {
  colorName,
  formatPercent,
  portLabel,
  readableActionText,
  resourceShort,
  translateNotice,
  translatePositionSummary,
  useLocale,
} from "../i18n";
import type {
  LiveAnalysis,
  OpeningNodeScore,
  SearchSnapshot,
} from "../utils/api.types";
import ReasonList from "./ReasonList";
import SearchStatus from "./SearchStatus";

import "./coach.scss";
import "./AnalysisPanel.scss";

export default function AnalysisPanel({
  analysis,
  snapshot,
  openingNodes,
  onStop,
  onResume,
  onHoverAction,
}: {
  analysis?: LiveAnalysis | null;
  snapshot?: SearchSnapshot | null;
  openingNodes?: OpeningNodeScore[];
  onStop?: () => void;
  onResume?: () => void;
  onHoverAction?: (action: string | null) => void;
}) {
  const { locale, isZh } = useLocale();
  const seat = snapshot?.seat || analysis?.seat;
  const model = snapshot?.model || analysis?.model;
  const notice = translateNotice(
    snapshot?.notice ?? analysis?.notice ?? null,
    locale,
  );
  const forced = snapshot?.forced ?? analysis?.forced ?? false;
  if (!seat || !model) {
    return (
      <section className="analysis-panel" aria-label={isZh ? "实时教练分析" : "Live Analysis"}>
        <header className="panel-heading">
          <h3>{isZh ? "行动建议" : "Coach Analysis"}</h3>
          <p>{isZh ? "正在计算当前局面胜率…" : "Evaluating current position…"}</p>
        </header>
      </section>
    );
  }

  const openingMap = new Map(
    (openingNodes ?? []).map((item) => [item.action, item]),
  );

  const rawRows = snapshot
    ? snapshot.lines.map((line) => ({
        action: line.action,
        summary: line.summary,
        win_probability: line.win_probability,
        loss: line.loss,
        reasons: line.reasons,
      }))
    : (analysis?.actions ?? []).map((row) => ({ ...row, summary: undefined }));

  // During initial settlement with search snapshot still flat, show opening ranking order.
  const rows =
    openingNodes && openingNodes.length > 0 && snapshot?.source !== "search"
      ? [...rawRows].sort((a, b) => {
          const rankA = openingMap.get(a.action)?.rank ?? 999;
          const rankB = openingMap.get(b.action)?.rank ?? 999;
          return rankA - rankB;
        })
      : rawRows;

  const displayRows = rows.slice(0, 12);
  const best = displayRows[0]?.win_probability ?? 0;

  return (
    <section
      className="analysis-panel"
      aria-label={isZh ? "实时教练分析" : "Live Analysis"}
    >
      <header className="panel-heading">
        <h3>{isZh ? "当前局面建议" : "This Position"}</h3>
        <p>
          {isZh
            ? "悬停任意动作即可在棋盘上高亮定位。"
            : "Hover a move to highlight it on the board."}
        </p>
      </header>

      {notice && <p className="analysis-notice">{notice}</p>}
      <p className="analysis-meta">
        {isZh
          ? `${colorName(seat, "zh")}行动 · 模型 ${model}`
          : `Seat ${colorName(seat, "en")} · ${model}`}
      </p>

      {snapshot ? (
        <SearchStatus snapshot={snapshot} onStop={onStop} onResume={onResume} />
      ) : (
        <p className="search-status is-immediate">
          {isZh ? "模型即时初评" : "First look from the model"}
        </p>
      )}

      {forced && (
        <p className="analysis-forced">
          {isZh ? "当前仅有唯一合法动作。" : "This move is the only legal one."}
        </p>
      )}

      <ol className="analysis-actions">
        {displayRows.map((row, idx) => {
          const opening = openingMap.get(row.action);
          const width =
            best > 0
              ? (row.win_probability / best) * 100
              : row.win_probability * 100;
          return (
            <li
              key={row.action}
              className={`move-card ${idx === 0 ? "is-top" : ""}`}
              onMouseEnter={() => onHoverAction?.(row.action)}
              onMouseLeave={() => onHoverAction?.(null)}
            >
              <div className="move-card-top">
                <span className="position-rank">
                  {idx === 0
                    ? isZh
                      ? "★ 推荐首选"
                      : "★ Best"
                    : `#${idx + 1}`}
                </span>
                <span className="position-probability">
                  {formatPercent(row.win_probability)}
                </span>
              </div>

              <span className="move-action">
                {readableActionText(row.action, locale)}
              </span>

              {row.summary && row.summary !== row.action && (
                <span className="move-summary">
                  {translatePositionSummary(row.summary, locale)}
                </span>
              )}

              {opening && (
                <div className="opening-meta-row">
                  <span className="opening-pill tabular-nums">
                    {isZh ? `${opening.pips} 点数` : `${opening.pips} pips`}
                  </span>
                  {opening.resources.map((res) => (
                    <span key={res} className={`res-dot-pill res-${res.toLowerCase()}`}>
                      {resourceShort(res, locale)}
                    </span>
                  ))}
                  {opening.port && (
                    <span className="opening-pill is-port">
                      {portLabel(opening.port, locale)}
                    </span>
                  )}
                </div>
              )}

              <span
                className="chance"
                aria-hidden="true"
                style={{ ["--chance" as string]: `${Math.max(6, width)}%` }}
              />
              {row.loss > 0.0005 && (
                <div className="analysis-loss tabular-nums">
                  {isZh
                    ? `落后最佳 ${(row.loss * 100).toFixed(1)}%`
                    : `${(row.loss * 100).toFixed(1)} pts behind best`}
                </div>
              )}
              <ReasonList reasons={row.reasons} />
            </li>
          );
        })}
      </ol>
    </section>
  );
}
