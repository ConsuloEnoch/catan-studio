import Tooltip from "@mui/material/Tooltip";

import {
  colorName,
  formatDelta,
  formatPercent,
  reasonName,
  SEAT_COLORS,
  useLocale,
} from "../i18n";
import type { Color, WinProbabilitiesResponse } from "../utils/api.types";

import "./LiveWinBar.scss";

export default function LiveWinBar({
  colors,
  data,
  hidden = false,
  onToggleHidden,
}: {
  colors: Color[];
  data: WinProbabilitiesResponse | null;
  hidden?: boolean;
  onToggleHidden?: () => void;
}) {
  const { locale, isZh } = useLocale();

  if (hidden) {
    return (
      <div
        className="live-win-bar is-hidden"
        aria-label={isZh ? "胜率条已隐藏" : "Win rate bar hidden"}
      >
        <span className="win-bar-masked-label">
          {isZh ? "挑战模式 · 胜率已隐藏" : "Challenge Mode · Win rates hidden"}
        </span>
        {onToggleHidden && (
          <button
            type="button"
            className="win-bar-toggle"
            onClick={onToggleHidden}
          >
            {isZh ? "显示" : "Show"}
          </button>
        )}
      </div>
    );
  }

  const fallbackShare = colors.length > 0 ? 1 / colors.length : 0.25;
  const segments = colors.map((color) => {
    const seat = data?.seats.find((item) => item.color === color);
    const probability =
      data?.win_probabilities[color] ?? seat?.win_probability ?? fallbackShare;
    const delta = data?.deltas[color] ?? seat?.delta ?? 0;
    const reasons = seat?.reasons ?? [];
    return { color, probability, delta, reasons };
  });

  const total = segments.reduce((sum, seg) => sum + Math.max(0, seg.probability), 0) || 1;

  return (
    <div
      className="live-win-bar"
      aria-label={isZh ? "实时胜率分布" : "Live win probabilities"}
    >
      <div className="win-bar-track">
        {segments.map(({ color, probability, delta, reasons }) => {
          const width = (Math.max(0, probability) / total) * 100;
          const isLight = color === "WHITE" || color === "ORANGE";
          const tooltipBody = (
            <div className="win-bar-tooltip">
              <div className="win-bar-tooltip__head">
                <span
                  className="seat-dot"
                  style={{ background: SEAT_COLORS[color] }}
                />
                <strong>{colorName(color, locale)}</strong>
                <span className="tabular-nums">{formatPercent(probability)}</span>
                {Math.abs(delta) >= 0.001 && (
                  <span
                    className={
                      delta > 0 ? "delta is-up tabular-nums" : "delta is-down tabular-nums"
                    }
                  >
                    {formatDelta(delta)}
                  </span>
                )}
              </div>
              {reasons.length > 0 && (
                <div className="win-bar-tooltip__reasons">
                  {reasons.map((r) => (
                    <span
                      key={r.label}
                      className={r.delta >= 0 ? "chip is-up" : "chip is-down"}
                    >
                      {reasonName(r.label, locale)}
                    </span>
                  ))}
                </div>
              )}
            </div>
          );

          return (
            <Tooltip key={color} title={tooltipBody} arrow placement="bottom">
              <div
                className={`win-bar-segment seat-${color.toLowerCase()} ${
                  isLight ? "is-light-bg" : ""
                }`}
                style={{
                  width: `${width}%`,
                  background: SEAT_COLORS[color],
                }}
              >
                {width >= 7.5 && (
                  <span className="win-bar-label tabular-nums">
                    {`${(probability * 100).toFixed(0)}%`}
                  </span>
                )}
              </div>
            </Tooltip>
          );
        })}
      </div>
      {onToggleHidden && (
        <button
          type="button"
          className="win-bar-toggle"
          onClick={onToggleHidden}
          title={isZh ? "隐藏胜率条" : "Hide win rate bar"}
        >
          {isZh ? "隐藏" : "Hide"}
        </button>
      )}
    </div>
  );
}
