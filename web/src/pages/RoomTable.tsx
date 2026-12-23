import { lazy, Suspense, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
} from "@mui/material";
import ContentCopyRoundedIcon from "@mui/icons-material/ContentCopyRounded";
import GroupsRoundedIcon from "@mui/icons-material/GroupsRounded";
import PlayArrowRoundedIcon from "@mui/icons-material/PlayArrowRounded";

import StudioHeader from "../components/StudioHeader";
import LeftDrawer from "../components/LeftDrawer";
import RoomBotSeat, { type ConfigureSeat } from "../components/RoomBotSeat";
import { ActionFeedback } from "../components/ActionFeedback";
import ActionStrip from "../components/ActionStrip";
import RoomChat, { ChatButton } from "../components/RoomChat";
import { ReactionButton, ReactionBubbles } from "../components/RoomReactions";
import { RoomActions } from "../hooks/usePlayAction";
import { useRoom } from "../hooks/useRoom";
import { useRoomOdds } from "../hooks/useRoomOdds";
import { RoomWinRates, WinRateSetting } from "../components/RoomWinRates";
import { SEAT_COLORS, colorName, useLocale } from "../i18n";
import type { Color, GameState } from "../utils/api.types";
import { isPlayersTurn } from "../utils/stateUtils";
import { roomMessage, type Room, type RoomInfo } from "../utils/rooms";
import ActionsToolbar from "./ActionsToolbar";
import ZoomableBoard from "./ZoomableBoard";
import "./GameScreen.scss";

const seats: Color[] = ["RED", "BLUE", "ORANGE", "WHITE"];
const RoomReplay = lazy(() => import("./RoomReplay"));

function Invitation({ code, info }: { code: string; info: RoomInfo | null }) {
  const { isZh } = useLocale();
  const [address, select] = useState("");
  const [copied, setCopied] = useState("");
  const field = useRef<HTMLInputElement>(null);
  const url = new URL(
    "/rooms/" + code,
    info?.public_url ?? window.location.origin,
  );
  if (info?.addresses.length) url.hostname = address || info.addresses[0];
  const link = url.toString();

  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(link);
    } catch {
      // Plain HTTP on a LAN often lacks the Clipboard API.
      field.current?.select();
      try {
        if (document.execCommand("copy")) {
          setCopied(link);
          return;
        }
      } catch {
        /* Keep the URL selected for manual copying. */
      }
      setCopied("manual");
    }
  }

  return (
    <div className="room-invite">
      <span>{isZh ? "房间码" : "Room code"}</span>
      <strong className="room-code">{code}</strong>
      {info?.local && !info.shared ? (
        <p>
          {isZh
            ? "仅本机可用。请用 -Lan 重新启动服务，再打开本房间邀请好友。"
            : "Local only. Restart with -Lan and reopen this room to invite friends."}
        </p>
      ) : info?.local && !info.addresses.length ? (
        <p>
          {isZh
            ? "未自动识别网卡。请让好友打开 http://房主局域网IP:端口/rooms 并输入房间码。"
            : "Open http://host-ip:port/rooms on the other PC and enter the code."}
        </p>
      ) : (
        info && (
          <>
            <p>
              {info.public_url
                ? isZh
                  ? "可跨网络邀请好友。请保留启动窗口，临时地址首次连接可能需要等待十几秒。"
                  : "This invitation works over the internet. Share with friends and keep the host running."
                : isZh
                  ? "将链接发给同一网络的好友。请保持房主电脑上的服务运行。"
                  : "Send the link to friends on your network. Keep the host running."}
            </p>
            {info.addresses.length > 1 && (
              <label className="room-field">
                {isZh
                  ? "选择好友能访问的网卡地址"
                  : "Select an address your friends can reach"}
                <select
                  value={address || info.addresses[0]}
                  onChange={(e) => {
                    select(e.target.value);
                    setCopied("");
                  }}
                >
                  {info.addresses.map((ip) => (
                    <option key={ip}>{ip}</option>
                  ))}
                </select>
              </label>
            )}
            <input
              ref={field}
              aria-label={isZh ? "邀请链接" : "Invite link"}
              readOnly
              value={link}
              onClick={(e) => e.currentTarget.select()}
            />
            <Button
              variant="outlined"
              onClick={copy}
              startIcon={<ContentCopyRoundedIcon />}
            >
              {copied === link
                ? isZh
                  ? "已复制"
                  : "Copied"
                : isZh
                  ? "复制邀请链接"
                  : "Copy invite link"}
            </Button>
            {copied === "manual" && (
              <small>
                {isZh
                  ? "链接已选中，按 Ctrl+C 复制。"
                  : "Press Ctrl+C to copy the selected link."}
              </small>
            )}
          </>
        )
      )}
    </div>
  );
}

