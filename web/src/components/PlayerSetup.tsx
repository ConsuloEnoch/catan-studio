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
  humanKeys: Set<PlayerKey>;
  humanCount: number;
  canRemove: boolean;
  onPlayerChange: (key: PlayerKey) => void;
  onParamChange: (
    name: string,
    value: number | string | boolean | null,
  ) => void;
  onRemove: () => void;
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
  humanCount,
  canRemove,
  onPlayerChange,
  onParamChange,
  onRemove,
}: PlayerSetupProps) {
  const { locale, isZh } = useLocale();
  const [paramsOpen, setParamsOpen] = useState(false);

  const selected = available.find((option) => option.key === player.key);
  const isHuman = (key: PlayerKey) => humanKeys.has(key);
  const paramValue = (param: PlayerParam) =>
    Object.prototype.hasOwnProperty.call(player.params, param.name)
      ? player.params[param.name]
      : param.default;
  const hasOption = available.some((option) => option.key === player.key);
  const meta = botMeta(player.key, selected?.name ?? player.key, locale);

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
            <span className="player-color-name">{colorName(color, locale)}</span>
          </div>
        </div>

        <Select
          size="small"
          fullWidth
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
                  isHuman(option.key) &&
                  humanCount >= 1 &&
                  !isHuman(player.key)
                }
              >
                <div className="bot-menu-option">
                  <div className="bot-menu-option__top">
                    <span className="tier-pill">{optMeta.tier}</span>
                    <strong>{optMeta.label}</strong>
                  </div>
                  {optMeta.hint && (
                    <span className="bot-menu-option__hint">{optMeta.hint}</span>
                  )}
                </div>
              </MenuItem>
            );
          })}
        </Select>

        <div className="player-row__actions">
          {selected?.is_bot && selected.params.length > 0 && (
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
          <IconButton
            size="small"
            className="remove-player-btn"
            aria-label={isZh ? "移除玩家" : "Remove player"}
            disabled={!canRemove}
            onClick={onRemove}
          >
            <DeleteOutlineRoundedIcon fontSize="small" />
          </IconButton>
        </div>
      </div>

      {selected?.is_bot && selected.params.length > 0 && (
        <Collapse in={paramsOpen}>
          <div className="player-params">
            {selected.params.map((param) =>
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
                  {param.name.replaceAll("_", " ")}
                </label>
              ) : param.choices ? (
                <Select
                  className="player-param"
                  key={param.name}
                  size="small"
                  aria-label={param.name.replaceAll("_", " ")}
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
                  label={param.name.replaceAll("_", " ")}
                  type={param.type === "str" ? "text" : "number"}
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
