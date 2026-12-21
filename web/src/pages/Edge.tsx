import cn from "classnames";

import type { Color, Direction } from "../utils/api.types";
import {
  tilePixelVector,
  getEdgeTransform,
  type CubeCoordinate,
} from "../utils/coordinates";

function Road({ color }: { color: Color }) {
  return <div className={cn("road", color)}></div>;
}

export type EdgeId = `${number},${number}`;

export const toEdgeId = ([a, b]: [number, number]): EdgeId =>
  a < b ? `${a},${b}` : `${b},${a}`;

type EdgeProps = {
  id?: EdgeId;
  center: [number, number];
  coordinate: CubeCoordinate;
  size: number;
  direction: Direction;
  color: Color | null;
  flashing: boolean;
  playable?: boolean;
  landed?: boolean;
  spotlight?: boolean;
  onClick: React.MouseEventHandler;
};

export default function Edge({
  id,
  center,
  size,
  coordinate,
  direction,
  color,
  flashing,
  playable,
  landed,
  spotlight = false,
  onClick,
}: EdgeProps) {
  const [centerX, centerY] = center;
  const [tileX, tileY] = tilePixelVector(coordinate, size, centerX, centerY);
  const transform = getEdgeTransform(direction, size);

  return (
    <div
      id={id}
      className={cn("edge", direction, {
        "build-target": playable,
        "fresh-build": landed,
      })}
      role={playable ? "button" : undefined}
      aria-label={playable ? id : undefined}
      tabIndex={playable ? 0 : undefined}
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
        left: tileX,
        top: tileY,
        width: size * 0.9,
        transform: transform,
      }}
      onClick={onClick}
    >
      {color && <Road color={color} />}
      {flashing && <div className={cn("pulse", { spotlight })}></div>}
    </div>
  );
}