function Roster({
  room,
  remove,
  configure,
  disabled,
}: {
  room: Room;
  remove?: (color: Color) => void;
  configure?: ConfigureSeat;
  disabled?: boolean;
}) {
  const { isZh, locale } = useLocale();
  return (
    <ul className="room-roster">
      {seats.slice(0, room.capacity).map((color, index) => {
        const name = room.players[color];
        if (!name)
          return (
            <RoomBotSeat
              key={color}
              room={room}
              color={color}
              index={index}
              configure={configure}
              disabled={disabled}
            />
          );
        const online = room.online.includes(color);
        return (
          <li key={color}>
            <span
              className="room-marker"
              style={{ background: SEAT_COLORS[color] }}
            />
            <div className="room-player">
              <strong>{name}</strong>
              <small>
                {colorName(color, locale)}
                {color === "RED" && (isZh ? " · 房主" : " · Host")}
                {color === room.viewer && (isZh ? " · 你" : " · You")}
              </small>
            </div>
            {name && (
              <span className={online ? "room-online" : ""}>
                {online
                  ? isZh
                    ? "在线"
                    : "Online"
                  : isZh
                    ? "离线"
                    : "Offline"}
              </span>
            )}
            {remove && name && color !== room.viewer && (
              <button
                type="button"
                className="studio-action-btn"
                onClick={() => remove(color)}
              >
                {isZh ? "移出" : "Remove"}
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function TurnLabel({ game }: { game: GameState }) {
  const { isZh, locale } = useLocale();
  const color = game.winning_color ?? game.current_color;
  const name = game.player_names?.[color] ?? colorName(color, locale);
  if (game.winning_color)
    return (
      <strong>
        {name}
        {isZh ? " 获胜" : " wins"}
      </strong>
    );
  const tasks: Record<string, [string, string]> = {
    BUILD_INITIAL_SETTLEMENT: ["放置村庄", "Place a settlement"],
    BUILD_INITIAL_ROAD: ["修建道路", "Place a road"],
    DECIDE_TRADE: ["回应交易", "Respond to trade"],
    DECIDE_ACCEPTEES: ["确认交易", "Confirm trade"],
    MOVE_ROBBER: ["移动强盗", "Move the robber"],
    DISCARD: ["选择弃牌", "Choose discards"],
  };
  const task = tasks[game.current_prompt]?.[isZh ? 0 : 1];
  // num_turns also counts seating changes in the initial snake draft.
  let number = 1;
  let dice: [number, number] | null = null;
  for (const [action, result] of game.action_records) {
    if (action[1] === "END_TURN") {
      number++;
      dice = null;
    } else if (action[1] === "ROLL" && Array.isArray(result)) {
      dice = result;
    }
  }
  const turn = isZh ? `第 ${number} 回合` : `Turn ${number}`;
  return (
    <span className="room-turn">
      <strong style={{ color: SEAT_COLORS[color] }}>
        {isPlayersTurn(game) ? (isZh ? "轮到你" : "Your move") : name}
      </strong>
      {game.is_road_building
        ? isZh
          ? "修建免费道路"
          : "Place a free road"
        : (task ?? turn)}
      {dice && (
        <span className="pill-meta tabular-nums">
          {isZh ? "骰点" : "Roll"} {dice[0]} + {dice[1]} = {dice[0] + dice[1]}
        </span>
      )}
    </span>
  );
}

export default function RoomTable({
  code,
  info,
}: {
  code: string;
  info: RoomInfo | null;
}) {
  const { isZh } = useLocale();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const {
    room,
    offline,
    busy,
    expired,
    start,
    showWinRates,
    toggleWinRates,
    leave,
    send,
    setBot,
    retry,
    game,
    pace,
    changePace,
    skip,
    reactions,
    react,
    messages,
    chat,
  } = useRoom(code);
  const { data: latestOdds, failed: oddsFailed } = useRoomOdds(
    code,
    showWinRates && !room?.state?.winning_color
      ? room?.state?.state_index
      : undefined,
  );
  const [confirm, setConfirm] = useState<{
    color: Color;
    revision: number;
  } | null>(null);
  const [details, setDetails] = useState(false);
  const reconnecting = isZh
    ? "连接中断，正在重连…"
    : "Disconnected. Reconnecting…";
  if (!room || expired)
    return (
      <main className="studio-loading version-blocked">
        <p role="status">
          {expired
            ? roomMessage(expired, isZh)
            : offline
              ? reconnecting
              : isZh
                ? "正在连接房间…"
                : "Connecting…"}
        </p>
        <Button onClick={() => navigate("/rooms")}>
          {isZh ? "返回联机大厅" : "Back to multiplayer"}
        </Button>
      </main>
    );
  const count = Object.keys(room.players).length;
  const free = room.capacity - count;
  const reserved = Object.keys(room.bots ?? {}).length;
  const host = room.viewer === "RED";
  const setting = (
    <WinRateSetting
      enabled={showWinRates}
      host={host}
      disabled={busy || offline}
      toggle={toggleWinRates}
    />
  );
  // Intermediate bot frames must never display a future position's estimate.
  const odds =
    showWinRates && game && latestOdds?.state_index === game.state_index
      ? latestOdds
      : null;
  const askLeave = (color: Color) =>
    setConfirm({ color, revision: room.revision });
  const target = confirm?.revision === room.revision ? confirm.color : null;
  const playing = game !== room.state;
  const withChat = (children: React.ReactNode) => (
    <RoomChat
      key={code}
      viewer={room.viewer}
      messages={messages}
      offline={offline}
      send={chat}
    >
      {children}
    </RoomChat>
  );
  if (game?.winning_color && params.get("review") === "1") {
    return withChat(
      <Suspense
        fallback={
          <main className="studio-loading">
            {isZh ? "加载复盘…" : "Loading replay…"}
          </main>
        }
      >
        <RoomReplay code={code} game={game} onClose={() => setParams({})} />
      </Suspense>,
    );
  }
  if (game)
    return withChat(
      <RoomActions.Provider value={send}>
        <ActionFeedback game={game}>
          <main className="game-screen room-screen">
            <StudioHeader
              homePath="/rooms"
              badge={code}
              center={
                <div className="room-status" role="status">
                  {offline ? (
                    reconnecting
                  ) : busy ? (
                    isZh ? (
                      "正在提交…"
                    ) : (
                      "Submitting…"
                    )
                  ) : (
                    <TurnLabel game={game} />
                  )}
                  {host && !room.state?.winning_color && (
                    <button
                      type="button"
                      className={
                        "studio-action-btn" + (showWinRates ? " is-active" : "")
                      }
                      aria-label={
                        isZh ? "全桌实时胜率" : "Live win rates for everyone"
                      }
                      aria-pressed={showWinRates}
                      title={
                        isZh
                          ? "为所有玩家显示或隐藏实时胜率"
                          : "Show or hide win rates for everyone"
                      }
                      disabled={offline || busy}
                      onClick={toggleWinRates}
                    >
                      {isZh ? "胜率" : "Win %"}
                    </button>
                  )}
                </div>
              }
              actions={
                <>
                  <ChatButton />
                  {game.winning_color ? (
                    <button
                      type="button"
                      className="studio-action-btn is-primary"
                      onClick={() => setParams({ review: "1" })}
                    >
                      {isZh ? "赛后复盘" : "Postgame review"}
                    </button>
                  ) : (
                    <>
                      <ReactionButton
                        react={react}
                        disabled={offline || !!room.state?.winning_color}
                      />
                      <button
                        type="button"
                        className="studio-action-btn"
                        onClick={() => setDetails(true)}
                      >
                        <GroupsRoundedIcon fontSize="small" />
                        {isZh ? "在线" : "Online"} {room.online.length}/{count}
                      </button>
                    </>
                  )}
                </>
              }
            />
            <div className="game-workspace">
              {game.bot_error && (
                <Alert
                  severity="warning"
                  action={
                    host ? (
                      <Button disabled={busy || offline} onClick={retry}>
                        {isZh ? "重试 AI" : "Retry bot"}
                      </Button>
                    ) : undefined
                  }
                >
                  {roomMessage(game.bot_error, isZh)}
                </Alert>
              )}
              {showWinRates && !game.winning_color && (
                <RoomWinRates game={game} odds={odds} failed={oddsFailed} />
              )}
              <ActionStrip game={game} skip={playing ? skip : undefined} />
              <div className="board-stage" inert={offline || busy}>
                <ReactionBubbles room={room} reactions={reactions} />
                <ZoomableBoard replayMode={false} />
                <ActionsToolbar
                  replayMode={false}
                  remaining={
                    playing && room.state
                      ? room.state.state_index - game.state_index
                      : 0
                  }
                  isBotThinking={
                    !game.winning_color &&
                    !game.bot_error &&
                    game.bot_colors.includes(game.current_color)
                  }
                />
              </div>
            </div>
            <LeftDrawer
              hideWinRate={!showWinRates}
              winData={odds}
              bots={room.bots}
            />
            <Dialog
              open={details}
              onClose={() => setDetails(false)}
              fullWidth
              maxWidth="xs"
            >
              <DialogTitle>
                {isZh ? "联机房间" : "Room"} · {code}
              </DialogTitle>
              <DialogContent>
                <Roster room={room} />
                {!room.state?.winning_color && setting}
                <div className="room-pace">
                  {isZh ? "连续动作播放速度" : "Playback speed"}
                  <div className="room-switch">
                    {(["normal", "fast", "instant"] as const).map(
                      (value, i) => (
                        <button
                          type="button"
                          key={value}
                          aria-pressed={pace === value}
                          onClick={() => changePace(value)}
                        >
                          {
                            (isZh
                              ? ["标准", "两倍速", "即时"]
                              : ["Normal", "2×", "Instant"])[i]
                          }
                        </button>
                      ),
                    )}
                  </div>
                </div>
                {isZh
                  ? "暂离后，可从原浏览器的最近房间中返回。"
                  : "Resume from recent rooms using this browser."}
              </DialogContent>
              <DialogActions>
                <Button onClick={() => setDetails(false)}>
                  {isZh ? "回到棋盘" : "Back to board"}
                </Button>
              </DialogActions>
            </Dialog>
          </main>
        </ActionFeedback>
      </RoomActions.Provider>,
    );

  return withChat(
    <div className="home-page rooms-page">
      <StudioHeader homePath="/rooms" actions={<ChatButton />} />
      <main className="rooms-wrap">
        <header className="rooms-title">
          <h1>{isZh ? "等待玩家入座" : "Waiting for players"}</h1>
          <p>
            {isZh
              ? `标准地图 · ${room.capacity} 人桌 · ${room.vps} 点获胜`
              : `Base map · ${room.capacity} seats · First to ${room.vps} points`}
          </p>
        </header>
        {offline && <Alert severity="warning">{reconnecting}</Alert>}
        <div className="rooms-grid">
          <section className="studio-card room-lobby">
            <div className="card-heading">
              <h2>{isZh ? "玩家席位" : "Players"}</h2>
              <span className="pill-meta">
                {count} {isZh ? "真人" : count === 1 ? "human" : "humans"} ·{" "}
                {reserved} AI
                {free > reserved &&
                  (isZh
                    ? ` · ${free - reserved} 空位`
                    : ` · ${free - reserved} open`)}
              </span>
            </div>
            <Roster
              room={room}
              remove={host ? askLeave : undefined}
              configure={host ? setBot : undefined}
              disabled={offline || busy}
            />
            {setting}
            {host ? (
              <Button
                fullWidth
                variant="contained"
                size="large"
                startIcon={<PlayArrowRoundedIcon />}
                disabled={busy || offline || count < 2}
                onClick={start}
              >
                {count < 2
                  ? isZh
                    ? "至少需要 2 位真人"
                    : "Needs 2 players"
                  : free > 0
                    ? isZh
                      ? free > reserved
                        ? `开始对局 · 自动补 ${free - reserved} 位 AI`
                        : `开始对局 · ${free} 位 AI`
                      : `Start with ${free} AI`
                    : isZh
                      ? "开始对局"
                      : "Start match"}
              </Button>
            ) : (
              <p role="status">
                {isZh
                  ? "已入座，等待房主开始对局…"
                  : "Seated. Waiting for the host to start…"}
              </p>
            )}
            <Button
              color="inherit"
              disabled={offline || busy}
              onClick={() => askLeave(room.viewer)}
            >
              {host
                ? isZh
                  ? "解散房间"
                  : "Close room"
                : isZh
                  ? "退出房间"
                  : "Leave room"}
            </Button>
          </section>
          <Invitation code={code} info={info} />
        </div>
      </main>
      <Dialog open={!!target} onClose={() => setConfirm(null)}>
        <DialogTitle>
          {target === "RED"
            ? isZh
              ? "解散房间并让所有玩家离开？"
              : "Close this room for everyone?"
            : target === room.viewer
              ? isZh
                ? "退出并释放你的席位？"
                : "Leave and release your seat?"
              : target &&
                (isZh
                  ? `移出 ${room.players[target]}？`
                  : `Remove ${room.players[target]}?`)}
        </DialogTitle>
        <DialogActions>
          <Button onClick={() => setConfirm(null)}>
            {isZh ? "取消" : "Cancel"}
          </Button>
          <Button
            color="error"
            onClick={() => {
              if (target) void leave(target);
              setConfirm(null);
            }}
          >
            {isZh ? "确认" : "Confirm"}
          </Button>
        </DialogActions>
      </Dialog>
    </div>,
  );
}
