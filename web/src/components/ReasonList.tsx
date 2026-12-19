import { reasonHint, reasonName, useLocale } from "../i18n";
import type { AnalysisReason } from "../utils/api.types";

import "./ReasonList.scss";

export default function ReasonList({ reasons }: { reasons: AnalysisReason[] }) {
  const { locale } = useLocale();
  if (reasons.length === 0) {
    return null;
  }
  return (
    <ul className="reason-list">
      {reasons.map((reason) => (
        <li
          key={reason.label}
          className={
            reason.delta > 0
              ? "is-up"
              : reason.delta < 0
                ? "is-down"
                : undefined
          }
          title={reasonHint(reason, locale)}
        >
          {reasonName(reason.label, locale)}
        </li>
      ))}
    </ul>
  );
}
