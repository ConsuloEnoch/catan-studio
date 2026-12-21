import { useCallback, useEffect, useRef, useState } from "react";

import {
  getDeepReview,
  listReviews,
  requestDeepReview,
} from "../utils/apiClient";
import type {
  BlunderReport,
  ReportInfo,
  ReviewIndex,
} from "../utils/api.types";

// Only observe the job here. Navigating away stops polling, never the server's review.
export function useDeepReports(gameId: string | undefined) {
  const [catalog, setCatalog] = useState<ReviewIndex | null>(null);
  const [selected, setSelected] = useState<(BlunderReport & ReportInfo) | null>(
    null,
  );
  const [pollFailed, setPollFailed] = useState(false);
  const [problem, setProblem] = useState<"start" | "read" | null>(null);
  const [refreshId, setRefreshId] = useState(0);
  const [busy, setBusy] = useState(false);
  const refresh = useCallback(() => setRefreshId((n) => n + 1), []);
  const pending = useRef(false);
  const current = useRef(0);

  useEffect(() => {
    current.current += 1;
    pending.current = false;
    setCatalog(null);
    setSelected(null);
    setBusy(false);
    setProblem(null);
    return () => {
      current.current += 1;
    };
  }, [gameId]);

  useEffect(() => {
    if (!gameId) return;
    let active = true;
    let timer: number | undefined;
    async function poll(id: string) {
      try {
        const data = await listReviews(id);
        if (!active) return;
        setCatalog(data);
        setPollFailed(false);
        if (data.reports.some((r) => r.status === "running")) {
          timer = window.setTimeout(() => void poll(id), 1600);
        }
      } catch {
        if (active) setPollFailed(true);
      }
    }
    void poll(gameId);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [gameId, refreshId]);

  async function act(action: "read" | "start", reportId?: string) {
    if (!gameId || pending.current) return;
    const generation = current.current;
    setProblem(null);
    if (action === "read" && !reportId) {
      setSelected(null);
      return;
    }
    pending.current = true;
    setBusy(true);
    try {
      if (action === "read" && reportId) {
        const report = await getDeepReview(gameId, reportId);
        if (
          report.report_id !== reportId ||
          !report.complete ||
          report.status !== "complete"
        ) {
          throw new Error("The selected report is incomplete");
        }
        if (generation === current.current) {
          setSelected({
            ...report,
            decisions: report.decisions.map((row) => ({
              ...row,
              seat: row.seat ?? report.seat,
            })),
          });
        }
      } else {
        const job = await requestDeepReview(gameId, reportId);
        if (generation !== current.current) return;
        setCatalog(
          (previous) =>
            previous && {
              ...previous,
              reports: [
                job,
                ...previous.reports.filter(
                  (r) => r.report_id !== job.report_id,
                ),
              ],
            },
        );
        refresh();
      }
    } catch {
      if (generation === current.current) {
        setProblem(action);
        // A timeout might still have created a task. Reconcile without a second POST.
        refresh();
      }
    } finally {
      if (generation === current.current) {
        pending.current = false;
        setBusy(false);
      }
    }
  }

  return { catalog, selected, busy, problem, pollFailed, refresh, act };
}
