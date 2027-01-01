import cn from "classnames";
import CircleIcon from "@mui/icons-material/Circle";

import { portLabel, resourceName, useLocale } from "../i18n";
import CardArt from "../components/CardArt";
import { SQRT3, tilePixelVector } from "../utils/coordinates";
import { portGeometry } from "../utils/boardLayout";
import type { ResourceCard, Tile, TileCoordinate } from "../utils/api.types";
import "./Tile.scss";

export function numberToPips(n: number) {
  // Number of outcomes for two d6, excluding seven (never a production tile).
  return Number.isInteger(n) && n >= 2 && n <= 12 && n !== 7 ? 6 - Math.abs(7 - n) : 0;
}

export function NumberToken({ number, flashing }: { number: number; flashing?: boolean }) {
  const pips = numberToPips(number);
  const { isZh } = useLocale();
  return (
    <div
      className={cn("number-token", {
        flashing,
        "number-token-red": number === 6 || number === 8,
      })}
    >
      <span>{number}</span>
      <span className="pips" role="img" aria-label={isZh ? `${pips} 个概率点` : `${pips} pips`}>
        {Array.from({ length: pips }, (_, i) => (
          <CircleIcon key={i} />
        ))}
      </span>
    </div>
  );
}

function Port({ tile, size }: { tile: Extract<Tile, { type: "PORT" }>; size: number }) {
  const { locale } = useLocale();
  const geometry = portGeometry(tile.direction, size);
  if (!geometry) return null;
  const { x, y, ends } = geometry;
  const resource = tile.resource;
  const label = portLabel(resource ? `2:1:${resource}` : "3:1", locale);
  return (
    <>
      {ends.map(([ex, ey], i) => (
        <span
          key={i}
          aria-hidden="true"
          className="port-pier"
          style={{
            left: (SQRT3 * size) / 2 + x,
            top: size + y,
            width: Math.hypot(ex - x, ey - y),
            transform: `translateY(-50%) rotate(${Math.atan2(ey - y, ex - x)}rad)`,
          }}
        />
      ))}
      <div
        className="port"
        data-resource={resource ?? "ANY"}
        role="img"
        title={label}
        aria-label={label}
        style={{ transform: `translate(${x}px, ${y}px)` }}
      >
        {resource ? <CardArt face={resource} /> : <span className="port-ship" />}
        <b>{resource ? "2:1" : "3:1"}</b>
      </div>
    </>
  );
}

const terrain: Record<ResourceCard | "DESERT", string> = {
  WOOD: "0% 0%",
  BRICK: "50% 0%",
  SHEEP: "100% 0%",
  WHEAT: "0% 100%",
  ORE: "50% 100%",
  DESERT: "100% 100%",
};

type TileProps = {
  center: [number, number];
  coordinate: TileCoordinate;
  tile: Tile;
  effect?: "rolled" | "blocked" | "raided";
  size: number;
  onClick?: React.MouseEventHandler<HTMLDivElement>;
  flashing: boolean;
  spotlight?: boolean;
};

export default function Tile({
  center,
  coordinate,
  tile,
  effect,
  size,
  onClick,
  flashing,
  spotlight = false,
}: TileProps) {
  const { locale, isZh } = useLocale();
  const w = SQRT3 * size;
  const h = 2 * size;
  const [x, y] = tilePixelVector(coordinate, size, ...center);
  const land = tile.type === "RESOURCE_TILE" || tile.type === "DESERT";
  const surface = tile.type === "RESOURCE_TILE" ? tile.resource : "DESERT";
  const title =
    tile.type === "RESOURCE_TILE"
      ? `${resourceName(tile.resource, locale)} · ${tile.number}`
      : tile.type === "DESERT"
        ? isZh
          ? "沙漠"
          : "Desert"
        : undefined;
  return (
    <div
      className={cn("tile", effect, {
        land,
        spotlight,
        "selectable-tile": flashing && land,
      })}
      role={land && flashing && !spotlight ? "button" : undefined}
      tabIndex={land && flashing && !spotlight ? 0 : undefined}
      aria-label={land && flashing ? title : undefined}
      onKeyDown={
        land && flashing
          ? (e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                e.currentTarget.click();
              }
            }
          : undefined
      }
      data-coordinate={coordinate.join(",")}
      title={title}
      style={{ left: x - w / 2, top: y - h / 2, width: w, height: h }}
      onClick={land ? onClick : undefined}
    >
      {land && <span className="terrain" style={{ backgroundPosition: terrain[surface] }} />}
      {tile.type === "RESOURCE_TILE" && <NumberToken number={tile.number} flashing={flashing} />}
      {tile.type === "PORT" && <Port tile={tile} size={size} />}
    </div>
  );
}
