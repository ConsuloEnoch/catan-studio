import {
  createContext,
  useContext,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { Dialog, useMediaQuery } from "@mui/material";
import ChatRoundedIcon from "@mui/icons-material/ChatRounded";
import CloseRoundedIcon from "@mui/icons-material/CloseRounded";
import NotificationsActiveRoundedIcon from "@mui/icons-material/NotificationsActiveRounded";
import NotificationsOffRoundedIcon from "@mui/icons-material/NotificationsOffRounded";
import { useChatSound } from "../hooks/useTableSound";
import SendRoundedIcon from "@mui/icons-material/SendRounded";
import { SEAT_COLORS, useLocale } from "../i18n";
import type { Color } from "../utils/api.types";
import { roomErrorCode, roomMessage, type ChatLine } from "../utils/rooms";
import "./RoomChat.scss";

type Props = {
  children: ReactNode;
  viewer: Color;
  messages: ChatLine[];
  send: (text: string) => Promise<void>;
  offline: boolean;
};

// The window belongs to the room. Only its trigger moves to a different
// header when the host starts the game or a player enters review.
const Trigger = createContext<ReactNode>(null);
export function ChatButton() {
  return useContext(Trigger);
}

function Preview({ line, open }: { line: ChatLine; open: () => void }) {
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(false), 4000);
    return () => window.clearTimeout(timer);
  }, []);
  if (!visible) return null;
  return (
    <button className="chat-preview" onClick={open} type="button" aria-live="polite">
      <b style={{ color: SEAT_COLORS[line.color] }} dir="auto">
        {line.name}
      </b>
      <span dir="auto">{line.text}</span>
    </button>
  );
}

