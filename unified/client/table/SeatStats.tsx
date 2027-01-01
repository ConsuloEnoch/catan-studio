import Road from "@mui/icons-material/SignpostRounded";
import Ship from "@mui/icons-material/SailingRounded";
import Village from "@mui/icons-material/HomeRounded";
import City from "@mui/icons-material/FortRounded";
import { useLocale } from "@classic/i18n";
import type { PlayerState } from "@classic/utils/api.types";
const rows = [
  ["SETTLEMENTS", 5, "村庄", "Settlements", Village],
  ["CITIES", 4, "城市", "Cities", City],
  ["ROADS", 15, "道路", "Roads", Road],
  ["SHIPS", 15, "船只", "Ships", Ship],
] as const;
export function SeatStats({
  playerState,
  playerKey,
}: {
  playerState: PlayerState;
  playerKey: string;
}) {
  const { isZh } = useLocale();
  return (
    <div className="seat-inventory">
      {rows.map(([field, total, cn, en, Icon]) => {
        const left = playerState[playerKey + "_" + field + "_AVAILABLE"];
        if (typeof left !== "number") return null;
        const text =
          (isZh ? cn + "已建 " : en + " built ") +
          (total - left) +
          (isZh ? "，剩余 " : ", left ") +
          left;
        return (
          <span key={field} data-stock={field} aria-label={text} title={text}>
            <Icon />
            {total - left}
          </span>
        );
      })}
    </div>
  );
}
