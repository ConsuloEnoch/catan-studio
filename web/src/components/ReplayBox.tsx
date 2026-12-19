import { useEffect, useState } from "react";
import {
  ChevronLeftRounded,
  ChevronRightRounded,
  PauseRounded,
  PlayArrowRounded,
} from "@mui/icons-material";
import { IconButton, Slider, Tooltip } from "@mui/material";

import { useLocale } from "../i18n";

import "./ReplayBox.scss";

type ReplayBoxProps = {
  stateIndex: number;
  latestStateIndex: number;
  isPlaying?: boolean;
  onTogglePlay?: () => void;
  onPrevMove: () => void;
  onNextMove: () => void;
  onSeekMove: (value: number) => void;
};

export default function ReplayBox({
  stateIndex,
  latestStateIndex,
  isPlaying = false,
  onTogglePlay,
  onPrevMove,
  onNextMove,
  onSeekMove,
}: ReplayBoxProps) {
  const { isZh } = useLocale();
  const [inputValue, setInputValue] = useState<string>(String(stateIndex));

  useEffect(() => {
    setInputValue(String(stateIndex));
  }, [stateIndex]);

  const commitInput = () => {
    const parsed = Number(inputValue);
    if (!Number.isFinite(parsed)) {
      setInputValue(String(stateIndex));
      return;
    }
    const next = Math.max(0, Math.min(latestStateIndex, Math.trunc(parsed)));
    setInputValue(String(next));
    if (next !== stateIndex) onSeekMove(next);
  };

  return (
    <div className="replay-box">
      <div className="replay-controls">
        <Tooltip title={isZh ? "上一步 (←)" : "Prev (←)"}>
          <span>
            <IconButton
              size="small"
              className="replay-icon-btn"
              onClick={onPrevMove}
              disabled={stateIndex === 0}
              aria-label={isZh ? "上一步" : "Prev Move"}
            >
              <ChevronLeftRounded />
            </IconButton>
          </span>
        </Tooltip>

        {onTogglePlay && (
          <Tooltip title={isZh ? "自动播放 / 暂停 (空格)" : "Play / Pause (Space)"}>
            <IconButton
              size="small"
              className="replay-icon-btn is-play"
              onClick={onTogglePlay}
              aria-label={isPlaying ? (isZh ? "暂停" : "Pause") : isZh ? "播放" : "Play"}
            >
              {isPlaying ? <PauseRounded /> : <PlayArrowRounded />}
            </IconButton>
          </Tooltip>
        )}

        <Tooltip title={isZh ? "下一步 (→)" : "Next (→)"}>
          <span>
            <IconButton
              size="small"
              className="replay-icon-btn"
              onClick={onNextMove}
              disabled={stateIndex === latestStateIndex}
              aria-label={isZh ? "下一步" : "Next Move"}
            >
              <ChevronRightRounded />
            </IconButton>
          </span>
        </Tooltip>

        <Slider
          className="move-slider"
          size="small"
          min={0}
          max={Math.max(1, latestStateIndex)}
          step={1}
          value={stateIndex}
          onChange={(_, value) => onSeekMove(value as number)}
        />

        <div className="replay-jump tabular-nums">
          <input
            type="text"
            value={inputValue}
            aria-label={isZh ? "跳转步数" : "Go to move"}
            onChange={(e) => setInputValue(e.target.value)}
            onBlur={commitInput}
            onKeyDown={(e) => {
              if (e.key === "Enter") commitInput();
            }}
          />
          <span>/ {latestStateIndex}</span>
        </div>
      </div>
    </div>
  );
}
