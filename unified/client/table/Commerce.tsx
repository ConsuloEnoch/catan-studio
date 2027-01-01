import { useState, type ReactNode } from "react";
import { Dialog } from "@mui/material";
import Close from "@mui/icons-material/CloseRounded";
import Forward from "@mui/icons-material/ChevronRightRounded";
import Road from "@mui/icons-material/SignpostRounded";
import Ship from "@mui/icons-material/SailingRounded";
import Village from "@mui/icons-material/HomeRounded";
import City from "@mui/icons-material/FortRounded";
import Cards from "@mui/icons-material/StyleRounded";
import Harbor from "@mui/icons-material/AnchorRounded";
import Players from "@mui/icons-material/GroupsRounded";
import Arrow from "@mui/icons-material/EastRounded";
import Plus from "@mui/icons-material/AddRounded";
import Minus from "@mui/icons-material/RemoveRounded";
import CardArt from "@classic/components/CardArt";
import { RESOURCE_ORDER as resources } from "@classic/utils/resources";
import { resourceName, useLocale } from "@classic/i18n";
import { Countdown, type Timer } from "./Clock";
import "./commerce.scss";

// Both engines use this order, including clay/brick, wool/sheep and grain/wheat.
export const prices = {
  road: [1, 1, 0, 0, 0],
  ship: [1, 0, 1, 0, 0],
  town: [1, 1, 1, 1, 0],
  city: [0, 0, 0, 2, 3],
  buy: [0, 0, 1, 1, 1],
};
const options = [
  ["road", "道路", "Road", Road],
  ["ship", "船只", "Ship", Ship],
  ["town", "村庄", "Settlement", Village],
  ["city", "城市", "City", City],
  ["buy", "发展卡", "Development card", Cards],
] as const;
export type Piece = keyof typeof prices;
export type Deal = { kind: "offer" | "bank"; give: number[]; take: number[] };
export type Reply = { kind: "confirm" | "decline" | "cancel" | "accept"; target?: number };
export type Offer = {
  give: number[];
  take: number[];
  active: number;
  me: number;
  players: { name: string; color: string; reply: number; confirm?: boolean }[];
  decline: boolean;
  accept: boolean;
  cancel: boolean;
  acceptHint?: string;
  declineHint?: string;
};
export type TableGoods = {
  hand: number[];
  rates: number[];
  bank: number[];
  canBank: boolean;
  canOffer: boolean;
  available: Partial<Record<Piece, boolean>>;
  deck: number;
  main: boolean;
  sea?: boolean;
  shipIcon?: ReactNode;
  clock?: Timer | null;
  costs?: typeof prices;
  trade?: Offer | null;
};

function Materials({ items, hand }: { items: number[]; hand?: number[] }) {
  const { locale } = useLocale();
  return (
    <span className="cost-items">
      {items.map(
        (n, j) =>
          n > 0 && (
            <span
              key={j}
              className={hand && hand[j] < n ? "missing" : ""}
              title={resourceName(resources[j], locale)}
              aria-label={resourceName(resources[j], locale) + " × " + n}
            >
              <CardArt face={resources[j]} />
              {n}
            </span>
          ),
      )}
    </span>
  );
}

function Panel({
  title,
  children,
  close,
  clock,
  kind,
}: {
  title: string;
  children: ReactNode;
  close: () => void;
  clock?: Timer | null;
  kind: string;
}) {
  const { isZh } = useLocale();
  return (
    <Dialog
      open
      fullWidth
      maxWidth="sm"
      onClose={close}
      className="decision-panel"
      aria-labelledby="decision-title"
      transitionDuration={120}
    >
      <header>
        <h2 id="decision-title">{title}</h2>
        <Countdown clock={clock} />
        <button
          className="dismiss-order"
          type="button"
          onClick={close}
          aria-label={isZh ? "关闭" : "Close"}
        >
          <Close />
        </button>
      </header>
      <section className={"order-content " + kind}>{children}</section>
    </Dialog>
  );
}

