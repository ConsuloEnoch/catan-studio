import { useState } from "react";
import ExpandMoreRoundedIcon from "@mui/icons-material/ExpandMoreRounded";
import ExpandLessRoundedIcon from "@mui/icons-material/ExpandLessRounded";
import DeleteOutlineRoundedIcon from "@mui/icons-material/DeleteOutlineRounded";
import {
  Checkbox,
  Collapse,
  IconButton,
  MenuItem,
  Select,
  TextField,
} from "@mui/material";

import { botMeta, colorName, SEAT_COLORS, useLocale } from "../i18n";
import type { Color } from "../utils/api.types";
import type {
  PlayerEntry,
  PlayerKey,
  PlayerParam,
  PlayerSpec,
} from "../utils/apiClient";

interface PlayerSetupProps {
  color: Color;
  index: number;
  player: PlayerSpec;
  available: PlayerEntry[];
  humanKeys?: Set<PlayerKey>;
  humanCount?: number;
  canRemove?: boolean;
  gnnAvailable?: boolean;
  onPlayerChange: (key: PlayerKey) => void;
  onParamChange: (
    name: string,
    value: number | string | boolean | null,
  ) => void;
  onRemove?: () => void;
}

function parseValue(param: PlayerParam, value: string) {
  if (value === "") {
    return null;
  }
  if (param.type === "int") {
    return Number.parseInt(value, 10);
  }
  if (param.type === "float") {
    return Number.parseFloat(value);
  }
  return value;
}

