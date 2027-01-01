import { createElement } from "react";
import HomeRoundedIcon from "@mui/icons-material/HomeRounded";
import TranslateRoundedIcon from "@mui/icons-material/TranslateRounded";
import { IconButton, Tooltip } from "@mui/material";
import { useNavigate } from "react-router-dom";

import { useLocale } from "../i18n";
import BoardTheme from "./BoardTheme";

import "./StudioHeader.scss";

export function LanguageSwitchButton() {
  const { locale, toggleLocale, isZh } = useLocale();
  return (
    <Tooltip title={isZh ? "Switch to English" : "切换为中文"}>
      <button
        type="button"
        className="studio-lang-btn"
        onClick={toggleLocale}
        aria-label={isZh ? "切换语言" : "Switch language"}
      >
        <TranslateRoundedIcon fontSize="small" />
        <span>{locale === "zh" ? "中文 / EN" : "EN / 中文"}</span>
      </button>
    </Tooltip>
  );
}

export default function StudioHeader({
  badge,
  center,
  actions,
  showBackHome = true,
  homePath = "/",
}: {
  badge?: string;
  center?: React.ReactNode;
  actions?: React.ReactNode;
  showBackHome?: boolean;
  homePath?: string;
}) {
  const navigate = useNavigate();
  const { isZh } = useLocale();

  return (
    <header className="studio-header">
      <div className="studio-header__left">
        {showBackHome && (
          <Tooltip title={isZh ? "返回大厅" : "Back to Lobby"}>
            <IconButton
              size="small"
              className="studio-home-btn"
              onClick={() => navigate(homePath)}
              aria-label={isZh ? "返回大厅" : "Back to Lobby"}
            >
              <HomeRoundedIcon fontSize="small" />
            </IconButton>
          </Tooltip>
        )}
        <div className="studio-brand" onClick={() => navigate(homePath)}>
          <span className="studio-brand__mark" aria-hidden="true">
            <img src="/studio/mark.svg" width="30" height="30" alt="" />
          </span>
          <span className="studio-brand__title logo">{isZh ? "卡坦岛工作台" : "Catan Studio"}</span>
        </div>
        {badge && <span className="studio-badge">{badge}</span>}
      </div>

      <div className="studio-header__center">
        {center ??
          (["/", "/rooms"].includes(window.location.pathname)
            ? createElement("studio-nav", { lang: isZh ? "zh" : "en" })
            : null)}
      </div>

      <div className="studio-header__right">
        {actions}
        <BoardTheme />
        <LanguageSwitchButton />
      </div>
    </header>
  );
}
