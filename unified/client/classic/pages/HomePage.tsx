import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Alert,
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  Slider,
  Tooltip,
} from "@mui/material";
import AutoGraphRoundedIcon from "@mui/icons-material/AutoGraphRounded";
import DeleteOutlineRoundedIcon from "@mui/icons-material/DeleteOutlineRounded";
import HelpOutlineRoundedIcon from "@mui/icons-material/HelpOutlineRounded";
import PlayArrowRoundedIcon from "@mui/icons-material/PlayArrowRounded";
import GroupsRoundedIcon from "@mui/icons-material/GroupsRounded";
import AddRoundedIcon from "@mui/icons-material/AddRounded";
import { GridLoader } from "react-spinners";

import PlayerSetup from "../components/PlayerSetup";
import StudioHeader from "../components/StudioHeader";
import { versionLabel } from "../components/CoachStrategy";
import { useCoachInfo } from "../hooks/useCoachStrategy";
import { botMeta, colorName, SEAT_COLORS, useLocale } from "../i18n";
import type { Color } from "../utils/api.types";
import {
  createGame,
  deleteGame,
  getGames,
  getPlayers,
  type MapTemplate,
  type PlayerEntry,
  type PlayerKey,
  type PlayerSpec,
  type SavedGame,
} from "../utils/apiClient";

import "./HomePage.scss";

const MAP_TEMPLATES: MapTemplate[] = ["BASE", "MINI", "TOURNAMENT"];
const PLAYER_COLORS: Color[] = ["RED", "BLUE", "ORANGE", "WHITE"];

interface PresetConfig {
  id: string;
  zhTitle: string;
  enTitle: string;
  zhDesc: string;
  enDesc: string;
  zhBadge: string;
  enBadge: string;
  keys: PlayerKey[];
}

const PRESETS: PresetConfig[] = [
  {
    id: "casual",
    zhTitle: "新手熟悉局",
    enTitle: "Casual Match",
    zhDesc: "1 名人类 + 3 位进阶启发式 AI，节奏轻快",
    enDesc: "1 Human + 3 Value Function bots",
    zhBadge: "推荐入门",
    enBadge: "Beginner",
    keys: ["HUMAN", "F", "F", "W"],
  },
  {
    id: "standard",
    zhTitle: "标准竞技局",
    enTitle: "Standard Arena",
    zhDesc: "1 名人类 + 1 位高手 + 1 位进阶 + 1 位大师 AI",
    enDesc: "1 Human + 1 Catanatron + 1 Value Fn + 1 Master",
    zhBadge: "平衡对抗",
    enBadge: "Balanced",
    keys: ["HUMAN", "CATANATRON", "F", "COACH_MODEL"],
  },
  {
    id: "grandmaster",
    zhTitle: "宗师挑战局",
    enTitle: "Grandmaster",
    zhDesc: "1 名人类 + 2 位大师模型 + 1 位前瞻宗师 AI",
    enDesc: "1 Human + 2 Master + 1 Search GM",
    zhBadge: "高难试炼",
    enBadge: "Hardest",
    keys: ["HUMAN", "COACH_MODEL", "COACH_MODEL", "COACH_SEARCH"],
  },
];

function preferredDefaultBot(entries: PlayerEntry[]): PlayerKey {
  if (entries.some((e) => e.key === "COACH_MODEL")) {
    return "COACH_MODEL";
  }
  if (entries.some((e) => e.key === "CATANATRON")) {
    return "CATANATRON";
  }
  return entries.find((e) => e.is_bot)?.key ?? "CATANATRON";
}

import { TableSettings, savedSeconds } from "@table/Clock";

