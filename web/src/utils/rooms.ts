import axios from "axios";
import { API_URL } from "../configuration";
import type { PlayerEntry, PlayerSpec } from "./apiClient";
import type {
  Color,
  GameAction,
  GameState,
  GameTimelineResponse,
  ResourceCard,
  ReviewedDecision,
  TileCoordinate,
} from "./api.types";

export interface RoomInfo {
  local: boolean;
  shared: boolean;
  addresses: string[];
  public_url?: string;
}

export interface WinRateSetting {
  show_win_rates: boolean;
  win_rate_version: number;
}

export interface RoomOdds {
  state_index: number;
  fallback: boolean;
  win_probabilities: Partial<Record<Color, number>>;
}

export interface Heartbeat extends Partial<WinRateSetting> {
  revision: number;
  online: Color[];
  waited?: boolean;
  reactions?: Reaction[];
  chat?: ChatLine[];
}

export interface ChatLine {
  id: number;
  color: Color;
  name: string;
  text: string;
}

export type ReactionKind =
  "nice" | "wow" | "thanks" | "wait" | "trade" | "deal" | ResourceCard;
export type Reaction = {
  id: string;
  color: Color;
  kind: ReactionKind;
  ms: number;
};

export type RoomFrame = Pick<
  GameState,
  | "state_index"
  | "current_color"
  | "current_prompt"
  | "current_turn_index"
  | "is_initial_build_phase"
  | "is_road_building"
  | "player_state"
>;

export interface Room extends Heartbeat {
  code: string;
  bots?: Partial<Record<Color, PlayerSpec>>;
  bot_options?: {
    players: PlayerEntry[];
    trained: boolean;
    gnn_available: boolean;
  } | null;
  capacity: number;
  vps: number;
  players: Partial<Record<Color, string>>;
  viewer: Color;
  state: GameState | null;
  frames?: RoomFrame[];
}

export type RoomDecision = Pick<
  ReviewedDecision,
  "ply" | "seat" | "loss" | "grade"
>;
export type RoomReviewStrategy = "immediate" | "search" | "gnn";
export type RoomReviewChoice =
  { strategy: RoomReviewStrategy; simulations: number } | { report_id: string };
export interface RoomReportInfo {
  report_id: string;
  complete: boolean;
  strategy: RoomReviewStrategy;
  simulations: number;
  version: string | null;
  fallback: boolean;
  through_index: number;
  head_index: number;
  status: "queued" | "running" | "complete" | "paused" | "failed";
}
export interface RoomReport extends Partial<RoomReportInfo> {
  complete: boolean;
  options?: { search: boolean; gnn: boolean; version: string | null };
  reports?: RoomReportInfo[];
  queued?: boolean;
  error?: string;
  decisions?: RoomDecision[];
  timeline?: GameTimelineResponse;
  frames?: {
    turn: number;
    robber: TileCoordinate;
    seats: Partial<Record<Color, [number, number, number]>>;
  }[];
  harvest?: Partial<Record<Color, { actual: number; expected: number }>>;
}

export async function roomReview(
  code: string,
  signal: AbortSignal,
  query: { known?: string; progress: boolean; watch: boolean },
  choice?: RoomReviewChoice,
) {
  return (
    await axios.post<RoomReport | { unchanged: true }>(
      url + "/" + code + (choice ? "/review/select" : "/review"),
      choice ?? {},
      {
        ...authorized(code),
        signal,
        params: choice
          ? {}
          : {
              known: query.known,
              progress: Number(query.progress),
              watch: Number(query.watch),
            },
      },
    )
  ).data;
}

export const validCode = (code: string) => /^[A-HJ-NP-Z2-9]{8}$/.test(code);
const url = API_URL + "/api/rooms";
const timeout = 8000;
const seatKey = (code: string) => "catan-studio.seat." + code;
const recentKey = "catan-studio.recentRooms";
export const nicknameKey = "catan-studio.nickname";
const hostKey = "catan-studio.publicHost";
export const canHost = () => !!sessionStorage.getItem(hostKey);

