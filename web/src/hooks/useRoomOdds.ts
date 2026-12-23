import { useEffect, useState } from "react";
import { roomErrorCode, roomOdds, type RoomOdds } from "../utils/rooms";

export function useRoomOdds(code: string, index: number | undefined) {
  const [data, setData] = useState<RoomOdds | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setData(null);
    setFailed(false);
    if (index === undefined) return;
    const controller = new AbortController();
    let timer: number;
    const load = async () => {
      try {
        const result = await roomOdds(code, index, controller.signal);
        if (controller.signal.aborted || result.state_index !== index) return;
        setData(result);
        setFailed(false);
      } catch (error) {
        if (controller.signal.aborted) return;
        // A newer move or a host toggle can beat the next room heartbeat.
        const reason = roomErrorCode(error);
        setFailed(reason !== "room_changed" && reason !== "win_rates_hidden");
        timer = window.setTimeout(load, 3000);
      }
    };
    void load();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [code, index]);
  return { data: data?.state_index === index ? data : null, failed };
}
