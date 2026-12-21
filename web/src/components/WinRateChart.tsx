import { useMemo, useRef, useState } from "react";

import {
  colorName,
  formatDelta,
  formatPercent,
  SEAT_COLORS,
  timelineActionLabel,
  useLocale,
} from "../i18n";
import type {
  Color,
  ReviewedDecision,
  TimelinePoint,
} from "../utils/api.types";

import "./WinRateChart.scss";

const PAD_TOP = 14;
const PAD_BOTTOM = 22;
type ChartDecision = Pick<ReviewedDecision, "seat" | "ply" | "grade">;

export default function WinRateChart({
  colors,
  points,
  humanColor,
  currentPly,
  decisions,
  onSelectPly,
  compact = false,
}: {
  colors: Color[];
  points: TimelinePoint[];
  humanColor?: Color | null;
  currentPly?: number;
  decisions?: ChartDecision[];
  onSelectPly?: (ply: number) => void;
  compact?: boolean;
}) {
  const { locale, isZh } = useLocale();
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const chartWidth = compact ? 360 : 760;
  const chartHeight = compact ? 160 : 128;
  const padLeft = compact ? 38 : 38;
  const padRight = compact ? 10 : 14;
  const innerW = chartWidth - padLeft - padRight;
  const innerH = chartHeight - PAD_TOP - PAD_BOTTOM;

  const maxPly = useMemo(
    () => (points.length > 0 ? points[points.length - 1].ply : 1),
    [points],
  );
  const minPly = useMemo(
    () => (points.length > 0 ? points[0].ply : 0),
    [points],
  );
  const plySpan = Math.max(1, maxPly - minPly);

  const xOf = (ply: number) => padLeft + ((ply - minPly) / plySpan) * innerW;
  const yOf = (prob: number) =>
    PAD_TOP + (1 - Math.max(0, Math.min(1, prob))) * innerH;

  const blunderPlies = useMemo(() => {
    const map = new Map<number, ChartDecision>();
    for (const d of decisions ?? []) {
      if (d.grade === "blunder") {
        map.set(d.ply, d);
      }
    }
    return map;
  }, [decisions]);

  const pointByPly = useMemo(() => {
    const map = new Map<number, TimelinePoint>();
    for (const pt of points) {
      map.set(pt.ply, pt);
    }
    return map;
  }, [points]);

  if (points.length === 0) {
    return (
      <div className="win-rate-chart is-empty">
        {isZh ? "暂无胜率时间轴数据…" : "No win-rate timeline yet…"}
      </div>
    );
  }

  const findNearestIndex = (clientX: number, clientY: number): number => {
    const svg = svgRef.current;
    if (!svg) return 0;
    const transform = svg.getScreenCTM?.();
    let relX: number;
    if (transform) {
      relX = new DOMPoint(clientX, clientY).matrixTransform(transform.inverse()).x;
    } else {
      const rect = svg.getBoundingClientRect();
      const scale = Math.min(rect.width / chartWidth, rect.height / chartHeight);
      if (!scale) return 0;
      relX = (clientX - rect.left - (rect.width - chartWidth * scale) / 2) / scale;
    }
    const targetPly = minPly + ((relX - padLeft) / innerW) * plySpan;
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < points.length; i += 1) {
      const dist = Math.abs(points[i].ply - targetPly);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = i;
      }
    }
    return bestIdx;
  };

  const hovered = hoverIdx !== null ? points[hoverIdx] : null;
  const activePly = currentPly ?? points[points.length - 1].ply;

  // Build subtle area fill for human seat curve if known
  const humanAreaPath =
    humanColor && points.length > 1
      ? [
          `M ${xOf(points[0].ply)} ${yOf(0)}`,
          ...points.map(
            (pt) => `L ${xOf(pt.ply)} ${yOf(pt.win_probs[humanColor] ?? 0)}`,
          ),
          `L ${xOf(points[points.length - 1].ply)} ${yOf(0)}`,
          "Z",
        ].join(" ")
      : null;

  return (
    <div
      className={`win-rate-chart ${compact ? "is-compact" : ""}`}
      aria-label={isZh ? "全场胜率走势图" : "Win rate timeline chart"}
    >
      <div className="win-rate-chart__legend">
        {colors.map((color) => (
          <span key={color} className="legend-item">
            <span
              className="legend-line"
              style={{ background: SEAT_COLORS[color] }}
            />
            <span>
              {colorName(color, locale)}
              {humanColor === color ? (isZh ? "（你）" : " (You)") : ""}
            </span>
          </span>
        ))}
        {blunderPlies.size > 0 && (
          <span className="legend-item">
            <span className="legend-dot is-blunder" />
            <span>{isZh ? "失误" : "Blunder"}</span>
          </span>
        )}
      </div>

      <div className="win-rate-chart__stage">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${chartWidth} ${chartHeight}`}
          preserveAspectRatio="xMidYMid meet"
          className="win-rate-svg"
          onMouseMove={(event) => setHoverIdx(findNearestIndex(event.clientX, event.clientY))}
          onMouseLeave={() => setHoverIdx(null)}
          onClick={(event) => {
            if (!onSelectPly) return;
            const idx = findNearestIndex(event.clientX, event.clientY);
            onSelectPly(points[idx].ply);
          }}
        >
          {/* Horizontal grid lines */}
          {[0.25, 0.5, 0.75, 1].map((tick) => {
            const y = yOf(tick);
            return (
              <g key={tick}>
                <line
                  x1={padLeft}
                  x2={chartWidth - padRight}
                  y1={y}
                  y2={y}
                  className="grid-line"
                />
                <text x={padLeft - 5} y={y + 3.5} className="axis-label">
                  {`${Math.round(tick * 100)}%`}
                </text>
              </g>
            );
          })}
          <text x={padLeft - 5} y={yOf(0) + 3.5} className="axis-label">
            0%
          </text>

          {/* X-axis endpoints */}
          <text x={padLeft} y={chartHeight - 5} className="axis-label-x">
            {`#${minPly}`}
          </text>
          <text
            x={chartWidth - padRight}
            y={chartHeight - 5}
            textAnchor="end"
            className="axis-label-x"
          >
            {`#${maxPly}`}
          </text>

          {/* Subtle human area tint */}
          {humanAreaPath && humanColor && (
            <path
              d={humanAreaPath}
              fill={SEAT_COLORS[humanColor]}
              fillOpacity={0.07}
            />
          )}

          {/* Seat curves */}
          {colors.map((color) => {
            const pathD = points
              .map(
                (pt, i) =>
                  `${i === 0 ? "M" : "L"} ${xOf(pt.ply).toFixed(1)} ${yOf(
                    pt.win_probs[color] ?? 0,
                  ).toFixed(1)}`,
              )
              .join(" ");
            return (
              <path
                key={color}
                d={pathD}
                fill="none"
                stroke={SEAT_COLORS[color]}
                strokeWidth={humanColor === color ? 2.4 : 1.65}
                strokeOpacity={humanColor && humanColor !== color ? 0.72 : 0.96}
                strokeLinejoin="round"
                strokeLinecap="round"
              />
            );
          })}

          {/* Blunder markers */}
          {[...blunderPlies.values()].map((decision) => {
            const pt = pointByPly.get(decision.ply);
            if (!pt) return null;
            const prob = pt.win_probs[decision.seat] ?? 0.25;
            return (
              <circle
                key={`b-${decision.ply}`}
                cx={xOf(decision.ply)}
                cy={yOf(prob)}
                r={4.2}
                fill="#ef6461"
                stroke="#0a1118"
                strokeWidth={1.3}
              />
            );
          })}

          {/* Current ply cursor */}
          <line
            x1={xOf(activePly)}
            x2={xOf(activePly)}
            y1={PAD_TOP}
            y2={chartHeight - PAD_BOTTOM}
            className="cursor-line"
          />

          {/* Hover cursor */}
          {hovered && (
            <line
              x1={xOf(hovered.ply)}
              x2={xOf(hovered.ply)}
              y1={PAD_TOP}
              y2={chartHeight - PAD_BOTTOM}
              className="hover-line"
            />
          )}
        </svg>

        {hovered && (
          <div
            className="chart-tooltip"
            style={{
              left:
                xOf(hovered.ply) > chartWidth * 0.65
                  ? "14px"
                  : "auto",
              right:
                xOf(hovered.ply) > chartWidth * 0.65
                  ? "auto"
                  : "14px",
            }}
          >
            <div className="chart-tooltip__head">
              <span className="tabular-nums">
                {isZh
                  ? `第 ${hovered.ply} 步 · 回合 ${hovered.turn}`
                  : `Ply ${hovered.ply} · Turn ${hovered.turn}`}
              </span>
              <strong>
                {timelineActionLabel(
                  hovered.action_type,
                  hovered.dice_total,
                  locale,
                )}
              </strong>
            </div>
            <div className="chart-tooltip__rows">
              {colors.map((color) => {
                const prob = hovered.win_probs[color] ?? 0;
                const luck = hovered.luck_delta[color] ?? 0;
                return (
                  <div key={color} className="chart-tooltip__row">
                    <span
                      className="dot"
                      style={{ background: SEAT_COLORS[color] }}
                    />
                    <span>{colorName(color, locale)}</span>
                    <strong className="tabular-nums">
                      {formatPercent(prob)}
                    </strong>
                    {hovered.action_type === "ROLL" &&
                      Math.abs(luck) >= 0.002 && (
                        <span
                          className={
                            luck > 0
                              ? "luck-tag is-up tabular-nums"
                              : "luck-tag is-down tabular-nums"
                          }
                        >
                          {isZh ? "运 " : ""}
                          {formatDelta(luck)}
                        </span>
                      )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
