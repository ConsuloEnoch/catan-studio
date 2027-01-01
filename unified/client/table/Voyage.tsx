/** Translate the public maritime projection once. Private hands never enter
 *  this adapter except for the local seated player. React owns the chat window
 *  independently of the map, temporary dialogs and room revision. */
import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import VolumeOn from "@mui/icons-material/VolumeUpRounded";
import VolumeOff from "@mui/icons-material/VolumeOffRounded";
import CardArt from "@classic/components/CardArt";
import ResourceCards from "@classic/components/ResourceCards";
import PlayerStateBox from "@classic/components/PlayerStateBox";
import RoomChat, { ChatButton } from "@classic/components/RoomChat";
import { ReactionButton, ReactionBubbles } from "@classic/components/RoomReactions";
import { HandFeedback } from "@classic/components/HandFeedback";
import { Mark } from "@classic/components/ActionStrip";
import { useTableSound } from "@classic/hooks/useTableSound";
import { RESOURCE_ORDER } from "@classic/utils/resources";
import { SEAT_COLORS } from "@classic/i18n";
import type { VisualCue } from "@classic/components/ActionFeedback";
import type { PlayerState, Color, Card } from "@classic/utils/api.types";
import type { ChatLine, Reaction, ReactionKind } from "@classic/utils/rooms";
import {
  BuildMenu,
  TradeMenu,
  type TableGoods,
  type Deal,
  type Reply,
  type Piece,
  type prices,
} from "./Commerce";
import { Countdown, TableSettings, type Timer } from "./Clock";
import "@classic/components/BoardTheme.scss";
import "./voyage.scss";
import { EventNotice, TurnNotice, movePawn } from "./Motion";
export { movePawn };
export { savedSeconds, alignClock } from "./Clock";

