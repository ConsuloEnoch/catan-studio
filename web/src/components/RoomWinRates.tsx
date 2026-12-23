import { colorName, formatPercent, SEAT_COLORS, useLocale } from "../i18n";
import type { GameState } from "../utils/api.types";
import type { RoomOdds } from "../utils/rooms";
import "./RoomWinRates.scss";

export function WinRateSetting({
  enabled,
  host,
  disabled,
  toggle,
}: {
  enabled: boolean;
  host: boolean;
  disabled: boolean;
  toggle: () => void;
}) {
  const { isZh } = useLocale();
  const label = isZh ? "全桌实时胜率" : "Live win rates for everyone";
  const value = enabled ? (isZh ? "开" : "On") : isZh ? "关" : "Off";
  return (
    <div className="room-odds-setting">
      <div>
        <strong>{label}</strong>
        <small>
          {host
            ? isZh
              ? "仅按公开信息估算，所有玩家同步显示。"
              : "Shared estimates use public information."
            : isZh
              ? "由房主统一设置"
              : "Controlled by the host"}
        </small>
      </div>
      {host ? (
        <button
          type="button"
          className="studio-action-btn"
          role="switch"
          aria-checked={enabled}
          disabled={disabled}
          aria-label={label}
          onClick={toggle}
        >
          <i aria-hidden />
          {value}
        </button>
      ) : (
        <b>{value}</b>
      )}
    </div>
  );
}

export function RoomWinRates({
  game,
  odds,
  failed,
}: {
  game: GameState;
  odds: RoomOdds | null;
  failed: boolean;
}) {
  const { isZh, locale } = useLocale();
  const fallback = game.colors.length === 3 || odds?.fallback;
  const source = fallback
    ? isZh
      ? "按公开胜利点估计"
      : "Public VP estimate"
    : isZh
      ? "公开信息 · LightGBM 估计"
      : "Public information · LightGBM estimate";
  return (
    <section
      className="room-odds"
      aria-label={isZh ? "全桌实时胜率" : "Live table win rates"}
      title={source}
    >
      <span>
        {fallback
          ? isZh
            ? "分数估算"
            : "VP estimate"
          : isZh
            ? "胜率"
            : "Win %"}
      </span>
      {failed ? (
        <small role="status">
          {isZh
            ? "胜率暂不可用，正在重试…"
            : "Estimates unavailable. Retrying…"}
        </small>
      ) : (
        game.colors.map((c) => {
          const name = game.player_names?.[c] ?? colorName(c, locale);
          const value = odds?.win_probabilities[c];
          return (
            <div key={c} title={name}>
              <i style={{ background: SEAT_COLORS[c] }} />
              <span>{name}</span>
              <strong>
                {value === undefined ? "—" : formatPercent(value)}
              </strong>
            </div>
          );
        })
      )}
    </section>
  );
}