export function captureHostKey() {
  if (window.location.hostname !== "127.0.0.1") return;
  const match = /^#host=([a-zA-Z0-9_-]{43})$/.exec(window.location.hash);
  if (!match) return;
  sessionStorage.setItem(hostKey, match[1]);
  window.history.replaceState(
    window.history.state,
    "",
    window.location.pathname,
  );
}
export const hasSeat = (code: string) =>
  validCode(code) && !!localStorage.getItem(seatKey(code));

export function recentRooms() {
  return (localStorage.getItem(recentKey) || "").split(",").filter(hasSeat);
}

export function forgetSeat(code: string) {
  localStorage.removeItem(seatKey(code));
  localStorage.setItem(recentKey, recentRooms().join(","));
}

function authorized(code: string) {
  if (!hasSeat(code)) throw new Error("invalid_seat");
  const token = localStorage.getItem(seatKey(code));
  return { timeout, headers: { Authorization: "Bearer " + token } };
}

export async function roomInfo() {
  return (await axios.get<RoomInfo>(url + "/info", { timeout })).data;
}

export async function enterRoom(
  name: string,
  options: { code: string } | { capacity: number; vps: number },
) {
  const join = "code" in options;
  const host = !join && sessionStorage.getItem(hostKey);
  if (join && !validCode(options.code)) throw new Error("invalid_code");
  const { data } = await axios.post<Room & { token: string }>(
    join ? url + "/" + options.code + "/join" : url,
    join ? { name } : { name, ...options },
    host ? { timeout, headers: { "X-Room-Host": host } } : { timeout },
  );
  // The shareable link contains only the room code. Credentials stay on this origin.
  localStorage.setItem(seatKey(data.code), data.token);
  localStorage.setItem(nicknameKey, name);
  const history = [data.code, ...recentRooms().filter((c) => c !== data.code)];
  localStorage.setItem(recentKey, history.slice(0, 6).join(","));
  return data.code;
}

export async function pollRoom(
  code: string,
  since: number,
  signal: AbortSignal,
  seen: string,
  chatAfter: number,
  displayVersion = 0,
) {
  const config = authorized(code);
  return (
    await axios.get<Heartbeat | Room>(url + "/" + code, {
      ...config,
      headers: {
        ...config.headers,
        Prefer: "wait=4",
        "X-Room-Reactions": seen || "none",
        "X-Room-Chat": String(chatAfter),
        "X-Room-Display": String(displayVersion),
      },
      params: { since },
      signal,
    })
  ).data;
}

export async function setRoomWinRates(
  code: string,
  enabled: boolean,
  version: number,
) {
  return (
    await axios.post<WinRateSetting>(
      url + "/" + code + "/win-rates",
      { enabled, version },
      authorized(code),
    )
  ).data;
}

export async function roomOdds(
  code: string,
  index: number,
  signal: AbortSignal,
) {
  return (
    await axios.get<RoomOdds>(url + "/" + code + "/win-probabilities", {
      ...authorized(code),
      params: { state_index: index },
      signal,
    })
  ).data;
}

export async function reactToRoom(code: string, kind: ReactionKind) {
  return (
    await axios.post<Reaction>(
      url + "/" + code + "/reactions",
      { kind },
      authorized(code),
    )
  ).data;
}

export async function postChat(code: string, text: string) {
  return (
    await axios.post<ChatLine>(
      url + "/" + code + "/chat",
      { text },
      authorized(code),
    )
  ).data;
}

export async function startRoom(room: Room) {
  return (
    await axios.post<Room>(
      url + "/" + room.code + "/start",
      { revision: room.revision },
      authorized(room.code),
    )
  ).data;
}

export async function configureBot(
  room: Room,
  color: Color,
  spec: PlayerSpec | null,
) {
  return (
    await axios.post<Room>(
      url + "/" + room.code + "/bots",
      { revision: room.revision, color, spec },
      authorized(room.code),
    )
  ).data;
}

