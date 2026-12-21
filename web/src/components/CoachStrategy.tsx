import { readableActionText, useLocale } from "../i18n";
import type { CoachInfo, CoachStrategy } from "../utils/api.types";

import "./CoachStrategy.scss";

export function StrategySwitch({
  strategy,
  select,
  info,
  supported,
  opening = false,
  active,
}: {
  strategy: CoachStrategy;
  select: (strategy: CoachStrategy) => void;
  info: Pick<CoachInfo, "gnn_available" | "version"> | null;
  supported: boolean;
  opening?: boolean;
  active?: CoachStrategy;
}) {
  const { isZh } = useLocale();
  const unavailable = !supported
    ? isZh
      ? "GNN 仅适用于四人基础地图和标准规则。"
      : "GNN needs a four-player base map with standard rules."
    : info && !info.gnn_available
      ? isZh
        ? "当前未安装可用的 GNN 策略。"
        : "No GNN policy is available."
      : null;
  return (
    <section className="coach-strategy">
      <div className="coach-strategy__row">
        <span>{isZh ? "分析策略" : "Analysis policy"}</span>
        <div
          className="policy-picker"
          role="group"
          aria-label={isZh ? "分析策略" : "Analysis policy"}
        >
          <button
            type="button"
            aria-pressed={strategy === "stable"}
            onClick={() => select("stable")}
          >
            {isZh ? "稳定版" : "Stable"}
          </button>
          <button
            type="button"
            aria-pressed={strategy === "gnn"}
            disabled={!supported || !info?.gnn_available}
            onClick={() => select("gnn")}
          >
            {isZh ? "GNN 试用" : "GNN preview"}
          </button>
        </div>
      </div>
      <small>
        {unavailable ??
          (opening
            ? isZh
              ? "开局放村沿用地图规则。"
              : "Initial settlements use the opening rules."
            : strategy === "gnn" && active === "stable"
              ? isZh
                ? "此局面使用稳定版。"
                : "Stable analysis is active for this position."
              : strategy === "gnn"
                ? isZh
                  ? "GNN 优先探索候选路线，对手设置不变。"
                  : "GNN prioritizes search. Opponents stay unchanged."
                : isZh
                  ? "切换分析策略不会改变对手。"
                  : "Switching analysis leaves opponents unchanged.")}
      </small>
    </section>
  );
}

export function PrivateTurn() {
  const { isZh } = useLocale();
  return (
    <p className="coach-private">
      {isZh
        ? "对手正在行动。为保护暗牌信息，只展示公开局面。"
        : "Opponent’s turn. Only public information is shown to protect hidden cards."}
    </p>
  );
}

export function WinningLine({ line }: { line: string[] }) {
  const { locale, isZh } = useLocale();
  return (
    <span className="winning-line">
      <strong>{isZh ? "本回合可赢 · 已验证" : "Verified win this turn"}</strong>
      {line.length > 1 && (
        <span>
          {line.map((a) => readableActionText(a, locale)).join(" → ")}
        </span>
      )}
    </span>
  );
}

export function versionLabel(version: string) {
  return version.length > 22
    ? `${version.slice(0, 12)}…${version.slice(-6)}`
    : version;
}
