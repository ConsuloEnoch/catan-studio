import Switch from "@mui/material/Switch";

import { useLocale } from "../i18n";
import type { PlayMode } from "../utils/playMode";

export default function PlayModeToggle({
  mode,
  onChange,
}: {
  mode: PlayMode;
  onChange: (mode: PlayMode) => void;
}) {
  const { isZh } = useLocale();
  return (
    <div className="play-mode-toggle">
      <span className={mode === "challenge" ? "is-active" : ""}>
        {isZh ? "挑战" : "Challenge"}
      </span>
      <Switch
        size="small"
        checked={mode === "coach"}
        onChange={(_, checked) => onChange(checked ? "coach" : "challenge")}
        slotProps={{
          input: { "aria-label": isZh ? "教练模式" : "Coach Mode" },
        }}
        color="primary"
      />
      <span className={mode === "coach" ? "is-active" : ""}>
        {isZh ? "教练" : "Coach"}
      </span>
    </div>
  );
}