export async function retryBot(room: Room) {
  return (
    await axios.post<Room>(
      url + "/" + room.code + "/bots/retry",
      { revision: room.revision },
      authorized(room.code),
    )
  ).data;
}

export async function leaveRoom(room: Room, color: Color) {
  return (
    await axios.post<Room | { left: true }>(
      url + "/" + room.code + "/leave",
      { revision: room.revision, color },
      authorized(room.code),
    )
  ).data;
}

export async function playRoomAction(
  code: string,
  index: number,
  action: GameAction,
) {
  return (
    await axios.post<Room>(
      url + "/" + code + "/actions",
      { state_index: index, action },
      authorized(code),
    )
  ).data;
}

export function roomErrorCode(error: unknown): string {
  if (error instanceof Error && error.message === "invalid_seat")
    return "invalid_seat";
  return axios.isAxiosError(error)
    ? (error.response?.data?.error ?? "network")
    : "unknown";
}

export function roomMessage(reason: string, zh: boolean) {
  const messages: Record<string, [string, string]> = {
    review_unavailable: [
      "复盘模型或原版本不可用，请检查权重和对局规则。",
      "Review model unavailable. Check the weights and game rules.",
    ],
    invalid_review: [
      "请选择有效的复盘模型，前瞻模拟次数为 1–128。",
      "Choose a valid model and 1–128 simulations.",
    ],
    report_not_found: ["未找到这份复盘报告。", "Report not found."],
    invalid_bot: ["请选择可用的 AI。", "Select an available bot."],
    invalid_bot_params: [
      "请检查该席位的 AI 参数。",
      "Check the bot settings for this seat.",
    ],
    invalid_bot_seat: ["该席位已被占用。", "This seat is occupied."],
    reserve_human: [
      "需要保留至少两个真人席位。",
      "Leave at least two seats for people.",
    ],
    gnn_unavailable: [
      "当前房间无法使用 GNN-S，请检查模型与规则。",
      "GNN-S is unavailable. Check the model and room rules.",
    ],
    room_model_unavailable: [
      "请房主恢复开局时的模型版本后重试。",
      "Restore the original model version before retrying.",
    ],
    bot_failed: [
      "AI 行动失败，房主可以重试。",
      "Bot move failed. The host can retry.",
    ],
    host_only: [
      "请用启动窗口里的房主专用链接创建房间。",
      "Use the private host link from the server window to create rooms.",
    ],
    invalid_name: [
      "请输入 1 至 16 个可见字符作为昵称。",
      "Use 1–16 printable characters for your name.",
    ],
    room_not_found: [
      "房间不存在或已解散，请核对房主地址和房间码。",
      "Room not found. Check the host address and code.",
    ],
    invalid_seat: [
      "席位已失效，请重新加入房间。",
      "Your seat is no longer valid. Join again.",
    ],
    already_started: [
      "对局已开始，请用原浏览器重连。",
      "Game in progress. Reconnect from your original browser.",
    ],
    room_full: ["房间已满。", "The room is full."],
    name_taken: [
      "房间中已有同名玩家，请换个昵称。",
      "Someone already uses this name. Pick another.",
    ],
    room_changed: [
      "房间已更新，请确认最新状态后再操作。",
      "Room changed. Check the latest position before acting.",
    ],
    wrong_turn: ["尚未轮到你操作。", "Another player is acting."],
    invalid_chat: ["请输入 1 至 240 个字符。", "Enter 1–240 characters."],
    chat_cooldown: [
      "消息发送太快，请稍后再发。",
      "Please wait a moment before sending more messages.",
    ],
    reaction_cooldown: [
      "发得太快了，稍等一下。",
      "Wait a moment before reacting again.",
    ],
    need_players: [
      "至少需要两位真人玩家。",
      "At least two players are required.",
    ],
    network: [
      "未收到服务器确认，请检查与房主的连接。",
      "No confirmation received. Check your connection to the host.",
    ],
  };
  return (
    messages[reason]?.[zh ? 0 : 1] ??
    (zh
      ? "操作未完成，请检查房间状态。"
      : "Action failed. Check the room status.")
  );
}
