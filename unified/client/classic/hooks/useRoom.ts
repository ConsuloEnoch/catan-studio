import { deferVisual, cancelVisual } from "virtual:studio-gesture";
import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useSnackbar } from "notistack";

import { useRoomPlayback } from "./useRoomPlayback";
import { useLocale } from "../i18n";
import type { Color, MoveRequest } from "../utils/api.types";
import type { PlayerSpec } from "../utils/apiClient";
import {
  configureBot,
  retryBot,
  forgetSeat,
  leaveRoom,
  playRoomAction,
  pollRoom,
  postChat,
  reactToRoom,
  roomErrorCode,
  roomMessage,
  setRoomWinRates,
  startRoom,
  type WinRateSetting,
  type Heartbeat,
  type ChatLine,
  type Reaction,
  type ReactionKind,
  type Room,
} from "../utils/rooms";

export function useRoom(code: string) {
  const navigate = useNavigate();
  const { isZh } = useLocale();
  const { enqueueSnackbar } = useSnackbar();
  const { present, ...playback } = useRoomPlayback();
  const [room, setRoom] = useState<Room | null>(null);
  const [offline, setOffline] = useState(false);
  const [expired, setExpired] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const revision = useRef(-1);
  const displayVersion = useRef(0);
  const [showWinRates, setShowWinRates] = useState(false);
  const syncDisplay = useCallback((next: Partial<WinRateSetting>) => {
    if (
      next.win_rate_version === undefined ||
      next.show_win_rates === undefined ||
      next.win_rate_version < displayVersion.current
    )
      return;
    displayVersion.current = next.win_rate_version;
    setShowWinRates(next.show_win_rates);
  }, []);
  const alive = useRef(true);
  const [reactions, setReactions] = useState<Reaction[]>([]);
  const seen = useRef("");
  const cursor = useRef(0);
  const [messages, setMessages] = useState<ChatLine[]>([]);
  const appendChat = useCallback((incoming: ChatLine[]) => {
    if (!incoming.length) return;
    setMessages((previous) => {
      const byId = new Map(previous.map((line) => [line.id, line]));
      for (const line of incoming) byId.set(line.id, line);
      return [...byId.values()].sort((a, b) => a.id - b.id).slice(-80);
    });
  }, []);

  const chat = async (text: string) => {
    const sent = await postChat(code, text);
    // Only advance the cursor after polling. A simultaneous reply from another
    // seat can have an earlier ID and still be in transit.
    if (alive.current) appendChat([sent]);
  };

  const showReactions = useCallback((incoming: Reaction[]) => {
    if (!incoming.length) return;
    setReactions((old) => {
      const fresh = incoming.filter((item) => !old.some((r) => item.id === r.id));
      return fresh.length
        ? [...old.filter((r) => !fresh.some((item) => r.color === item.color)), ...fresh]
        : old;
    });
  }, []);

  const react = async (kind: ReactionKind) => {
    try {
      const item = await reactToRoom(code, kind);
      if (alive.current) showReactions([item]);
    } catch (error) {
      if (alive.current)
        enqueueSnackbar(roomMessage(roomErrorCode(error), isZh), {
          variant: "warning",
        });
    }
  };

  const receive = useCallback(
    (next: Heartbeat | Room) => {
      if (!alive.current) return;
      syncDisplay(next);
      if (next.revision < revision.current) return;
      setOffline(false);
      if (next.revision === revision.current) {
        // A heartbeat must not clear a partially selected build or discard.
        setRoom((current) =>
          current && current.online.join() !== next.online.join()
            ? { ...current, online: next.online }
            : current,
        );
      } else if ("state" in next) {
        const initial = revision.current < 0;
        revision.current = next.revision;
        const publish = (caughtUp: boolean) => {
          if (!alive.current || revision.current !== next.revision) return;
          setRoom(next);
          present(next, initial || caughtUp);
        };
        if (!initial && next.state && deferVisual(revision, () => publish(true))) return;
        cancelVisual(revision);
        publish(false);
      }
    },
    [present, syncDisplay],
  );

  useEffect(() => {
    alive.current = true;
    const controller = new AbortController();
    let timer: number;
    const poll = async () => {
      let delay = 80;
      try {
        const result = await pollRoom(
          code,
          revision.current,
          controller.signal,
          seen.current,
          cursor.current,
          displayVersion.current,
        );
        if (controller.signal.aborted) return;
        const previous = seen.current;
        seen.current = result.reactions?.map((item) => item.id).join(",") ?? "";
        showReactions(result.reactions ?? []);
        if (result.chat?.length) {
          appendChat(result.chat);
          cursor.current = result.chat[result.chat.length - 1].id;
        }
        receive(result);
        if (
          !("state" in result) &&
          !result.waited &&
          !result.chat?.length &&
          previous === seen.current
        )
          delay = 1000;
      } catch (error) {
        if (controller.signal.aborted) return;
        const reason = roomErrorCode(error);
        if (reason === "room_not_found" || reason === "invalid_seat") {
          forgetSeat(code);
          setExpired(reason);
          return;
        }
        setOffline(true);
        delay = 3000;
      }
      if (!controller.signal.aborted) timer = window.setTimeout(poll, delay);
    };
    void poll();
    return () => {
      alive.current = false;
      cancelVisual(revision);
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [code, receive, showReactions, appendChat]);

  const run = useCallback(
    async (task: () => Promise<void>) => {
      if (pending.current || offline) return;
      pending.current = true;
      setBusy(true);
      try {
        await task();
      } catch (error) {
        if (!alive.current) return;
        const reason = roomErrorCode(error);
        if (reason === "network") setOffline(true);
        enqueueSnackbar(roomMessage(reason, isZh), { variant: "warning" });
        // Polling will reconcile a lost reply. Never retry a move automatically.
      } finally {
        pending.current = false;
        if (alive.current) setBusy(false);
      }
    },
    [offline, isZh, enqueueSnackbar],
  );

  const send = useCallback(
    (index: number, actions: MoveRequest[]) =>
      run(async () => {
        for (const action of actions) {
          if (!alive.current) break;
          const result = await playRoomAction(code, index, action);
          receive(result);
          if (!result.state || result.state.winning_color) break;
          index = result.state.state_index;
        }
      }),
    [code, run, receive],
  );

  const start = () =>
    run(async () => {
      if (room) receive(await startRoom(room));
    });
  const toggleWinRates = () =>
    run(async () => {
      const display = await setRoomWinRates(code, !showWinRates, displayVersion.current);
      if (alive.current) syncDisplay(display);
    });
  const setBot = (color: Color, spec: PlayerSpec | null) =>
    run(async () => {
      if (room) receive(await configureBot(room, color, spec));
    });
  const retry = () =>
    run(async () => {
      if (room) receive(await retryBot(room));
    });
  const leave = (color: Color) =>
    run(async () => {
      if (!room) return;
      const result = await leaveRoom(room, color);
      if ("left" in result) {
        forgetSeat(code);
        if (alive.current) navigate("/rooms", { replace: true });
      } else receive(result);
    });
  return {
    room,
    offline,
    busy,
    expired,
    start,
    showWinRates,
    toggleWinRates,
    leave,
    send,
    setBot,
    retry,
    ...playback,
    react,
    reactions,
    messages,
    chat,
  };
}
