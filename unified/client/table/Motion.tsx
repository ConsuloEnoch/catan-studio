import { useEffect, useState, useRef } from "react";
import CardArt from "@classic/components/CardArt";
import { type VisualCue, useActionCue } from "@classic/components/ActionFeedback";
import type { Card, Color, GameState } from "@classic/utils/api.types";
import { colorName, SEAT_COLORS, useLocale } from "@classic/i18n";
import "./motion.scss";

const face: Record<string, [Card, string, string]> = {
  PLAY_KNIGHT_CARD: ["KNIGHT", "骑士", "Knight"],
  PLAY_ROAD_BUILDING: ["ROAD_BUILDING", "筑路", "Road building"],
  PLAY_MONOPOLY: ["MONOPOLY", "垄断", "Monopoly"],
  PLAY_YEAR_OF_PLENTY: ["YEAR_OF_PLENTY", "丰收年", "Year of Plenty"],
};
const reduced = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
type Pawn = HTMLElement | SVGGElement;

// Use board coordinates. A camera pan/zoom during flight therefore keeps both
// the piece and the point of impact attached to the same tile.
export function movePawn(pawn: Pawn, dx: number, dy: number, size: number, pirate = false) {
  if (document.hidden || !pawn.animate || (!dx && !dy)) return;
  const target = pawn.parentElement;
  if (!target) return;
  const still = reduced();
  const ns = "http://www.w3.org/2000/svg";
  const burst = document.createElementNS(ns, "svg");
  burst.setAttribute("class", "raid-impact" + (pirate ? " wake" : ""));
  burst.setAttribute("viewBox", "-64 -64 128 128");
  burst.setAttribute("aria-hidden", "true");
  const diameter = size * 2.26;
  burst.setAttribute("width", String(diameter));
  burst.setAttribute("height", String(diameter));
  if (pawn instanceof SVGElement) {
    burst.setAttribute("x", String(-diameter / 2));
    burst.setAttribute("y", String(-diameter / 2));
  } else {
    burst.style.position = "absolute";
    burst.style.left =
      parseFloat(pawn.style.left) + (parseFloat(pawn.style.width) - diameter) / 2 + "px";
    burst.style.top =
      parseFloat(pawn.style.top) + (parseFloat(pawn.style.height) - diameter) / 2 + "px";
  }
  const ring = document.createElementNS(ns, "circle");
  ring.setAttribute("r", "45");
  ring.setAttribute("fill", "none");
  ring.setAttribute("stroke", "currentColor");
  ring.setAttribute("stroke-width", "3");
  burst.append(ring);
  const ripples = document.createElementNS(ns, "circle");
  ripples.setAttribute("r", "35");
  ripples.setAttribute("stroke", pirate ? "#e7ffff" : "#ffdc87");
  ripples.setAttribute("fill", "none");
  ripples.setAttribute("stroke-width", "2");
  ripples.setAttribute("stroke-dasharray", pirate ? "33 5 12 6" : "5 8");
  burst.append(ripples);
  if (!still) {
    for (let j = 0; j < 10; j++) {
      const fleck = document.createElementNS(ns, "path");
      fleck.setAttribute(
        "d",
        pirate ? "M-4 -54 Q0 -57 5 -54 Q0 -50 -4 -54" : "M-2 -46 L0 -60 L3 -48Z",
      );
      fleck.setAttribute("transform", "rotate(" + j * 36 + ")");
      fleck.setAttribute("fill", j % 2 ? "currentColor" : "#fff2ca");
      burst.append(fleck);
    }
  }
  target.append(burst);
  const tilt = dx > 0 ? -1 : 1;
  const lift = Math.min(size * 1.3, size * 0.56 + Math.hypot(dx, dy) * 0.125);
  const pose = (part: number, y: number, scale: number, degrees: number, offset: number) => ({
    transform:
      "translate(" +
      dx * part +
      "px," +
      (dy * part - y) +
      "px) rotate(" +
      degrees * tilt +
      "deg) scale(" +
      scale +
      ")",
    offset,
  });
  const flight = still
    ? undefined
    : pawn.animate(
        [
          pose(1, 0, 1, 0, 0),
          pose(0.91, lift * 0.58, 1.2, -9, 0.18),
          pose(0.48, lift, 1.43, 4, 0.39),
          pose(0.08, lift * 0.38, 1.22, 9, 0.555),
          pose(0, 0, 0.93, -3, 0.625),
          pose(0, size * 0.07, 1.09, 2, 0.739),
          pose(0, 0, 1, 0, 1),
        ],
        { duration: 690, easing: "linear" },
      );
  const blockade = target.querySelector(".blockade");
  const mark = still
    ? undefined
    : blockade?.animate([{ opacity: 0 }, { opacity: 1 }], {
        duration: 120,
        delay: 345,
        fill: "backwards",
      });
  const impact = burst.animate(
    still
      ? [{ opacity: 0.78 }, { opacity: 0 }]
      : [
          { transform: "scale(.22)", opacity: 0 },
          { transform: "scale(.55)", opacity: 1, offset: 0.16 },
          { transform: "scale(.89)", opacity: 0.97, offset: 0.64 },
          { transform: "scale(1.1)", opacity: 0 },
        ],
    {
      duration: still ? 430 : 550,
      delay: still ? 0 : 408,
      fill: "both",
      easing: "cubic-bezier(.22,.52,.41,1)",
    },
  );
  const clean = () => burst.remove();
  void impact.finished.then(clean, clean);
  return () => {
    flight?.cancel();
    mark?.cancel();
    impact.cancel();
    clean();
  };
}