export function BuildMenu({
  goods: g,
  close,
  onPick,
}: {
  goods: TableGoods;
  close: () => void;
  onPick: (k: Piece) => void;
}) {
  const { isZh: z } = useLocale();
  return (
    <Panel title={z ? "建造与购买" : "Build and buy"} close={close} clock={g.clock} kind="build-list">
      {options.map(([k, zh, en, Icon]) => {
        if (k === "ship" && !g.sea) return null;
        const cost = (g.costs ?? prices)[k],
          can = !!g.available[k] && g.main;
        const reason = !g.main
          ? z
            ? "回合外"
            : "Not now"
          : k === "buy" && !g.deck
            ? z
              ? "已抽完"
              : "Sold out"
            : cost.some((v, i) => v > g.hand[i])
              ? z
                ? "资源不足"
                : "Need cards"
              : z
                ? "无可用位置"
                : "No site";
        return (
          <button
            key={k}
            type="button"
            className="build-row"
            data-kind={k}
            disabled={!can}
            onClick={() => {
              close();
              onPick(k);
            }}
          >
            <b>
              {k === "ship" && g.shipIcon ? g.shipIcon : <Icon />}
              {z ? zh : en}
            </b>
            <Materials items={cost} hand={g.hand} />
            {can ? <Forward /> : <small>{reason}</small>}
          </button>
        );
      })}
      <p>
        {z
          ? "剩余 " + g.deck + " 张发展卡。红色数字表示缺少的资源。"
          : g.deck + " development cards left. Missing resources are red."}
      </p>
    </Panel>
  );
}

function OfferView({ trade: t, onReply }: { trade: Offer; onReply: (reply: Reply) => void }) {
  const { isZh: z } = useLocale();
  const own = t.me === t.active;
  const label = (i: number) => (
    <b style={{ color: t.players[i].color }} dir="auto">
      {t.players[i].name}
    </b>
  );
  return (
    <>
      <h3>
        {label(t.active)} {z ? "希望交换" : "offers a trade"}
      </h3>
      <div className="order-deal">
        <div>
          <small>{own ? (z ? "你付出" : "You give") : z ? "你获得" : "You get"}</small>
          <Materials items={t.give} />
        </div>
        <Arrow />
        <div>
          <small>{own ? (z ? "你获得" : "You get") : z ? "你付出" : "You give"}</small>
          <Materials items={t.take} />
        </div>
      </div>
      {t.players.map(
        (p, j) =>
          j !== t.active && (
            <div key={j} className="order-answer">
              {label(j)}
              <span>
                {p.reply === 1
                  ? z
                    ? "已接受"
                    : "Accepted"
                  : p.reply === -1
                    ? z
                      ? "已拒绝"
                      : "Declined"
                    : z
                      ? "等待回应"
                      : "Waiting"}
              </span>
              {p.confirm && (
                <button
                  type="button"
                  className="order-primary"
                  onClick={() => onReply({ kind: "confirm", target: j })}
                >
                  {z ? "成交" : "Confirm"}
                </button>
              )}
            </div>
          ),
      )}
      <div className="order-actions">
        {t.cancel && (
          <button type="button" onClick={() => onReply({ kind: "cancel" })}>
            {z ? "撤回报价" : "Cancel offer"}
          </button>
        )}
        {t.decline && (
          <>
            <button type="button" onClick={() => onReply({ kind: "decline" })}>
              {z ? "拒绝" : "Decline"}
              {t.declineHint}
            </button>
            <button
              type="button"
              className="order-primary"
              disabled={!t.accept}
              onClick={() => onReply({ kind: "accept" })}
            >
              {z ? "接受" : "Accept"}
              {t.acceptHint}
            </button>
          </>
        )}
      </div>
      {t.decline && !t.accept && (
        <p>{z ? "所需资源不足，只能拒绝。" : "You do not have enough cards to accept."}</p>
      )}
    </>
  );
}

const zero = () => [0, 0, 0, 0, 0];
const sum = (a: number[]) => a.reduce((m, n) => m + n, 0);