export default function RoomChat({ viewer, messages, send, offline, children }: Props) {
  const { isZh, locale } = useLocale();
  const [open, setOpen] = useState(false);
  const sound = useChatSound(messages, viewer);
  const composing = useRef(false);
  const soundLabel = isZh ? "聊天提示音" : "Chat notifications";
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  const [read, setRead] = useState(messages[messages.length - 1]?.id ?? 0);
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const attachList = useCallback((el: HTMLDivElement | null) => {
    list.current = el;
    if (el) el.scrollTop = el.scrollHeight;
  }, []);
  const wide = useMediaQuery("(min-width: 1280px)");
  const label = isZh ? "房间聊天" : "Room chat";
  const newest = messages[messages.length - 1]?.id ?? 0;
  const unread = messages.filter((m) => m.id > read && m.color !== viewer);
  const preview = unread[unread.length - 1];

  useLayoutEffect(() => {
    if (!open) return;
    setRead(newest);
    if (follow.current && list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [open, newest, wide]);

  function close() {
    composing.current = false;
    setOpen(false);
    trigger.current?.focus();
  }
  function show() {
    follow.current = true;
    setOpen(true);
  }
  useEffect(() => {
    window.addEventListener("studio-open-chat", show);
    return () => window.removeEventListener("studio-open-chat", show);
  }, []);
  async function submit() {
    if (composing.current) return;
    const text = draft.trim();
    if (!text || sending || offline) return;
    setSending(true);
    setError("");
    try {
      await send(text);
      follow.current = true;
      setDraft((current) => (current === draft ? "" : current));
      if (list.current) list.current.scrollTop = list.current.scrollHeight;
    } catch (e) {
      setError(roomErrorCode(e));
    } finally {
      setSending(false);
    }
  }

  const content = open && (
    <div
      className="room-chat"
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape" && !event.nativeEvent.isComposing) close();
      }}
    >
      <div className="chat-heading">
        <ChatRoundedIcon fontSize="small" />
        <h2>{label}</h2>
        {sound.available && (
          <button
            type="button"
            aria-label={soundLabel}
            aria-pressed={sound.enabled}
            disabled={sound.failed}
            title={
              sound.failed
                ? isZh
                  ? "当前浏览器无法播放音频"
                  : "Audio unavailable in this browser"
                : soundLabel +
                  (sound.enabled ? (isZh ? " · 已开" : " · On") : isZh ? " · 已关" : " · Off")
            }
            className="chat-audio"
            onMouseDown={(e) => e.preventDefault()}
            onClick={sound.toggle}
          >
            {sound.enabled ? (
              <NotificationsActiveRoundedIcon fontSize="small" />
            ) : (
              <NotificationsOffRoundedIcon fontSize="small" />
            )}
            <span>{sound.failed ? (isZh ? "无音频" : "No audio") : isZh ? "提示音" : "Ping"}</span>
          </button>
        )}
        <button type="button" onClick={close} aria-label={isZh ? "关闭聊天" : "Close chat"}>
          <CloseRoundedIcon fontSize="small" />
        </button>
      </div>
      <div
        className="chat-list"
        ref={attachList}
        role="log"
        aria-label={isZh ? "聊天记录" : "Chat history"}
        aria-live="polite"
        tabIndex={0}
        onScroll={(e) => {
          const el = e.currentTarget;
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
      >
        <p className="chat-caption">
          {isZh ? "全房间可见 · 暂存最近 80 条" : "Visible to this room · Last 80 messages"}
        </p>
        {messages.length === 0 && (
          <div className="chat-empty">{isZh ? "和大家打个招呼吧" : "Say hello to the table"}</div>
        )}
        {messages.map((line) => {
          const mine = line.color === viewer;
          return (
            <div className={"chat-row" + (mine ? " mine" : "")} key={line.id}>
              <div className="chat-author">
                <b dir="auto" style={{ color: SEAT_COLORS[line.color] }}>
                  {line.name}
                </b>
                <time dateTime={new Date(line.id).toISOString()}>
                  {new Date(line.id).toLocaleTimeString(locale, {
                    hour: "2-digit",
                    minute: "2-digit",
                    hour12: false,
                  })}
                </time>
              </div>
              <div className="chat-text" dir="auto">
                {line.text}
              </div>
            </div>
          );
        })}
      </div>
      <form
        className="chat-compose"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        {offline ? (
          <p role="status">{isZh ? "正在重连，草稿已保留" : "Reconnecting. Draft preserved."}</p>
        ) : (
          error && (
            <p role="alert">
              {error === "network"
                ? isZh
                  ? "未收到发送确认，请先查看聊天记录。"
                  : "No confirmation. Check the chat before resending."
                : roomMessage(error, isZh)}
            </p>
          )
        )}
        <textarea
          rows={2}
          onBlur={() => {
            composing.current = false;
          }}
          onCompositionStart={() => {
            composing.current = true;
          }}
          onCompositionEnd={() => {
            composing.current = false;
          }}
          autoFocus
          maxLength={240}
          dir="auto"
          enterKeyHint="send"
          aria-label={isZh ? "聊天内容" : "Chat message"}
          placeholder={isZh ? "给房间里的所有人发消息…" : "Message everyone at the table…"}
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value);
            setError("");
          }}
          onKeyDown={(e) => {
            // Some WebViews drop isComposing on the final Enter while a
            // composition session is still active. Do not insert a newline
            // over the current selection, or submit a half-finished word.
            if (
              e.key === "Enter" &&
              composing.current &&
              !e.nativeEvent.isComposing &&
              e.nativeEvent.keyCode !== 229
            ) {
              e.preventDefault();
              return;
            }
            if (
              e.key === "Enter" &&
              !e.shiftKey &&
              !composing.current &&
              !e.nativeEvent.isComposing &&
              e.nativeEvent.keyCode !== 229
            ) {
              e.preventDefault();
              void submit();
            }
          }}
        />
        <div className="chat-controls">
          <small>{draft.length} / 240</small>
          <button
            type="submit"
            disabled={!draft.trim() || offline || sending}
            onMouseDown={(e) => e.preventDefault()}
          >
            <SendRoundedIcon fontSize="small" />
            {sending ? (isZh ? "发送中…" : "Sending…") : isZh ? "发送" : "Send"}
          </button>
        </div>
      </form>
    </div>
  );

  const button = (
    <>
      <button
        type="button"
        className="studio-action-btn chat-trigger"
        aria-label={label}
        aria-expanded={open}
        ref={trigger}
        title={label}
        onClick={open ? close : show}
      >
        <ChatRoundedIcon fontSize="small" />
        <span>{isZh ? "聊天" : "Chat"}</span>
        {!open && !!unread.length && (
          <b aria-label={isZh ? `${unread.length} 条未读` : `${unread.length} unread`}>
            {unread.length}
          </b>
        )}
      </button>
      {!open && preview && <Preview key={preview.id} line={preview} open={show} />}
    </>
  );
  return (
    <Trigger.Provider value={button}>
      {children}
      {open &&
        (wide ? (
          createPortal(
            <aside className="chat-side" aria-label={label}>
              {content}
            </aside>,
            document.body,
          )
        ) : (
          <Dialog
            open
            onClose={close}
            className="chat-dialog"
            aria-label={label}
            fullWidth
            maxWidth="xs"
          >
            {content}
          </Dialog>
        ))}
    </Trigger.Provider>
  );
}