export default function HomePage() {
  const [thinkSeconds, setSeconds] = useState(savedSeconds);
  const { locale, isZh } = useLocale();
  const [loading, setLoading] = useState(false);
  const [mapTemplate, setMapTemplate] = useState<MapTemplate>("BASE");
  const [vpsToWin, setVpsToWin] = useState(10);
  const [discardLimit, setDiscardLimit] = useState(7);
  const [friendlyRobber, setFriendlyRobber] = useState(false);
  const [players, setPlayers] = useState<PlayerSpec[]>([
    { key: "HUMAN", params: {} },
    { key: "CATANATRON", params: {} },
    { key: "F", params: {} },
    { key: "COACH_MODEL", params: {} },
  ]);
  const [activePreset, setActivePreset] = useState<string>("standard");
  const [available, setAvailable] = useState<PlayerEntry[]>([]);
  const [savedGames, setSavedGames] = useState<SavedGame[]>([]);
  const [startError, setStartError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<SavedGame | null>(null);
  const navigate = useNavigate();
  const coachInfo = useCoachInfo();
  const gnnAvailable = Boolean(
    coachInfo?.gnn_available &&
    players.length === 4 &&
    mapTemplate === "BASE" &&
    vpsToWin === 10 &&
    discardLimit === 7 &&
    !friendlyRobber,
  );
  const invalidGnn =
    !gnnAvailable && players.some((player) => player.key === "COACH_SEARCH" && player.params.gnn);

  const refreshGames = useCallback(() => {
    getGames(true)
      .then(setSavedGames)
      .catch(() => setSavedGames([]));
  }, []);

  useEffect(() => {
    getPlayers()
      .then((entries) => {
        const filtered = entries.filter((entry) => entry.key !== "H");
        setAvailable(filtered);
        const keys = new Set(filtered.map((e) => e.key));
        setPlayers((current) =>
          current.map((spec) =>
            keys.has(spec.key)
              ? spec
              : {
                  key: spec.key === "HUMAN" ? "HUMAN" : preferredDefaultBot(filtered),
                  params: {},
                },
          ),
        );
      })
      .catch(() => setAvailable([]));
    refreshGames();
  }, [refreshGames]);

  const humanKeys = useMemo(
    () => new Set(available.filter((entry) => !entry.is_bot).map((e) => e.key)),
    [available],
  );
  const isHuman = (key: PlayerKey) => humanKeys.has(key);
  const humanCount = players.filter((player) => isHuman(player.key)).length;
  const hasInvalidHumanCount = available.length > 0 && humanCount !== 1;
  const hasInvalidBotParams = players.some((player) => {
    const entry = available.find((option) => option.key === player.key);
    return entry?.params.some((param) => {
      const value = Object.prototype.hasOwnProperty.call(player.params, param.name)
        ? player.params[param.name]
        : param.default;
      if (value === null) {
        return param.default !== null;
      }
      return (
        (param.type === "int" || param.type === "float") &&
        (typeof value !== "number" || !Number.isFinite(value))
      );
    });
  });

  const playerSpec = (key: PlayerKey): PlayerSpec => {
    const entry = available.find((option) => option.key === key);
    return {
      key,
      params: Object.fromEntries((entry?.params ?? []).map((param) => [param.name, param.default])),
    };
  };

  const applyPreset = (preset: PresetConfig) => {
    const keys = new Set(available.map((e) => e.key));
    const fallbackBot = preferredDefaultBot(available);
    setActivePreset(preset.id);
    setPlayers(
      (players.length === 3 && preset.id === "grandmaster"
        ? preset.keys.filter((_, index) => index !== 2)
        : preset.keys.slice(0, players.length)
      ).map((key) =>
        playerSpec(key === "HUMAN" || keys.size === 0 || keys.has(key) ? key : fallbackBot),
      ),
    );
  };

  const handlePlayerChange = (index: number, value: PlayerKey) => {
    if (isHuman(value) && !isHuman(players[index].key) && humanCount >= 1) {
      return;
    }
    setActivePreset("custom");
    setPlayers((current) =>
      current.map((player, playerIndex) => (playerIndex === index ? playerSpec(value) : player)),
    );
  };

  const handlePlayerParamChange = (
    index: number,
    name: string,
    value: number | string | boolean | null,
  ) => {
    setActivePreset("custom");
    setPlayers((current) =>
      current.map((player, playerIndex) =>
        playerIndex === index ? { ...player, params: { ...player.params, [name]: value } } : player,
      ),
    );
  };

  const handleAddPlayer = () => {
    setActivePreset("custom");
    const defaultBot = preferredDefaultBot(available);
    setPlayers((current) => (current.length >= 4 ? current : [...current, playerSpec(defaultBot)]));
  };

  const handleRemovePlayer = (index: number) => {
    setActivePreset("custom");
    setPlayers((current) =>
      current.length <= 3 ? current : current.filter((_, playerIndex) => playerIndex !== index),
    );
  };

  const handleCreateGame = async () => {
    if (hasInvalidHumanCount || hasInvalidBotParams || invalidGnn || players.length < 3) {
      return;
    }
    setLoading(true);
    setStartError(null);
    try {
      const gameId = await createGame({
        players,
        mapTemplate,
        thinkSeconds,
        vpsToWin,
        discardLimit,
        friendlyRobber,
      });
      navigate("/games/" + gameId);
    } catch {
      setStartError(
        isZh
          ? "无法创建对局，请检查玩家与参数配置。"
          : "Could not start the game. Check the player settings.",
      );
    } finally {
      setLoading(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    try {
      await deleteGame(deleteTarget.game_id);
      setDeleteTarget(null);
      refreshGames();
    } catch {
      setDeleteTarget(null);
    }
  };

  const mapLabels: Record<MapTemplate, string> = isZh
    ? { BASE: "标准地图", MINI: "迷你地图", TOURNAMENT: "锦标赛" }
    : { BASE: "Base", MINI: "Mini", TOURNAMENT: "Tournament" };

  return (
    <div className="home-page">
      <StudioHeader
        showBackHome={false}
        actions={
          <button
            type="button"
            className="studio-action-btn is-primary"
            onClick={() =>
              window.dispatchEvent(new CustomEvent("studio-multiplayer", { detail: "/rooms" }))
            }
          >
            <GroupsRoundedIcon fontSize="small" />
            {isZh ? "多人联机" : "Multiplayer"}
          </button>
        }
      />

      <div className="home-page__inner">
        <section className="hero-banner">
          <h1 className="logo hero-banner__title">{isZh ? "经典对局" : "Classic game"}</h1>
          <p className="hero-banner__sub">
            {isZh
              ? "选择地图和对手，开始一局经典对战。你可以在对局中开启教练提示，赛后逐步复盘。"
              : "Opening heatmap, live 4-seat win bar, bounded domestic trades, trained LightGBM bots, and luck-vs-skill review."}
          </p>
        </section>

        {loading ? (
          <div className="home-loader">
            <GridLoader color="#e0b354" size={22} />
            <span>{isZh ? "正在生成棋盘与初始化 AI…" : "Preparing board and AI seats…"}</span>
          </div>
        ) : (
          <div className="home-grid">
            {/* Left: New Game Setup */}
            <section className="studio-card setup-card">
              <div className="card-heading">
                <h2>{isZh ? "创建新对局" : "New Match"}</h2>
                <span className="pill-meta">
                  {isZh ? players.length + " 人局" : players.length + " players"}
                </span>
              </div>

              <div className="preset-grid">
                {PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    className={`preset-card ${activePreset === preset.id ? "is-selected" : ""}`}
                    onClick={() => applyPreset(preset)}
                  >
                    <span className="preset-card__badge">
                      {isZh ? preset.zhBadge : preset.enBadge}
                    </span>
                    <strong>{isZh ? preset.zhTitle : preset.enTitle}</strong>
                    <span className="preset-card__desc">
                      {players.length === 3
                        ? {
                            casual: isZh
                              ? "1 名人类 + 2 位进阶 AI"
                              : "1 Human + 2 Value Function bots",
                            standard: isZh
                              ? "1 名人类 + 1 位高手 + 1 位进阶 AI"
                              : "1 Human + 1 Catanatron + 1 Value Fn",
                            grandmaster: isZh
                              ? "1 名人类 + 1 位大师 + 1 位宗师 AI"
                              : "1 Human + 1 Master + 1 Search GM",
                          }[preset.id]
                        : isZh
                          ? preset.zhDesc
                          : preset.enDesc}
                    </span>
                  </button>
                ))}
              </div>

              <div className="control-group">
                <div className="control-header">
                  <span>{isZh ? "地图模板" : "Map Template"}</span>
                  <strong>{mapLabels[mapTemplate]}</strong>
                </div>
                <div className="map-template-buttons">
                  {MAP_TEMPLATES.map((value) => (
                    <button
                      type="button"
                      key={value}
                      onClick={() => setMapTemplate(value)}
                      className={`segment-btn ${mapTemplate === value ? "is-selected" : ""}`}
                    >
                      {mapLabels[value]}
                    </button>
                  ))}
                </div>
              </div>

              <div className="control-row">
                <div className="control-group compact-control">
                  <div className="control-header">
                    <span>{isZh ? "获胜点数" : "Points to Win"}</span>
                    <strong className="tabular-nums">{vpsToWin}</strong>
                  </div>
                  <Slider
                    value={vpsToWin}
                    min={3}
                    max={20}
                    step={1}
                    marks
                    valueLabelDisplay="auto"
                    onChange={(_, value) => setVpsToWin(value as number)}
                  />
                </div>

                <div className="control-group compact-control">
                  <div className="control-header">
                    <span>{isZh ? "爆牌上限" : "Discard Limit"}</span>
                    <strong className="tabular-nums">{discardLimit}</strong>
                  </div>
                  <Slider
                    value={discardLimit}
                    min={5}
                    max={20}
                    step={1}
                    marks
                    valueLabelDisplay="auto"
                    onChange={(_, value) => setDiscardLimit(value as number)}
                  />
                </div>

                <div className="control-group compact-control switch-control">
                  <div className="control-header">
                    <span className="inline-title">
                      {isZh ? "友好强盗" : "Friendly Robber"}
                      <Tooltip
                        title={
                          isZh
                            ? "禁止将强盗放到仅 2 胜利点对手所在的地块"
                            : "Prevent robber placement on tiles touching opponents with 2 VPs."
                        }
                        arrow
                      >
                        <IconButton size="small" className="help-button">
                          <HelpOutlineRoundedIcon fontSize="inherit" />
                        </IconButton>
                      </Tooltip>
                    </span>
                    <strong>{friendlyRobber ? (isZh ? "开" : "On") : isZh ? "关" : "Off"}</strong>
                  </div>
                  <Checkbox
                    className="inline-switch"
                    checked={friendlyRobber}
                    onChange={(event) => setFriendlyRobber(event.target.checked)}
                  />
                </div>
              </div>

              <div className="control-group">
                <div className="control-header">
                  <span>{isZh ? "席位与 AI 难度" : "Seats & AI Difficulty"}</span>
                  <strong className="tabular-nums">{players.length}/4</strong>
                </div>

                <TableSettings
                  seconds={thinkSeconds}
                  setSeconds={setSeconds}
                  seats={players.length}
                  setSeats={(n) => {
                    if (n === 4) handleAddPlayer();
                    else handleRemovePlayer(players[3] && isHuman(players[3].key) ? 2 : 3);
                  }}
                />
                {mapTemplate === "MINI" ? (
                  <Alert severity="info" className="players-alert">
                    {isZh
                      ? "迷你地图按公开胜利点估算胜率，大师和宗师使用启发式策略。"
                      : "Mini uses public victory points for estimates and heuristic play for Coach bots."}
                  </Alert>
                ) : (
                  players.length === 3 && (
                    <Alert severity="info" className="players-alert">
                      {isZh
                        ? "提示：内置 LightGBM 胜率模型针对 4 人局训练，3 人局将自动使用胜利点基线估算胜率。"
                        : "Note: The bundled LightGBM model is trained for 4 players; 3P uses the vp-share baseline."}
                    </Alert>
                  )
                )}
                {hasInvalidHumanCount && (
                  <Alert severity="error" className="players-alert">
                    {isZh
                      ? "单机模式需要且仅允许 1 位人类玩家。"
                      : "Exactly one Human player is required."}
                  </Alert>
                )}
                {invalidGnn && (
                  <Alert severity="warning" className="players-alert">
                    {isZh
                      ? "请取消 GNN，或恢复标准规则。需要四人基础地图、10 分获胜、弃牌上限 7、关闭友善强盗，并安装 GNN。"
                      : "Turn off GNN or restore standard play. GNN requires the installed model, a four-player base map, 10 VP, discard limit 7 and friendly robber off."}
                  </Alert>
                )}
                {hasInvalidBotParams && (
                  <Alert severity="error" className="players-alert">
                    {isZh ? "AI 高级参数必须是有效数字。" : "Bot parameters must be valid numbers."}
                  </Alert>
                )}
                {startError && (
                  <Alert severity="error" className="players-alert">
                    {startError}
                  </Alert>
                )}

                <div className="players-list">
                  {players.map((player, index) => (
                    <PlayerSetup
                      key={`${player.key}-${index}`}
                      color={PLAYER_COLORS[index]}
                      index={index}
                      player={player}
                      available={available}
                      gnnAvailable={gnnAvailable}
                      humanKeys={humanKeys}
                      humanCount={humanCount}
                      canRemove={players.length > 3}
                      onPlayerChange={(key) => handlePlayerChange(index, key)}
                      onParamChange={(name, value) => handlePlayerParamChange(index, name, value)}
                      onRemove={() => handleRemovePlayer(index)}
                    />
                  ))}
                </div>

                {players.length < 4 && (
                  <Button
                    variant="outlined"
                    className="add-player-btn"
                    startIcon={<AddRoundedIcon />}
                    onClick={handleAddPlayer}
                  >
                    {isZh ? "添加玩家（升级为 4 人局）" : "Add Player (4P)"}
                  </Button>
                )}
              </div>

              <Button
                variant="contained"
                color="primary"
                className="start-btn"
                startIcon={<PlayArrowRoundedIcon />}
                disabled={
                  hasInvalidHumanCount || hasInvalidBotParams || invalidGnn || players.length < 3
                }
                onClick={handleCreateGame}
              >
                {isZh ? "开始对局" : "Start Match"}
              </Button>
            </section>

            {/* Right: Saved Games & Replays */}
            <section className="studio-card library-card">
              <div className="card-heading">
                <h2>{isZh ? "历史对局与复盘库" : "Match Archive"}</h2>
                <span className="pill-meta tabular-nums">{savedGames.length}</span>
              </div>

              {savedGames.length === 0 ? (
                <div className="empty-library">
                  <AutoGraphRoundedIcon className="empty-library__icon" />
                  <p>
                    {isZh
                      ? "暂无本地存档。开始第一局后，进度与复盘将自动保存在本地 SQLite 中。"
                      : "No local games yet. Matches autosave locally for resume and post-game review."}
                  </p>
                </div>
              ) : (
                <div className="saved-games-list">
                  {savedGames.map((game) => {
                    const isFinished = game.status === "finished";
                    return (
                      <div key={game.game_id} className="saved-game-card">
                        <div className="saved-game-card__top">
                          <span className={`status-pill ${isFinished ? "is-finished" : "is-live"}`}>
                            {isFinished
                              ? isZh
                                ? `${colorName(game.winning_color ?? "", "zh")} 获胜`
                                : `${colorName(game.winning_color ?? "", "en")} won`
                              : isZh
                                ? "进行中"
                                : "In progress"}
                          </span>
                          <span className="saved-game-card__meta tabular-nums">
                            {isZh
                              ? `${game.turn_count !== undefined ? `第 ${game.turn_count} 回合 · ` : ""}${game.state_index} 步`
                              : `${game.turn_count !== undefined ? `Turn ${game.turn_count} · ` : ""}${game.state_index} plies`}
                          </span>
                        </div>

                        <div className="saved-game-card__lineup">
                          {game.players.map((key, idx) => {
                            const seatColor = game.colors?.[idx] ?? PLAYER_COLORS[idx];
                            const meta = botMeta(key, key, locale);
                            const vp = game.vps?.[seatColor];
                            return (
                              <span key={`${key}-${idx}`} className="seat-chip">
                                <span
                                  className="seat-chip__dot"
                                  style={{ background: SEAT_COLORS[seatColor] }}
                                />
                                <span>
                                  {game.gnn_seats?.[idx]
                                    ? isZh
                                      ? "GNN 宗师"
                                      : "GNN Grandmaster"
                                    : meta.label}
                                </span>
                                {vp !== undefined && <strong className="tabular-nums">{vp}VP</strong>}
                              </span>
                            );
                          })}
                        </div>

                        <div className="saved-game-card__actions">
                          {!isFinished && game.version_available !== false && (
                            <Button
                              size="small"
                              variant="contained"
                              color="primary"
                              onClick={() => navigate(`/games/${game.game_id}`)}
                            >
                              {isZh ? "继续对局" : "Continue"}
                            </Button>
                          )}
                          <Button
                            size="small"
                            variant={isFinished ? "contained" : "outlined"}
                            color={isFinished ? "primary" : "inherit"}
                            onClick={() => navigate(`/replays/${game.game_id}`)}
                          >
                            {isZh ? "复盘" : "Review"}
                          </Button>
                          <Tooltip title={isZh ? "删除存档" : "Delete match"}>
                            <IconButton
                              size="small"
                              className="delete-game-btn"
                              onClick={() => setDeleteTarget(game)}
                            >
                              <DeleteOutlineRoundedIcon fontSize="small" />
                            </IconButton>
                          </Tooltip>
                        </div>
                        {game.version_available === false ? (
                          <small className="version-warning">
                            {isZh
                              ? "原模型缺失。可查看历史报告，或在复盘中分叉到稳定版。"
                              : "Original model unavailable. Open Review to read saved reports or branch with the stable model."}
                          </small>
                        ) : game.version === null ? (
                          <small className="version-warning">
                            {isZh
                              ? "旧存档未记录版本，续局使用当前稳定版。"
                              : "Legacy save without a model version. Play continues with the stable model."}
                          </small>
                        ) : game.version ? (
                          <small className="saved-game-card__meta" title={game.version}>
                            {isZh ? "对局版本" : "Game version"} · {versionLabel(game.version)}
                          </small>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        )}
      </div>

      <Dialog
        open={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        maxWidth="xs"
        fullWidth
      >
        <DialogTitle>{isZh ? "确认删除该对局存档？" : "Delete saved match?"}</DialogTitle>
        <DialogContent>
          {isZh
            ? "删除将停止本局后台重评，并永久移除存档、所有版本的复盘报告和时间轴。"
            : "Deleting stops this game’s background review and permanently removes the save, all review versions and its timeline."}
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setDeleteTarget(null)}>{isZh ? "取消" : "Cancel"}</Button>
          <Button color="error" variant="contained" onClick={handleConfirmDelete}>
            {isZh ? "确认删除" : "Delete"}
          </Button>
        </DialogActions>
      </Dialog>
    </div>
  );
}
