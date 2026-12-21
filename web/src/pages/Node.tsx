import cn from "classnames";
import Tooltip from "@mui/material/Tooltip";

import {
  colorName,
  formatPercent,
  portLabel,
  resourceName,
  useLocale,
} from "../i18n";
import {
  tilePixelVector,
  getNodeDelta,
  SQRT3,
  type CubeCoordinate,
} from "../utils/coordinates";
import type {
  Building,
  Color,
  Direction,
  OpeningNodeScore,
} from "../utils/api.types";

type BuildingProps = {
  color: Color;
  building: Building | null;
};

function Building({ building, color }: BuildingProps) {
  const { isZh, locale } = useLocale();
  const type = building === "CITY" ? "city" : "settlement";
  const label = isZh ? (building === "CITY" ? "城市" : "村庄") : type;
  return (
    <div
      className={cn(color, type)}
      role="img"
      aria-label={`${colorName(color, locale)} ${label}`}
    />
  );
}

function heatColor(percentile: number): string {
  // percentile in [0, 1]: 0 = coral, 0.5 = amber, 1 = emerald
  const clamped = Math.max(0, Math.min(1, percentile));
  if (clamped < 0.5) {
    const t = clamped * 2;
    const r = Math.round(239 + (242 - 239) * t);
    const g = Math.round(100 + (169 - 100) * t);
    const b = Math.round(97 + (59 - 97) * t);
    return `rgb(${r}, ${g}, ${b})`;
  }
  const t = (clamped - 0.5) * 2;
  const r = Math.round(242 + (53 - 242) * t);
  const g = Math.round(169 + (201 - 169) * t);
  const b = Math.round(59 + (132 - 59) * t);
  return `rgb(${r}, ${g}, ${b})`;
}

type NodeProps = {
  id?: number;
  center: [number, number];
  size: number;
  coordinate: CubeCoordinate;
  direction: Direction;
  building: Building | null;
  color: Color | null;
  flashing: boolean;
  playable?: boolean;
  landed?: boolean;
  spotlight?: boolean;
  heatScore?: OpeningNodeScore;
  heatPercentile?: number;
  onHover?: (nodeId: number | null) => void;
  onClick: React.MouseEventHandler<HTMLDivElement>;
};

export default function Node({
  id,
  center,
  size,
  coordinate,
  direction,
  building,
  color,
  flashing,
  playable,
  landed,
  spotlight = false,
  heatScore,
  heatPercentile = 0.5,
  onHover,
  onClick,
}: NodeProps) {
  const { locale, isZh } = useLocale();
  const [centerX, centerY] = center;
  const w = SQRT3 * size;
  const h = 2 * size;
  const [tileX, tileY] = tilePixelVector(coordinate, size, centerX, centerY);
  const [deltaX, deltaY] = getNodeDelta(direction, w, h);
  const x = tileX + deltaX;
  const y = tileY + deltaY;

  const isTop3 = heatScore !== undefined && heatScore.rank <= 3;
  const ringColor = heatScore ? heatColor(heatPercentile) : undefined;

  const nodeEl = (
    <div
      className={cn("node", {
        "fresh-build": landed,
        "build-target": playable,
        "has-heatmap": Boolean(heatScore && !color),
        "is-top3": isTop3 && !color,
      })}
      role={playable ? "button" : undefined}
      tabIndex={playable ? 0 : undefined}
      aria-label={
        playable ? (isZh ? `建造点 ${id}` : `Build site ${id}`) : undefined
      }
      onKeyDown={
        playable
          ? (event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                event.currentTarget.click();
              }
            }
          : undefined
      }
      style={{
        width: size * 0.5,
        height: size * 0.5,
        left: x,
        top: y,
        transform: `translateY(-50%) translateX(-50%)`,
      }}
      onClick={onClick}
      onMouseEnter={
        heatScore && id !== undefined ? () => onHover?.(id) : undefined
      }
      onMouseLeave={heatScore ? () => onHover?.(null) : undefined}
    >
      {color && <Building key={building} building={building} color={color} />}
      {!color && heatScore && (
        <div
          className={cn("heat-ring", {
            "is-spotlight": spotlight,
            "is-top": isTop3,
          })}
          style={{
            borderColor: ringColor,
            boxShadow: isTop3
              ? `0 0 12px ${ringColor}, inset 0 0 6px ${ringColor}`
              : `0 0 6px ${ringColor}`,
          }}
        >
          {isTop3 && (
            <span
              className="heat-badge tabular-nums"
              style={{ background: ringColor }}
            >
              {heatScore.rank}
            </span>
          )}
        </div>
      )}
      {flashing && !heatScore && (
        <div className={cn("pulse", { spotlight })}></div>
      )}
    </div>
  );

  if (!heatScore || color) {
    return nodeEl;
  }

  return (
    <Tooltip
      arrow
      disableInteractive
      describeChild
      placement="top"
      title={
        <div className="heat-tooltip">
          <div className="heat-tooltip__head">
            <strong>
              {isZh ? `候选 #${heatScore.rank}` : `Rank #${heatScore.rank}`}
            </strong>
            <span className="tabular-nums">
              {isZh ? "估算胜率 " : "Est. win rate "}
              {formatPercent(heatScore.win_probability)}
            </span>
          </div>
          <div className="heat-tooltip__meta">
            <span>
              {isZh ? `点数期望：${heatScore.pips}` : `Pips: ${heatScore.pips}`}
            </span>
            <span>·</span>
            <span>{portLabel(heatScore.port, locale)}</span>
          </div>
          {heatScore.resources.length > 0 && (
            <div className="heat-tooltip__meta">
              {heatScore.resources
                .map((r) => resourceName(r, locale))
                .join(" / ")}
            </div>
          )}
        </div>
      }
    >
      {nodeEl}
    </Tooltip>
  );
}
