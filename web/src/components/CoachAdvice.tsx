import { createContext, useContext, useState } from "react";
import {
  colorName,
  formatPercent,
  resourceName,
  SEAT_COLORS,
  useLocale,
} from "../i18n";
import type {
  DevelopmentEstimate,
  DiscardPlan,
  ResourceCard,
} from "../utils/api.types";
import { RESOURCE_ORDER } from "../utils/resources";
import CardArt from "./CardArt";
import "./CoachAdvice.scss";

export function ResourceBundle({ cards }: { cards: ResourceCard[] }) {
  const { locale } = useLocale();
  return (
    <div className="resource-bundle">
      {RESOURCE_ORDER.map((card) => {
        const n = cards.filter((x) => x === card).length;
        return (
          n > 0 && (
            <span key={card}>
              <CardArt face={card} />
              {resourceName(card, locale)} ×{n}
            </span>
          )
        );
      })}
    </div>
  );
}

const purchases = {
  zh: {
    city: "升级城市",
    settlement: "建村",
    development: "购买发展卡",
    road: "修路",
  },
  en: {
    city: "a city",
    settlement: "a settlement",
    development: "a development card",
    road: "a road",
  },
};

// Live analysis and the dialog share the selected plan, never the user's draft cards.
export const DiscardChoice = createContext<
  [number, (index: number) => void] | null
>(null);

export function DiscardAdvice({
  plan,
  onApply,
  disabled,
}: {
  plan: DiscardPlan;
  onApply?: (cards: ResourceCard[]) => void;
  disabled?: boolean;
}) {
  const { isZh, locale } = useLocale();
  const local = useState(0);
  const [index, setIndex] = useContext(DiscardChoice) ?? local;
  const option = plan.options[index] ?? plan.options[0];
  if (!option) return null;
  return (
    <section
      className="discard-advice"
      aria-label={isZh ? "教练弃牌方案" : "Coach discard plans"}
    >
      <div className="discard-advice__title">
        <strong>{isZh ? "教练弃牌方案" : "Coach discard plan"}</strong>
        <span>
          {isZh
            ? `已比较 ${plan.combinations} 种组合`
            : `${plan.combinations} combinations`}
        </span>
      </div>
      {plan.options.length > 1 && (
        <div
          className="discard-advice__choices"
          role="group"
          aria-label={isZh ? "切换方案" : "Compare plans"}
        >
          {plan.options.map((_, i) => (
            <button
              key={i}
              type="button"
              disabled={disabled}
              aria-pressed={i === index}
              onClick={() => setIndex(i)}
            >
              {i === 0
                ? isZh
                  ? "首选"
                  : "Top pick"
                : isZh
                  ? `方案 ${i + 1}`
                  : `Plan ${i + 1}`}
            </button>
          ))}
        </div>
      )}
      <div aria-live="polite">
        <div className="discard-advice__line">
          <b>
            {isZh
              ? `弃 ${option.discard.length} 张`
              : `Discard ${option.discard.length}`}
          </b>
          <ResourceBundle cards={option.discard} />
        </div>
        <div className="discard-advice__line is-keep">
          <b>
            {isZh
              ? `留 ${option.keep.length} 张`
              : `Keep ${option.keep.length}`}
          </b>
          <ResourceBundle cards={option.keep} />
        </div>
        {option.affords.length > 0 && (
          <p className="discard-advice__reason">
            {isZh ? "留下的资源足够" : "Enough for "}
            {option.affords
              .map((k) => purchases[locale][k])
              .join(isZh ? "或" : " or ")}
          </p>
        )}
      </div>
      <div className="discard-advice__foot">
        <span>
          {option.win_probability == null
            ? isZh
              ? "按留牌用途比较"
              : "Based on retained resources"
            : isZh
              ? `弃完后估计胜率 ${formatPercent(option.win_probability)}`
              : `Win estimate after discarding ${formatPercent(option.win_probability)}`}
        </span>
        {onApply && (
          <button
            type="button"
            className="discard-advice__apply"
            disabled={disabled}
            onClick={() => onApply([...option.discard])}
          >
            {isZh ? "按方案填入" : "Use this plan"}
          </button>
        )}
      </div>
    </section>
  );
}

const devTypes = [
  "KNIGHT",
  "VICTORY_POINT",
  "MONOPOLY",
  "YEAR_OF_PLENTY",
  "ROAD_BUILDING",
] as const;
const devLabels = {
  zh: ["骑士", "胜利点", "垄断", "丰收年", "修路"],
  en: [
    "Knight",
    "Victory point",
    "Monopoly",
    "Year of Plenty",
    "Road Building",
  ],
};

export function DevelopmentOdds({
  estimates,
}: {
  estimates?: DevelopmentEstimate[];
}) {
  const { isZh, locale } = useLocale();
  if (!estimates?.length) return null;
  return (
    <details className="dev-estimates">
      <summary>{isZh ? "对手发展卡推测" : "Opponent card estimates"}</summary>
      <p>
        {isZh
          ? "根据已出牌、你的牌与各家暗牌数，估计至少持有一张的概率。各项可能重叠。"
          : "Chance of holding at least one, based on played cards, your cards and public hand sizes. Types can overlap."}
      </p>
      {estimates.map(({ color, count, at_least_one }) => (
        <div key={color} className="dev-estimates__seat">
          <strong>
            <i
              style={{ backgroundColor: SEAT_COLORS[color] }}
              aria-hidden="true"
            />
            {colorName(color, locale)}
            {isZh ? ` · ${count} 张暗牌` : ` · ${count} hidden`}
          </strong>
          <dl>
            {devTypes.map((t, i) => (
              <div key={t}>
                <dt>{devLabels[locale][i]}</dt>
                <dd>{formatPercent(at_least_one[t])}</dd>
              </div>
            ))}
          </dl>
        </div>
      ))}
    </details>
  );
}
