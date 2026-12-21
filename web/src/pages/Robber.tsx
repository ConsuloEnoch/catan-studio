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

export default function Robber({
  center,
  size,
  coordinate,
  moving,
  alerted,
  onDesert,
}: RobberProps) {
  const { isZh } = useLocale();
  const [x, y] = tilePixelVector(coordinate, size, ...center);
  const width = size * (onDesert ? 0.93 : 0.54);
  const label = isZh ? "强盗" : "Robber";

  return (
    <div
      role="img"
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