export function TradeMenu({
  goods: g,
  close,
  onDeal,
  onReply,
}: {
  goods: TableGoods;
  close: () => void;
  onDeal: (order: Deal) => void;
  onReply: (order: Reply) => void;
}) {
  const { isZh: z, locale } = useLocale();
  const [bank, setBank] = useState(g.canBank);
  const [give, setGive] = useState(zero);
  const [take, setTake] = useState(zero);
  const reset = () => {
    setGive(zero());
    setTake(zero());
  };
  const credits = give.reduce((m, n, i) => m + n / (bank ? g.rates[i] : 1), 0);
  const can =
    sum(give) > 0 && sum(take) > 0 && (bank ? g.canBank && sum(take) === credits : g.canOffer);
  if (g.trade)
    return (
      <Panel title={z ? "桌面报价" : "Table offer"} close={close} clock={g.clock} kind="order-reply">
        <OfferView
          trade={g.trade}
          onReply={(a) => {
            close();
            onReply(a);
          }}
        />
      </Panel>
    );
  const counters = (side: "give" | "take") => {
    const giving = side === "give",
      values = giving ? give : take,
      set = giving ? setGive : setTake;
    return (
      <div className="order-grid">
        {resources.map((r, i) => {
          const n = values[i],
            unit = bank && giving ? g.rates[i] : 1;
          const max = giving ? g.hand[i] : bank ? g.bank[i] : 19;
          const blocked =
            !!(giving ? take : give)[i] || n + unit > max || (!giving && bank && sum(take) >= credits);
          const name = resourceName(r, locale);
          const hint = giving
            ? (bank ? g.rates[i] + ":1 · " : "") + (z ? "有 " : "Own ") + g.hand[i]
            : bank
              ? max
                ? z
                  ? "有货"
                  : "In stock"
                : z
                  ? "缺货"
                  : "Empty"
              : (z ? "现有 " : "Own ") + g.hand[i];
          const adjust = (step: number) =>
            set(values.map((x, j) => (j === i ? Math.max(0, x + step * unit) : x)));
          const addLabel = (z ? "增加" : "Add ") + name;
          return (
            <div
              className={"order-counter" + (n ? " chosen" : "")}
              key={r}
              data-resource={r}
              data-side={side}
            >
              <button
                type="button"
                className="order-resource"
                disabled={blocked}
                onClick={() => adjust(1)}
                title={addLabel}
                aria-label={addLabel}
              >
                <CardArt face={r} />
                <b>{name}</b>
              </button>
              <div>
                <button
                  type="button"
                  aria-label={(z ? "减少" : "Remove ") + name}
                  disabled={!n}
                  onClick={() => adjust(-1)}
                >
                  <Minus />
                </button>
                <strong>{n}</strong>
                <button
                  type="button"
                  aria-label={addLabel + " × " + unit}
                  disabled={blocked}
                  onClick={() => adjust(1)}
                >
                  <Plus />
                </button>
              </div>
              <small>{hint}</small>
            </div>
          );
        })}
      </div>
    );
  };
  return (
    <Panel title={z ? "资源交易" : "Trade resources"} close={close} clock={g.clock} kind="order-form">
      <div className="order-modes">
        <button
          type="button"
          aria-pressed={bank}
          disabled={!g.canBank}
          onClick={() => {
            if (!bank) {
              reset();
              setBank(true);
            }
          }}
        >
          <Harbor />
          {z ? "银行与港口" : "Bank & ports"}
        </button>
        <button
          type="button"
          aria-pressed={!bank}
          disabled={!g.canOffer}
          onClick={() => {
            if (bank) {
              reset();
              setBank(false);
            }
          }}
        >
          <Players />
          {z ? "向玩家报价" : "Player offer"}
        </button>
      </div>
      <p>
        {bank
          ? z
            ? "按港口比例整组付出，每组可换 1 张。"
            : "One card per group at the displayed port rate."
          : z
            ? "全桌可见，选择一位接受报价的玩家成交。"
            : "Choose one accepting player to complete the trade."}
      </p>
      <h3>{z ? "我付出" : "I give"}</h3>
      {counters("give")}
      <h3>{z ? "我获得" : "I receive"}</h3>
      {counters("take")}
      <div className="order-actions">
        <button
          type="button"
          className="order-primary"
          disabled={!can}
          onClick={() => {
            close();
            onDeal({ kind: bank ? "bank" : "offer", give, take });
          }}
        >
          {bank
            ? (z ? "确认交换" : "Exchange") + " · " + sum(take) + " / " + credits
            : z
              ? "发送报价"
              : "Send offer"}
        </button>
        <button type="button" onClick={reset}>
          {z ? "清空" : "Reset"}
        </button>
      </div>
    </Panel>
  );
}