export function TurnNotice({
  cue,
  next,
  names,
}: {
  cue: VisualCue | null;
  next: Color;
  names?: Partial<Record<Color, string>>;
}) {
  const { isZh, locale } = useLocale();
  if (!cue || !cue.comparable || cue.action[1] !== "END_TURN") return null;
  const label =
    cue.viewer === next
      ? isZh
        ? "轮到你了"
        : "Your turn"
      : (names?.[next] ?? colorName(next, locale)) + (isZh ? " 的回合" : "’s turn");
  return (
    <div key={cue.index} className="turn-notice" aria-hidden>
      <i style={{ background: SEAT_COLORS[next] }} />
      <strong>{label}</strong>
    </div>
  );
}

type Notice = {
  id: number;
  actor: Color;
  title: string;
  card?: Card;
  raid: boolean;
  victim?: Color;
  pirate?: boolean;
};
export function EventNotice({
  cue,
  names,
  armed,
  cloth,
}: {
  cue: VisualCue | null;
  names?: Partial<Record<Color, string>>;
  armed?: boolean;
  cloth?: boolean;
}) {
  const { locale, isZh } = useLocale();
  const [notice, setNotice] = useState<Notice | null>(null);
  const last = useRef<number | undefined>(undefined);
  const timer = useRef<number | undefined>(undefined);
  const name = (color: Color) =>
    cue?.viewer === color ? (isZh ? "你" : "You") : (names?.[color] ?? colorName(color, locale));
  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => {
    if (!cue || document.hidden || last.current === cue.index || !cue.comparable) return;
    const [actor, kind] = cue.action,
      dev = face[kind];
    const raid = kind === "MOVE_ROBBER";
    if (kind === "END_TURN") {
      setNotice(null);
      window.clearTimeout(timer.current);
      return;
    }
    if (!dev && !raid) return;
    last.current = cue.index;
    const victim = cue.victim;
    const noun = cue.pirate ? (isZh ? "海盗" : "Pirate") : isZh ? "强盗" : "Robber";
    const gain = cloth
      ? isZh
        ? "失去 1 匹布"
        : "lost 1 cloth"
      : isZh
        ? "失去 1 张资源"
        : "lost 1 resource";
    const title = raid
      ? victim
        ? name(victim) + " " + gain
        : noun + (isZh ? "已封锁此处" : " blockade")
      : armed
        ? isZh
          ? "骑士 · 改装战船"
          : "Knight · Warship"
        : dev[isZh ? 1 : 2];
    setNotice({ id: cue.index, actor, title, card: dev?.[0], raid, victim, pirate: cue.pirate });
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setNotice(null), raid ? 1760 : 1610);
  }, [cue, armed, cloth]);
  if (!notice) return null;
  return (
    <div
      className={
        "table-event" + (notice.raid ? " raid" : " played") + (notice.pirate ? " at-sea" : "")
      }
      aria-hidden
      key={notice.id}
    >
      {notice.card && (
        <span className="shown-card">
          <CardArt face={notice.card} />
        </span>
      )}
      <span className="event-words">
        <b style={{ color: SEAT_COLORS[notice.actor] }}>
          {name(notice.actor)}
          {notice.raid
            ? notice.pirate
              ? isZh
                ? " · 海盗"
                : " · Pirate"
              : isZh
                ? " · 强盗"
                : " · Robber"
            : isZh
              ? " 打出"
              : " played"}
        </b>
        <strong>{notice.title}</strong>
      </span>
    </div>
  );
}

export function ClassicNotice({ game }: { game: GameState }) {
  const cue = useActionCue();
  return (
    <>
      <EventNotice cue={cue} names={game.player_names} />
      {!game.winning_color && (
        <TurnNotice cue={cue} next={game.current_color} names={game.player_names} />
      )}
    </>
  );
}
