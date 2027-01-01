import { useLayoutEffect, useRef } from "react";
import { movePawn } from "@table/Motion";
import { tilePixelVector, type CubeCoordinate } from "../utils/coordinates";
import { useLocale } from "../i18n";

type RobberProps = {
  center: [number, number];
  size: number;
  coordinate: CubeCoordinate;
  moving?: boolean;
  alerted?: boolean;
  onDesert?: boolean;
};

export default function Robber({ center, size, coordinate, moving, alerted, onDesert }: RobberProps) {
  const { isZh } = useLocale();
  const [x, y] = tilePixelVector(coordinate, size, ...center);
  const width = size * (onDesert ? 0.93 : 0.54);
  const label = isZh ? "强盗" : "Robber";
  const piece = useRef<HTMLDivElement>(null);
  const current = [x - (onDesert ? 0 : size * 0.56), y + (onDesert ? 0 : size * 0.2)];
  const previous = useRef(current);
  const key = coordinate.join(",");
  useLayoutEffect(() => {
    const old = previous.current;
    previous.current = current;
    if (piece.current && moving) {
      return movePawn(piece.current, old[0] - current[0], old[1] - current[1], size);
    }
  }, [key, moving]);

  return (
    <div
      role="img"
      data-pawn="robber"
      ref={piece}
      title={label}
      aria-label={label}
      className={`robber${moving ? " moving" : ""}${alerted ? " alerted" : ""}`}
      style={{
        width,
        height: width,
        left: x - width / 2 - (onDesert ? 0 : size * 0.56),
        top: y - width / 2 + (onDesert ? 0 : size * 0.2),
      }}
    />
  );
}
