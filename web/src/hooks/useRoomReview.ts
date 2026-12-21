import { useEffect, useState } from "react";
import {
  roomErrorCode,
  roomReview,
  type RoomReport,
  type RoomReviewChoice,
} from "../utils/rooms";

/** Only the host sends a choice. Every other request follows the room's selection. */
export function useRoomReview(code: string) {
  const [report, setReport] = useState<RoomReport>({ complete: false });
  const [command, setCommand] = useState<{ choice?: RoomReviewChoice }>({});
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    let timer: number;
    let choice = command.choice;
    let known: string | undefined;
    let progress = false;
    let watch = false;
    const load = async () => {
      // A lost acknowledgement is followed by a read, never another switch.
      const change = choice;
      choice = undefined;
      try {
        const next = await roomReview(
          code,
          controller.signal,
          { known, progress, watch },
          change,
        );
        if (controller.signal.aborted) return;
        setBusy(false);
        setProblem((current) => (current === "network" ? "" : current));
        if (!("unchanged" in next)) {
          if (next.report_id !== known) progress = false;
          known = next.report_id;
          progress ||= !!next.timeline;
          watch = next.complete;
          setReport((old) =>
            old.report_id === next.report_id
              ? { ...old, queued: false, error: undefined, ...next }
              : next,
          );
          if (!known && next.complete) return;
        }
        timer = window.setTimeout(load, watch ? 4000 : 1000);
      } catch (err) {
        if (controller.signal.aborted) return;
        setBusy(false);
        const reason = roomErrorCode(err);
        setProblem(reason);
        if (change || reason === "network") {
          timer = window.setTimeout(load, change ? 0 : 3000);
        }
      }
    };
    void load();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [code, command]);

  const request = (choice?: RoomReviewChoice) => {
    setBusy(true);
    setProblem("");
    setCommand({ choice });
  };
  return { report, busy, problem, request };
}