const colors: Color[] = ["RED", "BLUE", "ORANGE", "WHITE"];
const cards: Card[] = [
  ...RESOURCE_ORDER,
  "KNIGHT",
  "ROAD_BUILDING",
  "YEAR_OF_PLENTY",
  "MONOPOLY",
  "VICTORY_POINT",
];
const levels: Record<string, string> = { sailor: "航海士", captain: "船长", cadet: "见习水手" };
const actions: Record<string, string> = {
  roll: "ROLL",
  town: "BUILD_SETTLEMENT",
  road: "BUILD_ROAD",
  ship: "BUILD_ROAD",
  move: "BUILD_ROAD",
  city: "BUILD_CITY",
  buy: "BUY_DEVELOPMENT_CARD",
  robber: "MOVE_ROBBER",
  pirate: "MOVE_ROBBER",
  discard: "DISCARD_RESOURCE",
  paths: "PLAY_ROAD_BUILDING",
  knight: "PLAY_KNIGHT_CARD",
  monopoly: "PLAY_MONOPOLY",
  plenty: "PLAY_YEAR_OF_PLENTY",
  end: "END_TURN",
  offer: "OFFER_TRADE",
  accept: "ACCEPT_TRADE",
  decline: "REJECT_TRADE",
  confirm: "CONFIRM_TRADE",
  bank: "MARITIME_TRADE",
  cancel: "CANCEL_TRADE",
};
type Player = {
  vp: number;
  actual?: number;
  resources: number;
  devs: number;
  knights: number;
  route: number;
  roads: number;
  ships: number;
  towns: number;
  cities: number;
  special: number;
  cloth?: number;
  arms?: number;
  stage?: number;
  bonus?: number;
  hand?: number[];
  cards?: number[];
};
type Person = { name: string; kind: string; auto: boolean; level: string };
type VoyageState = {
  players: Player[];
  seq: number;
  active: number;
  actor: number;
  phase: string;
  target: number;
  route: number | null;
  army: number | null;
  winner: number | null;
  deck: number;
  bank: number[];
  costs: number[];
  legal: Record<string, unknown> & { confirm?: number[] };
  trade?: { give: number[]; take: number[]; replies: number[] };
  last?: {
    took_cloth?: boolean;
    kind: string;
    seat: number;
    dice?: [number, number];
    target?: number;
    patrol?: unknown;
    armed?: boolean;
  };
  dice?: [number, number];
  odds?: number[];
};
type View = { me: number; match: string; seats: Person[]; state: VoyageState };
type Room = View & {
  code: string;
  mode: string;
  online: boolean[];
  chat: ChatLine[];
  reactions?: Reaction[];
  clock?: Timer | null;
};
type Desk = {
  v: View | null;
  room: Room | null;
  review: boolean;
  offline: boolean;
  order: "trade" | "build" | null;
  capacity: number;
  seconds: number;
  costs: typeof prices;
  setSeconds: (s: number) => void;
  setSeats: (n: number) => void;
  close: () => void;
  pick: (k: Piece) => void;
  act: (move: Deal | Reply | { kind: "buy" }) => void;
  inspect: (kind: string, index?: number) => void;
  send: (text: string) => Promise<void>;
  react: (kind: ReactionKind) => Promise<void>;
};
function into(id: string, node: ReactNode) {
  const target = document.getElementById(id);
  return target ? createPortal(node, target, id) : null;
}
function asPlayerState(s: VoyageState, me: number): PlayerState {
  const view: PlayerState = {};
  s.players.forEach((p, j) => {
    const k = "P" + j + "_";
    view[k + "VICTORY_POINTS"] = p.vp;
    if (p.actual != null) view[k + "ACTUAL_VICTORY_POINTS"] = p.actual;
    view[k + "PLAYED_KNIGHT"] = p.knights;
    view[k + "LONGEST_ROAD_LENGTH"] = p.route;
    view[k + "NUM_RESOURCES_IN_HAND"] = p.resources;
    view[k + "NUM_DEVELOPMENT_CARDS_IN_HAND"] = p.devs;
    view[k + "HAS_ROAD"] = s.route === j;
    view[k + "HAS_ARMY"] = s.army === j;
    view[k + "SETTLEMENTS_AVAILABLE"] = 5 - p.towns;
    view[k + "CITIES_AVAILABLE"] = 4 - p.cities;
    view[k + "ROADS_AVAILABLE"] = 15 - p.roads;
    view[k + "SHIPS_AVAILABLE"] = 15 - p.ships;
    if (me === j)
      cards.forEach((face, i) => {
        view[k + face + "_IN_HAND"] = (i < 5 ? p.hand?.[i] : p.cards?.[i - 5]) ?? 0;
      });
  });
  return view;
}
function cueFor(s: VoyageState, prev: VoyageState, me: number): VisualCue | null {
  const e = s.last;
  if (!e || s.seq !== prev.seq + 1 || document.hidden) return null;
  const hand: Partial<Record<Card, number>> = {},
    origins: Partial<Record<Card, string>> = {};
  const value = (p: Player, i: number) => (i < 5 ? p.hand?.[i] : p.cards?.[i - 5]) ?? 0;
  cards.forEach((c, i) => {
    const delta = value(s.players[me], i) - value(prev.players[me], i);
    if (!delta) return;
    hand[c] = delta;
    if (e.kind === "roll") origins[c] = '.land.produced[data-resource="' + i + '"] .number .outer';
    else if (e.kind === "robber" || e.kind === "pirate") origins[c] = '[data-loot="' + e.kind + '"]';
    else if (["city", "road", "ship", "town"].includes(e.kind))
      origins[c] = ".placed [data-hand-source]";
  });
  const dice = e.dice ?? null;
  return {
    action: [colors[e.seat], actions[e.kind] ?? e.kind],
    dice,
    total: dice ? dice[0] + dice[1] : null,
    victim: e.target != null ? colors[e.target] : undefined,
    hand,
    origins,
    comparable: true,
    pirate: e.kind === "pirate",
    index: s.seq,
    viewer: colors[me],
    yourTurn: s.actor === me && prev.actor !== me && s.winner == null,
    seats: s.players.map((p, j) => ({
      color: colors[j],
      points: p.vp - prev.players[j].vp,
      resources: p.resources - prev.players[j].resources,
      road: s.route === j && prev.route !== j,
      lostRoad: s.route !== j && prev.route === j,
      army: s.army === j && prev.army !== j,
    })),
  };
}
function goods(d: Desk, v: View): TableGoods {
  const g = v.state,
    a = g.legal,
    me = v.me,
    t = g.trade;
  const available: TableGoods["available"] = {};
  for (const k of ["town", "road", "ship", "city", "buy"] as const) available[k] = !!a[k];
  return {
    hand: g.players[me].hand!,
    rates: g.costs,
    bank: g.bank,
    costs: d.costs,
    deck: g.deck,
    sea: true,
    shipIcon: (
      <i
        className="nautical-icon fleet-icon"
        aria-hidden="true"
        style={{ backgroundPosition: (me * 100) / 3 + "% 0%" }}
      />
    ),
    main: !d.review && g.active === me && g.phase === "main" && !!a.end,
    available,
    canBank: !!a.bank,
    canOffer: !!a.offer,
    clock: d.review ? null : d.room?.clock,
    trade: t
      ? {
          ...t,
          active: g.active,
          me,
          players: v.seats.map((seat, j) => ({
            name: seat.name,
            color: SEAT_COLORS[colors[j]],
            reply: t.replies[j],
            confirm: a.confirm?.includes(j),
          })),
          decline: !!a.decline,
          accept: !!a.accept,
          cancel: !!a.cancel,
        }
      : null,
  };
}
function Table({ d, v, r }: { d: Desk; v: View; r: Room }) {
  const s = v.state,
    me = v.me;
  const [event, record] = useState<{ state: VoyageState; cue: VisualCue | null; prior?: number[] }>({
    state: s,
    cue: null,
  });
  if (event.state.seq !== s.seq) {
    record({
      state: s,
      cue: d.review ? null : cueFor(s, event.state, me),
      prior: s.seq === event.state.seq + 1 ? event.state.odds : undefined,
    });
  }
  const cue = event.cue;
  const sound = useTableSound(cue, s.winner != null);
  const showChat = r.mode === "friends";
  const states = asPlayerState(s, me);
  const offer = goods(d, v);
  const players = Object.fromEntries(v.seats.map((x, j) => [colors[j], x.name]));
  const hand = s.players[me];
  const roll = s.dice;
  return (
    <HandFeedback cue={cue}>
      {into(
        "desk-tools",
        <>
          {showChat && <ChatButton />}
          {showChat && !d.review && s.winner == null && (
            <ReactionButton react={d.react} disabled={d.offline} />
          )}
          {sound.available && !d.review && (
            <button
              type="button"
              className="iconbutton sound-toggle"
              aria-label="动作音效"
              disabled={sound.failed}
              title={sound.failed ? "当前浏览器无法播放音频" : "动作音效"}
              aria-pressed={sound.enabled}
              onClick={sound.toggle}
            >
              {sound.enabled ? <VolumeOn /> : <VolumeOff />}
            </button>
          )}
        </>,
      )}
      {into("form-clock", !d.review && s.winner == null && <Countdown clock={r.clock} mine />)}
      {into(
        "desk-clock",
        !d.review && s.winner == null && (
          <Countdown clock={r.clock} mine={!!Object.keys(s.legal).length} />
        ),
      )}
      {into(
        "desk-dice",
        roll && (
          <span className={cue?.action[1] === "ROLL" ? "just-rolled" : "settled-dice"}>
            <Mark key={roll.join("-")} cue={{ action: [colors[s.actor], "ROLL"], dice: roll }} />
          </span>
        ),
      )}
      {into(
        "desk-effects",
        <>
          {s.winner == null && <TurnNotice cue={cue} next={colors[s.active]} names={players} />}
          <EventNotice cue={cue} names={players} armed={s.last?.armed} cloth={s.last?.took_cloth} />
          {showChat && !d.review && (
            <ReactionBubbles room={{ viewer: colors[me], players }} reactions={r.reactions ?? []} />
          )}
        </>,
      )}
      {into(
        "desk-seats",
        v.seats.map((person, j) => {
          const p = s.players[j];
          const tags = [
            p.cloth ? p.cloth + " 匹布" : "",
            p.arms ? p.arms + " 艘战船" : "",
            p.stage ? "奇观 " + p.stage + "/4" : "",
            p.bonus ? "任务 +" + p.bonus : "",
            p.special ? "岛屿 +" + p.special : "",
            s.army === j ? "最大军队" : "",
            s.route === j ? "最长商路" : "",
          ].filter(Boolean);
          const status =
            person.kind === "bot"
              ? levels[person.level] + " AI"
              : d.review
                ? ""
                : !r.online[j]
                  ? "离线"
                  : person.auto
                    ? "托管中"
                    : "在线";
          const before = event.prior?.[j],
            odds = s.odds?.[j];
          return (
            <div
              key={j}
              className="sea-seat"
              role="button"
              tabIndex={0}
              aria-label={person.name + " · " + (p.actual ?? p.vp) + " 分 · 查看席位"}
              onClick={() => d.inspect("seat", j)}
              onKeyDown={(e) => {
                if (e.key === " " || e.key === "Enter") {
                  e.preventDefault();
                  d.inspect("seat", j);
                }
              }}
            >
              <PlayerStateBox
                color={colors[j]}
                playerState={states}
                playerKey={"P" + j}
                feedback={cue}
                isHuman={j === me}
                name={person.name}
                status={status}
                target={s.target}
                finalScore={p.actual}
                isCurrent={j === s.actor && s.winner == null}
                winProbability={odds}
                winDelta={odds != null && before != null ? odds - before : undefined}
                extra={tags.join(" · ")}
              />
              <div
                className={"compact-seat" + (j === s.actor && s.winner == null ? " acting" : "")}
                style={{ color: SEAT_COLORS[colors[j]] }}
              >
                <div>
                  <b>
                    {person.name}
                    {j === me ? " · 你" : ""}
                  </b>
                  <strong>{p.actual ?? p.vp}</strong>
                </div>
                <span>
                  <CardArt face="RESOURCE_BACK" />
                  {p.resources}
                  <CardArt face="DEVELOPMENT_BACK" />
                  {p.devs}
                  {odds != null && <small>{Math.round(100 * odds)}%</small>}
                </span>
              </div>
            </div>
          );
        }),
      )}
      {into(
        "desk-hand",
        <>
          <ResourceCards
            playerState={states}
            playerKey={"P" + me}
            onPick={(face) => {
              const i = cards.indexOf(face);
              if (i < 5) d.inspect("material", i);
              else d.inspect("development");
            }}
          />
          <button className="dev-button" type="button" data-do="development" title="我的发展卡">
            <CardArt face="DEVELOPMENT_BACK" />
            <span>发展卡</span>
            <b>{hand.devs}</b>
            {["knight", "paths", "monopoly", "plenty"].some((k) => s.legal[k]) && <i />}
          </button>
          <span className="sea-remain" title="剩余棋子">
            村 {5 - hand.towns} · 城 {4 - hand.cities}
            <br />路 {15 - hand.roads} · 船 {15 - hand.ships}
          </span>
        </>,
      )}
      {d.order === "build" && (
        <BuildMenu
          goods={offer}
          close={d.close}
          onPick={(k) => (k === "buy" ? d.act({ kind: k }) : d.pick(k))}
        />
      )}
      {d.order === "trade" && !d.review && (
        <TradeMenu goods={offer} close={d.close} onReply={d.act} onDeal={d.act} />
      )}
    </HandFeedback>
  );
}
function DeskView({ d }: { d: Desk }) {
  const r = d.room;
  if (!r)
    return into(
      "table-settings",
      <TableSettings
        seats={d.capacity}
        setSeats={d.setSeats}
        seconds={d.seconds}
        setSeconds={d.setSeconds}
      />,
    );
  const body = d.v ? (
    <Table key={d.v.match + String(d.review)} d={d} v={d.v} r={r} />
  ) : (
    into("desk-tools", <ChatButton />)
  );
  return r.mode === "friends" ? (
    <RoomChat key={r.code} messages={r.chat} send={d.send} viewer={colors[r.me]} offline={d.offline}>
      {body}
    </RoomChat>
  ) : (
    body
  );
}
let root: Root | undefined;
export function syncDesk(d: Desk) {
  if (!root) {
    const mount = document.createElement("div");
    mount.id = "studio-table";
    document.body.append(mount);
    root = createRoot(mount);
  }
  root.render(<DeskView d={d} />);
}
