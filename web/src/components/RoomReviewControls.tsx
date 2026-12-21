import { useState } from "react";
import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  TextField,
} from "@mui/material";
import type { useRoomReview } from "../hooks/useRoomReview";
import { useLocale } from "../i18n";
import {
  roomMessage,
  type RoomReviewStrategy,
  type RoomReportInfo,
} from "../utils/rooms";
import "./RoomReviewControls.scss";

type Props = { review: ReturnType<typeof useRoomReview>; host: boolean };

export default function RoomReviewControls({ review, host }: Props) {
  const { isZh } = useLocale();
  const { report, busy, problem, request } = review;
  const {
    options,
    report_id: id,
    through_index: done = 0,
    head_index: end = 0,
  } = report;
  const [open, setOpen] = useState(false);
  const [strategy, choose] = useState<RoomReviewStrategy>(
    report.strategy ?? "immediate",
  );
  const [budget, setBudget] = useState(String(report.simulations || 24));
  const simulations = strategy === "immediate" ? 0 : Number(budget);
  const valid =
    strategy === "immediate" ||
    (Number.isInteger(simulations) && simulations >= 1 && simulations <= 128);
  const modes: Record<RoomReviewStrategy, string> = {
    immediate: isZh ? "即时评估" : "Immediate",
    search: isZh ? "宗师前瞻" : "Grandmaster search",
    gnn: isZh ? "GNN-S 宗师前瞻" : "GNN-S Grandmaster",
  };
  const label = (row: Partial<RoomReportInfo>) => {
    if (!row.strategy) return isZh ? "读取报告中…" : "Loading report…";
    if (row.fallback) return isZh ? "公开胜利点评估" : "Public VP estimate";
    if (!row.simulations) return "LightGBM · " + modes.immediate;
    return (
      modes[row.strategy] +
      (isZh ? ` · ${row.simulations} 次/步` : ` · ${row.simulations} sims/move`)
    );
  };
  const stopped = report.status === "paused" || report.status === "failed";
  const unchanged =
    report.strategy === strategy &&
    report.simulations === simulations &&
    report.version === options?.version;
  const saved = report.reports?.find(
    (row) =>
      row.strategy === strategy &&
      row.simulations === simulations &&
      row.version === options?.version,
  );
  const statuses = {
    queued: isZh ? "等待计算" : "Queued",
    failed: isZh ? "计算中断" : "Interrupted",
    paused: isZh ? "已暂停" : "Paused",
    running: isZh ? "分析中" : "Analyzing",
    complete: isZh ? "已完成" : "Complete",
  };
  const status = statuses[report.status ?? "running"];
  const descriptions = {
    immediate: options?.search
      ? isZh
        ? "LightGBM 单步估值，生成最快。"
        : "Fast one-step LightGBM scoring."
      : isZh
        ? "用公开胜利点评估本局。"
        : "Uses public victory points.",
    search: options?.search
      ? isZh
        ? "使用 LightGBM 模拟后续回合，评估决策损失。"
        : "Look ahead using LightGBM to grade decisions."
      : isZh
        ? "需要四人局和可用的 LightGBM。"
        : "Requires four seats and LightGBM.",
    gnn: options?.gnn
      ? isZh
        ? "用 GNN-S 引导搜索，LightGBM 评估后续局面。"
        : "GNN-S guides the search. LightGBM evaluates the resulting positions."
      : isZh
        ? "需要四人标准 10 分局和已安装的 GNN-S。"
        : "Requires a standard four-player, 10-point game and GNN-S.",
  };

  return (
    <section
      className="room-review-model"
      aria-label={isZh ? "复盘模型" : "Review model"}
    >
      <div className="room-model-row">
        <strong>{isZh ? "复盘模型" : "Review model"}</strong>
        {host && options ? (
          <button
            className="studio-action-btn"
            disabled={busy}
            onClick={() => {
              choose(report.strategy ?? "immediate");
              setBudget(String(report.simulations || 24));
              setOpen(true);
            }}
          >
            {isZh ? "选择模型" : "Select model"}
          </button>
        ) : (
          !host && <small>{isZh ? "由房主选择" : "Selected by host"}</small>
        )}
      </div>
      <b title={report.version ?? undefined}>{label(report)}</b>
      {report.strategy && report.strategy !== "immediate" && (
        <small>
          {isZh
            ? "前瞻用于决策评分，胜率曲线仍由 LightGBM 估算。"
            : "Search grades decisions. LightGBM estimates the win curve."}
        </small>
      )}
      {!report.complete && end > 0 && (
        <>
          <progress
            max={end}
            value={done}
            aria-label={isZh ? "复盘进度" : "Review progress"}
          />
          <div className="room-model-row">
            <span role="status">
              {status} · {done} / {end}
            </span>
            {host && stopped && id && (
              <button
                className="studio-action-btn"
                disabled={busy}
                onClick={() => request({ report_id: id })}
              >
                {isZh ? "继续分析" : "Resume"}
              </button>
            )}
          </div>
          {!stopped && (
            <small>
              {isZh
                ? "可以离开此页，房主电脑会继续计算。"
                : "You can leave while the host continues calculating."}
            </small>
          )}
        </>
      )}
      {problem && (
        <p role="alert">
          {roomMessage(problem, isZh)}
          <Button size="small" disabled={busy} onClick={() => request()}>
            {isZh ? "刷新" : "Refresh"}
          </Button>
        </p>
      )}
      {host && options && (
        <Dialog
          className="room-model-dialog"
          open={open}
          onClose={() => setOpen(false)}
          fullWidth
          maxWidth="xs"
          aria-labelledby="room-review-title"
        >
          <DialogTitle id="room-review-title">
            {isZh ? "选择复盘模型" : "Select review model"}
          </DialogTitle>
          <DialogContent>
            <p>
              {isZh
                ? "所有玩家会看到同一份报告。切换时保留当前进度，之后可继续。"
                : "Everyone sees the same report. Switching saves the current progress."}
            </p>
            <div
              className="room-model-options"
              role="group"
              aria-label={isZh ? "决策评估方式" : "Decision evaluation"}
            >
              {(["immediate", "search", "gnn"] as const).map((mode) => {
                const enabled = mode === "immediate" || options[mode];
                return (
                  <button
                    key={mode}
                    disabled={!enabled}
                    aria-pressed={strategy === mode}
                    onClick={() => choose(mode)}
                  >
                    <strong>{modes[mode]}</strong>
                    <small>{descriptions[mode]}</small>
                  </button>
                );
              })}
            </div>
            {strategy !== "immediate" && (
              <TextField
                fullWidth
                size="small"
                type="number"
                label={isZh ? "每步模拟次数" : "Simulations per decision"}
                value={budget}
                onChange={(e) => setBudget(e.target.value)}
                error={!valid}
                inputProps={{ min: 1, max: 128, step: 1 }}
                helperText={
                  isZh
                    ? "1–128 次，默认 24 次。次数越多，耗时越长。"
                    : "1–128, default 24. Larger budgets take longer."
                }
              />
            )}
            {!!report.reports?.length && (
              <div className="room-model-history">
                <strong>{isZh ? "已保存的报告" : "Saved reports"}</strong>
                {report.reports.map((row) => (
                  <button
                    key={row.report_id}
                    onClick={() => {
                      setOpen(false);
                      request({ report_id: row.report_id });
                    }}
                  >
                    <span>
                      {label(row)}
                      <small>{row.version?.slice(0, 10)}</small>
                    </span>
                    <b>
                      {row.status === "complete"
                        ? isZh
                          ? "查看"
                          : "View"
                        : isZh
                          ? `续算 ${row.through_index}/${row.head_index}`
                          : `Resume ${row.through_index}/${row.head_index}`}
                    </b>
                  </button>
                ))}
              </div>
            )}
          </DialogContent>
          <DialogActions>
            <Button color="inherit" onClick={() => setOpen(false)}>
              {isZh ? "取消" : "Cancel"}
            </Button>
            <Button
              variant="contained"
              disabled={
                busy ||
                !valid ||
                (strategy !== "immediate" && !options[strategy]) ||
                (unchanged && !stopped)
              }
              onClick={() => {
                setOpen(false);
                request({ strategy, simulations });
              }}
            >
              {(unchanged && stopped) || (saved && !saved.complete)
                ? isZh
                  ? "继续分析"
                  : "Resume"
                : saved?.complete
                  ? isZh
                    ? "切换报告"
                    : "Switch report"
                  : isZh
                    ? "生成并共享"
                    : "Generate and share"}
            </Button>
          </DialogActions>
        </Dialog>
      )}
    </section>
  );
}
