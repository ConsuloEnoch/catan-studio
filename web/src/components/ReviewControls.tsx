import type { useDeepReports } from "../hooks/useDeepReports";
import { useLocale } from "../i18n";
import type { BlunderReport, ReportInfo } from "../utils/api.types";
import { versionLabel } from "./CoachStrategy";

export default function ReviewControls({
  reviews,
  stable,
  supported,
  head,
}: {
  reviews: ReturnType<typeof useDeepReports>;
  stable: BlunderReport | null;
  supported: boolean;
  head: number | null;
}) {
  const { isZh } = useLocale();
  const { catalog, selected, busy, problem, pollFailed, refresh, act } =
    reviews;
  const completed =
    catalog?.reports.filter((r) => r.status === "complete") ?? [];
  const jobs = catalog?.reports.filter((r) => r.status !== "complete") ?? [];
  const running = jobs.some((r) => r.status === "running");
  const currentReport = catalog?.reports.find(
    (r) => r.version === catalog.version && r.head_index === head,
  );
  const canStart =
    supported && catalog?.gnn_available && head !== null && head > 0;
  const label = (r: ReportInfo) =>
    `GNN · ${r.version.slice(0, 10)} · #${r.head_index} · ${r.simulations}${isZh ? " 次模拟" : " sims"}`;
  const stableVersion = stable?.version ?? catalog?.bound_version;
  const stableLabel =
    (isZh ? "稳定版 · 即时" : "Stable · immediate") +
    (stableVersion ? ` · ${versionLabel(stableVersion)}` : "");
  return (
    <section
      className="review-controls"
      aria-label={isZh ? "整局报告" : "Match reports"}
    >
      <div className="coach-strategy__row">
        <strong>{isZh ? "整局报告" : "Match reports"}</strong>
        {catalog && (
          <small title={catalog.version}>
            {isZh ? "当前版本" : "Installed"} · {versionLabel(catalog.version)}
          </small>
        )}
      </div>
      {!catalog && !pollFailed && (
        <small role="status">
          {isZh ? "正在读取报告版本…" : "Checking report versions…"}
        </small>
      )}
      <select
        className="review-controls__select"
        aria-label={isZh ? "查看报告" : "View report"}
        value={selected?.report_id ?? ""}
        disabled={busy}
        onChange={(e) => void act("read", e.target.value)}
      >
        <option value="">{stableLabel}</option>
        {completed.map((r) => (
          <option key={r.report_id} value={r.report_id} title={r.version}>
            {label(r)}
          </option>
        ))}
      </select>
      {selected && (
        <small title={selected.version}>
          {isZh
            ? `深度分析覆盖至第 ${selected.head_index} 步，共评 ${selected.decisions.length} 个决策。两版搜索深度不同，评分差异仅供参考。`
            : `Through ply ${selected.head_index} · ${selected.decisions.length} decisions. The reports use different search depths.`}
        </small>
      )}
      {catalog?.bound_version === null && (
        <small>
          {isZh
            ? "旧存档未记录原模型版本。"
            : "Original model version unknown for this legacy save."}
        </small>
      )}
      {catalog?.version_available === false && (
        <small className="version-warning">
          {isZh
            ? "对局原版本缺失。已保存的报告仍可查看。"
            : "Original model missing. Saved reports are still readable."}
        </small>
      )}
      {canStart && !currentReport && (
        <button
          type="button"
          className="studio-action-btn is-primary"
          disabled={busy || pollFailed || running}
          onClick={() => void act("start")}
        >
          {completed.length
            ? isZh
              ? "用当前版本重新评估"
              : "Re-evaluate with current version"
            : isZh
              ? "生成 GNN 深度报告"
              : "Generate GNN review"}
        </button>
      )}
      {canStart &&
        currentReport?.status === "complete" &&
        selected?.report_id !== currentReport.report_id && (
          <button
            type="button"
            className="studio-action-btn"
            disabled={busy}
            onClick={() => void act("read", currentReport.report_id)}
          >
            {isZh ? "查看当前版 GNN 报告" : "View current GNN review"}
          </button>
        )}
      {catalog && (!supported || !catalog.gnn_available) && (
        <small>
          {isZh
            ? "新建深度报告需要四人标准局和可用的 GNN。"
            : "New deep reports require a four-player base map and an installed GNN."}
        </small>
      )}
      {jobs.map((r) => (
        <div className="review-task" key={r.report_id}>
          <strong title={r.version}>{label(r)}</strong>
          <small role="status">
            {r.status === "running"
              ? isZh
                ? "后台分析中"
                : "Running in background"
              : r.status === "paused"
                ? isZh
                  ? "等待续算"
                  : "Paused"
                : isZh
                  ? "计算中断"
                  : "Interrupted"}
            {isZh
              ? ` · 已评 ${r.decision_count} 个决策 · 扫描 ${r.through_index}/${r.head_index} 步`
              : ` · ${r.decision_count} ${r.decision_count === 1 ? "decision" : "decisions"} · ${r.through_index}/${r.head_index} plies scanned`}
          </small>
          <progress
            aria-label={isZh ? "扫描进度" : "Scan progress"}
            max={Math.max(1, r.head_index)}
            value={r.through_index}
          />
          {r.status === "running" ? (
            <small>
              {isZh
                ? "可离开本页，保持工作台运行即可继续计算。"
                : "Keep Studio running. You can leave this page."}
            </small>
          ) : r.version_available === false ? (
            <small className="version-warning">
              {isZh
                ? "请恢复原版本后再续算。进度已保留。"
                : "Restore this version to resume. Progress is saved."}
            </small>
          ) : (
            <button
              type="button"
              className="studio-action-btn"
              disabled={busy || pollFailed || running}
              onClick={() => void act("start", r.report_id)}
            >
              {isZh ? "从断点继续" : "Resume review"}
            </button>
          )}
        </div>
      ))}
      {problem && (
        <small className="panel-error" role="alert">
          {problem === "start"
            ? isZh
              ? "未能确认任务已启动，请核对进度后重试。"
              : "Could not confirm the start. Check progress before retrying."
            : isZh
              ? "无法加载该报告，已保留当前选择。"
              : "Report unavailable. Your previous selection is unchanged."}
        </small>
      )}
      {pollFailed && (
        <div className="coach-strategy__row">
          <small role="alert">
            {isZh ? "无法读取任务进度。" : "Could not check progress."}
          </small>
          <button type="button" className="studio-action-btn" onClick={refresh}>
            {isZh ? "刷新" : "Refresh"}
          </button>
        </div>
      )}
    </section>
  );
}
