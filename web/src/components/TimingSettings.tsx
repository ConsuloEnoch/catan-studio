import { useLocale } from "../i18n";

export default function TimingSettings({
  presentationDelay,
  onPresentationDelay,
}: {
  presentationDelay: number;
  onPresentationDelay: (milliseconds: number) => void;
}) {
  const { isZh } = useLocale();
  return (
    <div className="timing-settings">
      <label className="presentation-delay">
        <span>{isZh ? "AI 演出延迟" : "Bot Delay"}</span>
        <input
          type="number"
          min={0}
          max={5000}
          aria-label={isZh ? "AI 演出延迟" : "Presentation Delay"}
          value={presentationDelay}
          onChange={(event) => onPresentationDelay(Number(event.target.value))}
        />
        <span>ms</span>
      </label>
      <p className="search-budget-hint">
        {isZh
          ? "仅控制 AI 动作显示前的停顿，不影响其决策质量。"
          : "Visual pause before a bot action appears. Does not affect AI strength."}
      </p>
    </div>
  );
}
