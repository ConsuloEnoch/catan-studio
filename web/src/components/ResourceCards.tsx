import { Paper } from "@mui/material";

import { resourceShort, useLocale } from "../i18n";
import { type Card, type PlayerState } from "../utils/api.types";

import "./PlayerStateBox.scss";

export default function ResourceCards({
  playerState,
  playerKey,
}: {
  playerState: PlayerState;
  playerKey: string;
}) {
  const { locale, isZh } = useLocale();
  const amount = (card: Card) => {
    const value = playerState[`${playerKey}_${card}_IN_HAND`];
    return typeof value === "number" ? value : undefined;
  };

  if (amount("WOOD") === undefined) {
    return (
      <FaceDownCards
        resources={Number(
          playerState[`${playerKey}_NUM_RESOURCES_IN_HAND`] ?? 0,
        )}
        developments={Number(
          playerState[`${playerKey}_NUM_DEVELOPMENT_CARDS_IN_HAND`] ?? 0,
        )}
      />
    );
  }

  const resEntries: Array<{ key: Card; cls: string; title: string }> = [
    { key: "WOOD", cls: "wood-cards", title: isZh ? "木材" : "Wood" },
    { key: "BRICK", cls: "brick-cards", title: isZh ? "砖块" : "Brick" },
    { key: "SHEEP", cls: "sheep-cards", title: isZh ? "羊毛" : "Sheep" },
    { key: "WHEAT", cls: "wheat-cards", title: isZh ? "小麦" : "Wheat" },
    { key: "ORE", cls: "ore-cards", title: isZh ? "矿石" : "Ore" },
  ];

  const devEntries: Array<{ key: Card; tag: string; title: string }> = [
    { key: "VICTORY_POINT", tag: "VP", title: isZh ? "胜利点卡" : "VP Card" },
    { key: "KNIGHT", tag: isZh ? "骑" : "KN", title: isZh ? "骑士卡" : "Knight" },
    { key: "MONOPOLY", tag: isZh ? "垄" : "MO", title: isZh ? "垄断卡" : "Monopoly" },
    {
      key: "YEAR_OF_PLENTY",
      tag: isZh ? "丰" : "YP",
      title: isZh ? "丰收年" : "Year of Plenty",
    },
    {
      key: "ROAD_BUILDING",
      tag: isZh ? "路" : "RB",
      title: isZh ? "修路卡" : "Road Building",
    },
  ];

  const hasAnyRes = resEntries.some((item) => (amount(item.key) ?? 0) > 0);
  const hasAnyDev = devEntries.some((item) => (amount(item.key) ?? 0) > 0);

  return (
    <div className="resource-cards" title={isZh ? "手牌资源" : "Resource Cards"}>
      {resEntries.map(({ key, cls, title }) => {
        const count = amount(key) ?? 0;
        if (count === 0) return null;
        return (
          <div key={key} className={`${cls} center-text card`} title={`${title}: ${count}`}>
            <Paper>
              <span className="tabular-nums">{count}</span>
              <span className="card-micro">{resourceShort(key, locale)}</span>
            </Paper>
          </div>
        );
      })}
      {hasAnyRes && hasAnyDev && <div className="separator" />}
      {devEntries.map(({ key, tag, title }) => {
        const count = amount(key) ?? 0;
        if (count === 0) return null;
        return (
          <div
            key={key}
            className="dev-cards center-text card"
            title={`${title}: ${count}`}
          >
            <Paper>
              <span className="tabular-nums">{count}</span>
              <span className="card-micro">{tag}</span>
            </Paper>
          </div>
        );
      })}
      {!hasAnyRes && !hasAnyDev && (
        <span className="empty-hand-label">{isZh ? "空手牌" : "Empty"}</span>
      )}
    </div>
  );
}

function FaceDownCards({
  resources,
  developments,
}: {
  resources: number;
  developments: number;
}) {
  const { isZh } = useLocale();
  return (
    <div className="resource-cards" title={isZh ? "暗置手牌" : "Resource Cards"}>
      {resources !== 0 && (
        <div
          className="hidden-cards center-text card"
          title={isZh ? `${resources} 张资源牌` : `${resources} Resource Card(s)`}
        >
          <Paper>
            <span className="tabular-nums">{resources}</span>
            <span className="card-micro">{isZh ? "资" : "RES"}</span>
          </Paper>
        </div>
      )}
      {developments !== 0 && (
        <div
          className="dev-cards center-text card"
          title={isZh ? `${developments} 张发展卡` : `${developments} Dev Card(s)`}
        >
          <Paper>
            <span className="tabular-nums">{developments}</span>
            <span className="card-micro">{isZh ? "发" : "DEV"}</span>
          </Paper>
        </div>
      )}
      {resources === 0 && developments === 0 && (
        <span className="empty-hand-label">{isZh ? "0 张" : "0 cards"}</span>
      )}
    </div>
  );
}
