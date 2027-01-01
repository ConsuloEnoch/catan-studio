import type { ReactNode } from "react";
import { Countdown } from "@table/Clock";
import StyleRoundedIcon from "@mui/icons-material/StyleRounded";
import FortRoundedIcon from "@mui/icons-material/FortRounded";
import SignpostRoundedIcon from "@mui/icons-material/SignpostRounded";
import HomeRoundedIcon from "@mui/icons-material/HomeRounded";
import HandshakeRoundedIcon from "@mui/icons-material/HandshakeRounded";
import DirectionsRunRoundedIcon from "@mui/icons-material/DirectionsRunRounded";
import SkipNextRoundedIcon from "@mui/icons-material/SkipNextRounded";
import VolumeOffRoundedIcon from "@mui/icons-material/VolumeOffRounded";
import VolumeUpRoundedIcon from "@mui/icons-material/VolumeUpRounded";
import SportsScoreRoundedIcon from "@mui/icons-material/SportsScoreRounded";
import EmojiEventsRoundedIcon from "@mui/icons-material/EmojiEventsRounded";
import {
  actionRecordText,
  colorName,
  resourceName,
  SEAT_COLORS,
  timelineActionLabel,
  useLocale,
  type Locale,
} from "../i18n";
import type { Card, Color, GameState, ResourceCard } from "../utils/api.types";
import CardArt from "./CardArt";
import { RESOURCE_ORDER } from "../utils/resources";
import { useTableSound } from "../hooks/useTableSound";
import { type Cue, type VisualCue, useActionCue } from "./ActionFeedback";
import "./ActionStrip.scss";

const pips = [[], [5], [1, 9], [1, 5, 9], [1, 3, 7, 9], [1, 3, 5, 7, 9], [1, 3, 4, 6, 7, 9]];

export function Mark({ cue }: { cue: Pick<VisualCue, "action" | "dice"> }) {
  const kind = cue.action[1];
  if (cue.dice)
    return (
      <span className="roll-pair" aria-hidden>
        {cue.dice.map((n, i) => (
          <span className="die" key={i}>
            {pips[n].map((pos) => (
              <i
                key={pos}
                style={{
                  gridColumn: ((pos - 1) % 3) + 1,
                  gridRow: Math.ceil(pos / 3),
                }}
              />
            ))}
          </span>
        ))}
      </span>
    );
  if (kind === "BUILD_SETTLEMENT") return <HomeRoundedIcon />;
  if (kind === "BUILD_ROAD") return <SignpostRoundedIcon />;
  if (kind === "BUILD_CITY") return <FortRoundedIcon />;
  if (kind === "MOVE_ROBBER") return <DirectionsRunRoundedIcon />;
  if (kind === "END_TURN") return <SkipNextRoundedIcon />;
  if (kind.endsWith("TRADE")) return <HandshakeRoundedIcon />;
  // Only a played card is face up for the rest of the table.
  if (kind === "BUY_DEVELOPMENT_CARD") return <CardArt face="DEVELOPMENT_BACK" />;
  if (kind === "DISCARD_RESOURCE") return <CardArt face="RESOURCE_BACK" />;
  if (kind === "PLAY_KNIGHT_CARD") return <CardArt face="KNIGHT" />;
  if (kind === "PLAY_YEAR_OF_PLENTY") return <CardArt face="YEAR_OF_PLENTY" />;
  if (kind === "PLAY_MONOPOLY") return <CardArt face="MONOPOLY" />;
  if (kind === "PLAY_ROAD_BUILDING") return <CardArt face="ROAD_BUILDING" />;
  return <StyleRoundedIcon />;
}

function cardLabel(card: string, locale: Locale) {
  const dev: Record<string, [string, string]> = {
    KNIGHT: ["骑士", "Knight"],
    ROAD_BUILDING: ["修路", "Road Building"],
    YEAR_OF_PLENTY: ["丰收年", "Year of Plenty"],
    MONOPOLY: ["垄断", "Monopoly"],
    VICTORY_POINT: ["胜利点卡", "VP card"],
  };
  return dev[card]?.[locale === "zh" ? 0 : 1] ?? resourceName(card, locale);
}