export default function PlayerSetup({
  color,
  index,
  player,
  available,
  humanKeys,
  humanCount = 0,
  canRemove,
  gnnAvailable,
  onPlayerChange,
  onParamChange,
  onRemove,
}: PlayerSetupProps) {
  const { locale, isZh } = useLocale();
  const [paramsOpen, setParamsOpen] = useState(false);

  const selected = available.find((option) => option.key === player.key);
  const isHuman = (key: PlayerKey) => humanKeys?.has(key) ?? false;
  const paramValue = (param: PlayerParam) =>
    Object.prototype.hasOwnProperty.call(player.params, param.name)
      ? player.params[param.name]
      : param.default;
  const hasOption = available.some((option) => option.key === player.key);
  const meta = botMeta(player.key, selected?.name ?? player.key, locale);
  const paramLabel = (name: string) => {
    if (isZh && name === "simulations") return "模拟次数";
    if (isZh && name === "explore") return "探索近似等价走法";
    if (isZh && name === "num_simulations") return "模拟次数";
    if (isZh && name === "num_playouts") return "每步推演次数";
    if (isZh && name === "depth") return "搜索深度";
    if (isZh && name === "prunning") return "搜索剪枝";
    if (isZh && name === "epsilon") return "随机行动概率";
    if (isZh && name === "value_fn") return "价值函数";
    return name.replaceAll("_", " ");
  };
  const searchBot = player.key === "COACH_SEARCH";
  const knowsResources = selected?.params.find(
    (p) => p.name === "know_resources",
  );
  const advanced =
    selected?.params.filter(
      (param) =>
        param.name !== "know_resources" && (!searchBot || param.name !== "gnn"),
    ) ?? [];
  const gnnOption =
    searchBot && selected?.params.some((param) => param.name === "gnn");

  return (
    <div className="player-setup">
      <div className="player-row">
        <div className="player-meta">
          <span
            className="player-color-dot"
            style={{ background: SEAT_COLORS[color] }}
          />
          <div className="player-meta__text">
            <span className="player-label">
              {isZh ? `座位 ${index + 1}` : `Seat ${index + 1}`}
            </span>
            <span className="player-color-name">
              {colorName(color, locale)}
            </span>
          </div>
        </div>

        <Select
          size="small"
          fullWidth
          inputProps={{
            "aria-label": isZh
              ? `座位 ${index + 1} 难度和模型`
              : `Difficulty and model for seat ${index + 1}`,
          }}
          value={hasOption ? player.key : ""}
          displayEmpty
          onChange={(event) => onPlayerChange(event.target.value as PlayerKey)}
          renderValue={() => (
            <span className="player-select-value">
              <span className="tier-pill">{meta.tier}</span>
              <span>{meta.label}</span>
            </span>
          )}
        >
          {available.map((option) => {
            const optMeta = botMeta(option.key, option.name, locale);
            return (
              <MenuItem
                key={option.key}
                value={option.key}
                disabled={
                  isHuman(option.key) && humanCount >= 1 && !isHuman(player.key)
                }
              >
                <div className="bot-menu-option">
                  <div className="bot-menu-option__top">
                    <span className="tier-pill">{optMeta.tier}</span>
                    <strong>{optMeta.label}</strong>
                  </div>
                  {optMeta.hint && (
                    <span className="bot-menu-option__hint">
                      {optMeta.hint}
                    </span>
                  )}
                </div>
              </MenuItem>
            );
          })}
        </Select>

        <div className="player-row__actions">
          {selected?.is_bot && advanced.length > 0 && (
            <IconButton
              size="small"
              className="param-toggle-btn"
              aria-label={isZh ? "高级参数" : "Advanced params"}
              onClick={() => setParamsOpen((open) => !open)}
            >
              {paramsOpen ? (
                <ExpandLessRoundedIcon fontSize="small" />
              ) : (
                <ExpandMoreRoundedIcon fontSize="small" />
              )}
            </IconButton>
          )}
          {onRemove && (
            <IconButton
              size="small"
              className="remove-player-btn"
              aria-label={isZh ? "移除玩家" : "Remove player"}
              disabled={!canRemove}
              onClick={onRemove}
            >
              <DeleteOutlineRoundedIcon fontSize="small" />
            </IconButton>
          )}
        </div>
      </div>

      {knowsResources && (
        <div className="gnn-seat">
          <label
            title={
              isZh
                ? "这名 AI 知道各家资源牌的种类和数量。发展卡仍只按概率推测。"
                : "This bot knows the exact resource hands. Development cards remain estimates."
            }
          >
            <Checkbox
              size="small"
              checked={Boolean(paramValue(knowsResources))}
              inputProps={{
                "aria-label": isZh
                  ? `座位 ${index + 1} 知晓对手资源`
                  : `Known opponent resources for seat ${index + 1}`,
              }}
              onChange={(event) =>
                onParamChange("know_resources", event.target.checked)
              }
            />
            {isZh ? "AI 知晓对手资源" : "Bot knows resource hands"}
          </label>
        </div>
      )}
      {gnnOption && (
        <div className="gnn-seat">
          <label>
            <Checkbox
              size="small"
              checked={Boolean(player.params.gnn)}
              disabled={!gnnAvailable && !player.params.gnn}
              inputProps={{
                "aria-label": isZh
                  ? `座位 ${index + 1} 启用 GNN 宗师`
                  : `Use GNN for seat ${index + 1}`,
              }}
              onChange={(event) => onParamChange("gnn", event.target.checked)}
            />
            {isZh ? "GNN 宗师 · 试用" : "GNN Grandmaster · preview"}
          </label>
          {!gnnAvailable && (
            <small>
              {isZh
                ? "需安装 GNN，使用四人基础地图、10 分、弃牌上限 7，关闭友善强盗。"
                : "Needs GNN, 4-player base map, 10 VP, discard limit 7 and friendly robber off."}
            </small>
          )}
        </div>
      )}
      {selected?.is_bot && advanced.length > 0 && (
        <Collapse in={paramsOpen}>
          <div className="player-params">
            {advanced.map((param) =>
              param.type === "bool" ? (
                <label
                  className="player-param player-param-checkbox"
                  key={param.name}
                >
                  <Checkbox
                    size="small"
                    checked={Boolean(paramValue(param))}
                    onChange={(event) =>
                      onParamChange(param.name, event.target.checked)
                    }
                  />
                  {paramLabel(param.name)}
                </label>
              ) : param.choices ? (
                <Select
                  className="player-param"
                  key={param.name}
                  size="small"
                  aria-label={paramLabel(param.name)}
                  value={paramValue(param) ?? ""}
                  onChange={(event) =>
                    onParamChange(
                      param.name,
                      parseValue(param, String(event.target.value)),
                    )
                  }
                >
                  {param.choices.map((choice) => (
                    <MenuItem key={choice} value={choice}>
                      {String(choice)}
                    </MenuItem>
                  ))}
                </Select>
              ) : (
                <TextField
                  className="player-param"
                  key={param.name}
                  size="small"
                  label={paramLabel(param.name)}
                  type={param.type === "str" ? "text" : "number"}
                  inputProps={{
                    min: param.min,
                    max: param.max,
                    step: param.type === "float" ? "any" : 1,
                  }}
                  helperText={
                    param.min !== undefined
                      ? `${param.min} – ${param.max}`
                      : undefined
                  }
                  value={paramValue(param) ?? ""}
                  onChange={(event) =>
                    onParamChange(
                      param.name,
                      parseValue(param, event.target.value),
                    )
                  }
                />
              ),
            )}
          </div>
        </Collapse>
      )}
    </div>
  );
}
