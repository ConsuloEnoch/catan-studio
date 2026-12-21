import { useEffect, useState } from "react";
import Popover from "@mui/material/Popover";
import AddReactionRoundedIcon from "@mui/icons-material/AddReactionRounded";
import { SEAT_COLORS, resourceName, useLocale } from "../i18n";
import CardArt from "./CardArt";
import { RESOURCE_ORDER } from "../utils/resources";
import type { Reaction, ReactionKind, Room } from "../utils/rooms";
import type { ResourceCard } from "../utils/api.types";
import "./RoomReactions.scss";

const phrases = [
  ["nice", "👏", "好棋！", "Nice move!"],
  ["wow", "😮", "哇！", "Wow!"],
  ["thanks", "🙏", "谢谢！", "Thanks!"],
  ["wait", "⏳", "稍等一下", "One moment"],
  ["trade", "💬", "有人想换吗？", "Any trades?"],
  ["deal", "🤝", "我可以换", "I can trade"],
] as const;

export function ReactionButton({
  react,
  disabled,
}: {
  react: (kind: ReactionKind) => Promise<void>;
  disabled: boolean;
}) {
  const { locale, isZh } = useLocale();
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [cooling, setCooling] = useState(false);
  useEffect(() => {
    if (!cooling) return;
    const timer = window.setTimeout(() => setCooling(false), 1550);
    return () => window.clearTimeout(timer);
  }, [cooling]);
  const send = (kind: ReactionKind) => {
    setAnchor(null);
    setCooling(true);
    void react(kind);
  };
  const title = isZh ? "快捷回应" : "Quick reactions";
  return (
    <>
      <button
        className="studio-action-btn room-react"
        type="button"
        aria-expanded={!!anchor}
        aria-label={title}
        title={title}
        disabled={disabled || cooling}
        onClick={(e) => setAnchor(e.currentTarget)}
      >
        <AddReactionRoundedIcon fontSize="small" />
        <span>{isZh ? "回应" : "React"}</span>
      </button>
      <Popover
        open={!!anchor}
        anchorEl={anchor}
        onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: "bottom", horizontal: "right" }}
        transformOrigin={{ vertical: "top", horizontal: "right" }}
      >
        <section className="reaction-menu" aria-label={title}>
          <h3>{isZh ? "向全桌发送回应" : "React to the table"}</h3>
          <div className="reaction-phrases">
            {phrases.map(([kind, icon, zh, en]) => (
              <button
                key={kind}
                type="button"
                disabled={disabled}
                onClick={() => send(kind)}
              >
                <span aria-hidden>{icon}</span>
                {isZh ? zh : en}
              </button>
            ))}
          </div>
          <h3>{isZh ? "我需要…" : "Looking for…"}</h3>
          <div className="reaction-resources">
            {RESOURCE_ORDER.map((r) => (
              <button
                key={r}
                type="button"
                disabled={disabled}
                onClick={() => send(r)}
              >
                <CardArt face={r} />
                {resourceName(r, locale)}
              </button>
            ))}
          </div>
        </section>
      </Popover>
    </>
  );
}

function Bubble({ item, name }: { item: Reaction; name: string }) {
  const { locale, isZh } = useLocale();
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(false), item.ms);
    return () => window.clearTimeout(timer);
  }, [item.ms]);
  if (!visible) return null;
  const phrase = phrases.find(([key]) => item.kind === key);
  const resource = item.kind as ResourceCard;
  return (
    <div className="reaction-bubble">
      <strong style={{ color: SEAT_COLORS[item.color] }}>{name}</strong>
      {phrase ? (
        <span>
          {phrase[1]} {isZh ? phrase[2] : phrase[3]}
        </span>
      ) : (
        <span>
          {isZh ? "我需要" : "I need "}
          <CardArt face={resource} />
          {resourceName(resource, locale)}
        </span>
      )}
    </div>
  );
}

export function ReactionBubbles({
  reactions,
  room,
}: {
  reactions: Reaction[];
  room: Room;
}) {
  const { isZh } = useLocale();
  return (
    <div className="reaction-bubbles" aria-live="polite">
      {reactions.map((item) => (
        <Bubble
          key={item.id}
          item={item}
          name={
            room.viewer === item.color
              ? isZh
                ? "你"
                : "You"
              : (room.players[item.color] ?? item.color)
          }
        />
      ))}
    </div>
  );
}