function details(cue: Cue, game: GameState, name: (c: Color) => string, locale: Locale) {
  const [, kind, value] = cue.action;
  const zh = locale === "zh";
  const res = (r: string) => resourceName(r, locale);
  switch (kind) {
    case "ROLL":
      if (cue.total === 7) return zh ? "强盗出动" : "The robber strikes";
      if (cue.comparable && !cue.seats.some((s) => s.resources > 0))
        return zh ? "无人获得资源" : "No resources paid out";
      break;
    case "OFFER_TRADE":
    case "CONFIRM_TRADE": {
      const side = (offset: number) =>
        RESOURCE_ORDER.map((r, i) => {
          const n = value[offset + i];
          return n ? n + (zh ? "" : " ") + res(r) : "";
        })
          .filter(Boolean)
          .join(" + ");
      const partner = value[10];
      if (typeof partner === "string") {
        // On the receiving side, keep both the arrow and the hand deltas
        // in the viewer's direction.
        const receiving = partner === cue.viewer;
        const other = name(receiving ? cue.action[0] : partner);
        return (
          (zh ? "与 " : "With ") +
          other +
          " · " +
          (receiving ? side(5) + " → " + side(0) : side(0) + " → " + side(5))
        );
      }
      return side(0) + " → " + side(5);
    }
    case "ACCEPT_TRADE":
    case "REJECT_TRADE":
      if (game.current_prompt === "PLAY_TURN") return zh ? "无人接受报价" : "No takers";
      return (zh ? "报价人 " : "Offer from ") + name(game.colors[game.current_turn_index]);
    case "END_TURN":
      if (game.current_color === cue.viewer) return zh ? "轮到你了" : "Your turn";
      return zh ? "轮到 " + name(game.current_color) : name(game.current_color) + "’s turn";
    case "MOVE_ROBBER":
      if (value[1])
        return zh
          ? "抢走 " + name(value[1] as Color) + " 的一张牌"
          : "Stole from " + name(value[1] as Color);
      return zh ? "封锁地块" : "Blocked a tile";
    case "MARITIME_TRADE": {
      const give = value.slice(0, 4).filter((r): r is ResourceCard => !!r);
      return give.length && value[4] ? give.length + " " + res(give[0]) + " → " + res(value[4]) : "";
    }
    case "PLAY_MONOPOLY":
      return res(value);
    case "PLAY_YEAR_OF_PLENTY":
      return value.map((r) => res(r!)).join(" + ");
    case "PLAY_KNIGHT_CARD":
      return zh ? "移动强盗" : "Move the robber";
    case "PLAY_ROAD_BUILDING":
      return zh ? "最多免费修建 2 条道路" : "Up to 2 free roads";
  }
  return "";
}

const signed = (n: number) => (n > 0 ? "+" + n : "−" + Math.abs(n));

