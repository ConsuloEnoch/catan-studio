import {
  colorName,
  formatDelta,
  SEAT_COLORS,
  useLocale,
} from "../i18n";
import type {
  BlunderReport,
  Color,
  GameTimelineResponse,
} from "../utils/api.types";

import "./LuckSkillPanel.scss";

const DICE_WAYS: Record<number, number> = {
  2: 1,
  3: 2,
  4: 3,
  5: 4,
  6: 5,
  7: 6,
  8: 5,
  9: 4,
  10: 3,
  11: 2,
  12: 1,
};

export default function LuckSkillPanel({
  timeline,
  report,
  onSelectPly,
}: {
  timeline: GameTimelineResponse | null;
  report: BlunderReport | null;
  onSelectPly: (ply: number) => void;
}) {
  const { locale, isZh } = useLocale();

  if (!timeline) {
    return (
      <section className="luck-panel">
        <header className="panel-heading">
          <h3>{isZh ? "运气与决策统计" : "Luck & Skill Stats"}</h3>
          <p>{isZh ? "正在生成本局运气归因…" : "Computing dice-luck breakdown…"}</p>
        </header>
      </section>
    );
  }

  const seatsSorted = [...timeline.colors].sort((a, b) => {
    const luckA = timeline.luck_summary[a]?.net_luck ?? 0;
    const luckB = timeline.luck_summary[b]?.net_luck ?? 0;
    return luckB - luckA;
  });
  const maxAbsLuck = Math.max(
    0.05,
    ...seatsSorted.map((c) => Math.abs(timeline.luck_summary[c]?.net_luck ?? 0)),
  );

  // Human decision quality stats
  const decisions = report?.decisions ?? [];
  const counts = { best: 0, "near-tie": 0, mistake: 0, blunder: 0 };
  let totalLoss = 0;
  for (const d of decisions) {
    counts[d.grade] += 1;
    totalLoss += d.loss;
  }
  const avgLoss = decisions.length > 0 ? totalLoss / decisions.length : 0;
  const accuracy = Math.max(0, Math.min(100, 100 - avgLoss * 240));

  // Dice histogram
  const totalRolls = Object.values(timeline.dice_histogram).reduce(
    (sum, n) => sum + n,
    0,
  );
  const maxRollCount = Math.max(
    1,
    ...Object.entries(DICE_WAYS).map(([num, ways]) =>
      Math.max(
        timeline.dice_histogram[num] ?? 0,
        (totalRolls * ways) / 36,
      ),
    ),
  );

  return (
    <section
      className="luck-panel"
      aria-label={isZh ? "运气与决策统计" : "Luck and skill stats"}
    >
      <header className="panel-heading">
        <h3>{isZh ? "运气 vs 决策拆解" : "Luck vs Skill"}</h3>
        <p>
          {isZh
            ? "以每次掷骰前后的胜率差累计衡量运气，点击极值可跳转对应回合。"
            : "Net luck sums win-rate swings immediately before and after each roll."}
        </p>
      </header>

      <div className="luck-card">
        <div className="luck-card__title">
          {isZh ? "骰子运气排行榜" : "Dice Luck Ranking"}
        </div>
        <div className="luck-bars">
          {seatsSorted.map((color: Color) => {
            const summary = timeline.luck_summary[color];
            const net = summary?.net_luck ?? 0;
            const halfWidth = (Math.abs(net) / maxAbsLuck) * 50;
            return (
              <div key={color} className="luck-row">
                <div className="luck-row__head">
                  <span className="luck-seat">
                    <span
                      className="dot"
                      style={{ background: SEAT_COLORS[color] }}
                    />
                    <strong>{colorName(color, locale)}</strong>
                    {timeline.human_color === color && (
                      <span className="you-chip">{isZh ? "你" : "You"}</span>
                    )}
                  </span>
                  <span
                    className={`luck-val tabular-nums ${
                      net > 0.001 ? "is-up" : net < -0.001 ? "is-down" : ""
                    }`}
                  >
                    {formatDelta(net)}
                  </span>
                </div>

                <div className="diverging-track">
                  <div className="diverging-mid" />
                  <div
                    className={`diverging-fill ${net >= 0 ? "is-pos" : "is-neg"}`}
                    style={
                      net >= 0
                        ? { left: "50%", width: `${halfWidth}%` }
                        : { left: `${50 - halfWidth}%`, width: `${halfWidth}%` }
                    }
                  />
                </div>

                <div className="luck-swings">
                  {summary?.biggest_gain_ply != null && (
                    <button
                      type="button"
                      className="swing-btn is-up tabular-nums"
                      onClick={() => onSelectPly(summary.biggest_gain_ply!)}
                    >
                      {isZh
                        ? `最欧 #${summary.biggest_gain_ply} (${formatDelta(summary.biggest_gain)})`
                        : `Best #${summary.biggest_gain_ply} (${formatDelta(summary.biggest_gain)})`}
                    </button>
                  )}
                  {summary?.biggest_drop_ply != null && (
                    <button
                      type="button"
                      className="swing-btn is-down tabular-nums"
                      onClick={() => onSelectPly(summary.biggest_drop_ply!)}
                    >
                      {isZh
                        ? `最非 #${summary.biggest_drop_ply} (${formatDelta(summary.biggest_drop)})`
                        : `Worst #${summary.biggest_drop_ply} (${formatDelta(summary.biggest_drop)})`}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {decisions.length > 0 && (
        <div className="luck-card">
          <div className="luck-card__title">
            <span>{isZh ? "你的决策评分" : "Decision Accuracy"}</span>
            <strong className="score-highlight tabular-nums">
              {accuracy.toFixed(0)}
            </strong>
          </div>
          <div className="grade-grid">
            <div className="grade-box is-best">
              <strong className="tabular-nums">{counts.best}</strong>
              <span>{isZh ? "最佳" : "Best"}</span>
            </div>
            <div className="grade-box is-close">
              <strong className="tabular-nums">{counts["near-tie"]}</strong>
              <span>{isZh ? "接近" : "Close"}</span>
            </div>
            <div className="grade-box is-mistake">
              <strong className="tabular-nums">{counts.mistake}</strong>
              <span>{isZh ? "偏差" : "Mistake"}</span>
            </div>
            <div className="grade-box is-blunder">
              <strong className="tabular-nums">{counts.blunder}</strong>
              <span>{isZh ? "失误" : "Blunder"}</span>
            </div>
          </div>
          <p className="luck-meta tabular-nums">
            {isZh
              ? `共评估 ${decisions.length} 步非强制决策 · 平均单步损失 ${(avgLoss * 100).toFixed(2)}%`
              : `${decisions.length} non-forced choices · avg loss ${(avgLoss * 100).toFixed(2)} pts`}
          </p>
        </div>
      )}

      <div className="luck-card">
        <div className="luck-card__title">
          <span>{isZh ? "骰子点数分布" : "Dice Distribution"}</span>
          <span className="luck-meta tabular-nums">
            {isZh ? `共 ${totalRolls} 次` : `${totalRolls} rolls`}
          </span>
        </div>
        <div className="dice-hist">
          {Object.entries(DICE_WAYS).map(([numStr, ways]) => {
            const actual = timeline.dice_histogram[numStr] ?? 0;
            const expected = (totalRolls * ways) / 36;
            const actualH = (actual / maxRollCount) * 100;
            const expPos = (expected / maxRollCount) * 100;
            const isHot = numStr === "6" || numStr === "8";
            return (
              <div key={numStr} className="dice-col" title={`${numStr}: ${actual} (exp ${expected.toFixed(1)})`}>
                <div className="dice-col__track">
                  <div
                    className={`dice-col__bar ${isHot ? "is-hot" : ""}`}
                    style={{ height: `${Math.max(2, actualH)}%` }}
                  />
                  {totalRolls > 0 && (
                    <div
                      className="dice-col__expected"
                      style={{ bottom: `${expPos}%` }}
                    />
                  )}
                </div>
                <span className={`dice-col__num ${isHot ? "is-hot" : ""}`}>
                  {numStr}
                </span>
                <span className="dice-col__cnt tabular-nums">{actual}</span>
              </div>
            );
          })}
        </div>
        <p className="luck-meta">
          {isZh ? "金色短线表示理论期望次数。" : "Gold ticks mark expected frequency."}
        </p>
      </div>
    </section>
  );
}
