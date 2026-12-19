import { formatSearchStatus, useLocale } from "../i18n";
import type { SearchSnapshot } from "../utils/api.types";

import "./SearchStatus.scss";

export default function SearchStatus({
  snapshot,
  onStop,
  onResume,
}: {
  snapshot: SearchSnapshot;
  onStop?: () => void;
  onResume?: () => void;
}) {
  const { locale, isZh } = useLocale();
  const label = snapshot.running
    ? isZh
      ? "前瞻搜索中"
      : "Searching"
    : onResume
      ? isZh
        ? "已暂停"
        : "Paused"
      : snapshot.source === "search"
        ? isZh
          ? "搜索完成"
          : "Search finished"
        : isZh
          ? "即时初评"
          : "First look";

  return (
    <div className="search-status-row">
      <div className="search-status-copy">
        <p className="search-kicker">{label}</p>
        <p
          className={
            snapshot.source === "search"
              ? "search-status is-search tabular-nums"
              : "search-status is-immediate tabular-nums"
          }
        >
          {formatSearchStatus(snapshot, locale)}
        </p>
      </div>
      {snapshot.running && onStop && (
        <button type="button" className="stop-search" onClick={onStop}>
          {isZh ? "暂停" : "Stop"}
        </button>
      )}
      {!snapshot.running && onResume && (
        <button type="button" className="stop-search" onClick={onResume}>
          {isZh ? "继续" : "Resume"}
        </button>
      )}
    </div>
  );
}
