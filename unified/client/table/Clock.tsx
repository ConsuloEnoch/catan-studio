import { createContext, useContext, useEffect, useState, useRef } from "react";
import HourglassBottomRoundedIcon from "@mui/icons-material/HourglassBottomRounded";
import { useLocale } from "@classic/i18n";
import "./table.scss";

export type Timer = {
  seconds: number;
  until: number;
  now: number;
  timed_out: boolean;
  localUntil?: number;
};
const ClockContext = createContext<Timer | null | undefined>(null);
export const ClockScope = ClockContext.Provider;
export function DecisionClock() {
  return <Countdown clock={useContext(ClockContext)} mine />;
}
const choices = [30, 60, 90, 120, 0];
const key = "catan-studio.decisionSeconds";
export function savedSeconds() {
  try {
    const stored = Number(localStorage.getItem(key) ?? "90");
    return choices.includes(stored) ? stored : 90;
  } catch {
    return 90;
  }
}

// Anchor to host time on receipt, before playback queues any bot frames.
export function alignClock(timer?: Timer | null) {
  if (timer?.until && timer.localUntil == null)
    timer.localUntil = Date.now() + timer.until - timer.now;
  return timer;
}

type Options = {
  seconds: number;
  setSeconds: (s: number) => void;
  seats?: number;
  setSeats?: (n: number) => void;
};

export function TableSettings({ seconds, setSeconds, seats, setSeats }: Options) {
  const { isZh } = useLocale();
  return (
    <div className="common-settings">
      {setSeats && (
        <div className="table-size" role="group" aria-label={isZh ? "牌桌人数" : "Table size"}>
          {[3, 4].map((n) => (
            <button
              key={n}
              type="button"
              aria-pressed={seats === n}
              onClick={() => {
                if (seats !== n) setSeats(n);
              }}
            >
              {n}
              {isZh ? " 人局" : " players"}
            </button>
          ))}
        </div>
      )}
      <label className="limit-select">
        <span>{isZh ? "思考限时" : "Decision time"}</span>
        <select
          value={seconds}
          onChange={(e) => {
            const next = Number(e.target.value);
            try {
              localStorage.setItem(key, String(next));
            } catch {
              /* per game only */
            }
            setSeconds(next);
          }}
          aria-label={isZh ? "思考限时" : "Decision time"}
        >
          {choices.map((n) => (
            <option key={n} value={n}>
              {n ? n + (isZh ? " 秒" : " sec") : isZh ? "不限时" : "No limit"}
            </option>
          ))}
        </select>
      </label>
      {seconds > 0 && (
        <small>
          {isZh
            ? "每次决策单独计时，超时自动完成本步。"
            : "Each decision has its own clock. The host resolves an expired move."}
        </small>
      )}
    </div>
  );
}

export function Countdown({
  clock,
  onExpire,
  mine,
}: {
  clock?: Timer | null;
  onExpire?: () => Promise<void>;
  mine?: boolean;
}) {
  const { isZh } = useLocale();
  const [now, setNow] = useState(Date.now);
  const expire = useRef(onExpire);
  expire.current = onExpire;
  const end = clock?.localUntil ?? 0;
  useEffect(() => {
    if (!end) return;
    let stopped = false;
    let id: number;
    const tick = async () => {
      const at = Date.now();
      setNow(at);
      if (at >= end) {
        if (!expire.current) return;
        try {
          await expire.current();
        } catch {
          /* Network interruptions retry only this same indexed timeout. */
        }
        if (!stopped) id = window.setTimeout(tick, 1500);
      } else {
        id = window.setTimeout(tick, Math.min(1000, ((end - at - 1) % 1000) + 1));
      }
    };
    void tick();
    return () => {
      stopped = true;
      window.clearTimeout(id);
    };
  }, [end]);
  if (!clock?.seconds || !end) return null;
  const left = Math.min(clock.seconds, Math.max(0, Math.ceil((end - now) / 1000)));
  const text = Math.floor(left / 60) + ":" + String(left % 60).padStart(2, "0");
  return (
    <span
      role="timer"
      className={"decision-clock" + (left <= 10 ? " urgent" : "") + (mine ? " mine" : "")}
      aria-label={(isZh ? "思考剩余 " : "Decision time left ") + text}
      title={isZh ? "倒计时结束时自动完成本次决策" : "The host resolves this decision at zero"}
    >
      <HourglassBottomRoundedIcon />
      {text}
    </span>
  );
}