function ActionResult({ cue, game }: { cue: Cue; game: GameState }) {
  const { locale, isZh } = useLocale();
  const [actor, kind] = cue.action;
  const name = (c: Color) =>
    c === cue.viewer ? (isZh ? "你" : "You") : (game.player_names?.[c] ?? colorName(c, locale));
  const text = details(cue, game, name, locale);
  const effects: ReactNode[] = [];
  if (game.winning_color)
    effects.push(
      <b key="winner">
        {name(game.winning_color)} {isZh ? "获胜" : "wins"}
      </b>,
    );
  else if (cue.yourTurn && kind !== "END_TURN")
    effects.push(<b key="turn">{isZh ? "轮到你了" : "Your turn"}</b>);
  if (text)
    effects.push(
      cue.yourTurn && kind === "END_TURN" ? <b key="turn">{text}</b> : <span key="info">{text}</span>,
    );
  for (const s of cue.seats) {
    const delta = [];
    if (s.army) delta.push(isZh ? "最大骑士军" : "Largest Army");
    if (s.road) delta.push(isZh ? "最长道路" : "Longest Road");
    if (s.lostRoad) delta.push(isZh ? "失去最长道路" : "Lost Longest Road");
    if (s.points) delta.push(signed(s.points) + (isZh ? " 分" : " VP"));
    if (s.color !== cue.viewer && s.resources)
      delta.push(
        signed(s.resources) + (isZh ? " 张" : Math.abs(s.resources) === 1 ? " card" : " cards"),
      );
    if (delta.length)
      effects.push(
        <span key={s.color}>
          <strong style={{ color: SEAT_COLORS[s.color] }}>{name(s.color)}</strong> {delta.join(" ")}
        </span>,
      );
  }
  const hand = Object.entries(cue.hand).filter(([, n]) => n);
  return (
    <div className="action-result" key={cue.index}>
      <div className="action-mark" aria-hidden>
        {game.winning_color ? <EmojiEventsRoundedIcon /> : <Mark cue={cue} />}
      </div>
      <div className="action-copy">
        <div className="action-headline">
          <strong style={{ color: SEAT_COLORS[actor] }}>{name(actor)}</strong>
          {timelineActionLabel(kind, cue.total, locale)}
          {hand.length > 0 && (
            <div className="hand-change">
              {actor !== cue.viewer && <b>{isZh ? "你" : "You"}</b>}
              {hand.map(([card, n]) => (
                <span key={card} className={n > 0 ? "gain" : "loss"}>
                  <CardArt face={card as Card} />
                  {cardLabel(card, locale)} {signed(n)}
                </span>
              ))}
            </div>
          )}
        </div>
        {!!effects.length && <div className="action-effects">{effects}</div>}
      </div>
    </div>
  );
}

export default function ActionStrip({
  game,
  skip,
  onExpire,
}: {
  onExpire?: () => Promise<void>;
  game: GameState;
  skip?: () => void;
}) {
  const cue = useActionCue();
  const { locale, isZh } = useLocale();
  const sound = useTableSound(cue, !!game.winning_color);
  const label = isZh ? "动作音效" : "Action sounds";
  const last = game.action_records[game.action_records.length - 1];
  return (
    <div className="action-strip">
      <div
        role="status"
        aria-label={isZh ? "最近行动" : "Latest action"}
        aria-live="polite"
        aria-atomic="true"
        className="action-live"
      >
        {cue ? (
          <ActionResult cue={cue} game={game} />
        ) : (
          <div className="action-idle">
            <SportsScoreRoundedIcon />
            {last
              ? actionRecordText(game, last, locale)
              : isZh
                ? `率先拿到 ${game.game.vps_to_win} 分即可获胜`
                : `First to ${game.game.vps_to_win} victory points wins`}
          </div>
        )}
      </div>
      {game.clock?.timed_out && (
        <span className="timeout-tag">{isZh ? "超时自动操作" : "Timed out"}</span>
      )}
      {!game.winning_color && (
        <Countdown
          clock={game.clock}
          onExpire={onExpire}
          mine={!game.viewer_color || game.current_color === game.viewer_color}
        />
      )}
      {skip && (
        <button type="button" className="studio-action-btn is-active skip-moves" onClick={skip}>
          <SkipNextRoundedIcon fontSize="small" />
          {isZh ? "跳到最新" : "Go live"}
        </button>
      )}
      {sound.available && (
        <button
          type="button"
          className="studio-action-btn sound-toggle"
          aria-label={label}
          disabled={sound.failed}
          aria-pressed={sound.enabled}
          title={
            sound.failed
              ? isZh
                ? "当前浏览器无法播放音频"
                : "Audio unavailable in this browser"
              : label
          }
          onClick={sound.toggle}
        >
          {sound.enabled ? (
            <VolumeUpRoundedIcon fontSize="small" />
          ) : (
            <VolumeOffRoundedIcon fontSize="small" />
          )}
        </button>
      )}
    </div>
  );
}
