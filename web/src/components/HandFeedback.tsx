import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { Card, GameState } from "../utils/api.types";
import type { Cue } from "./ActionFeedback";
import CardArt from "./CardArt";
import "./HandFeedback.scss";

type Change = {
  count: number;
  step: number;
  origin?: string;
  discard: boolean;
};
type Changes = Partial<Record<Card, Change>>;
const Highlights = createContext<Changes>({});
export const useHandChanges = () => useContext(Highlights);

// Quantities always come from the confirmed hand. Use the board only to locate
// a visual source, including on a zoomed or panned board.
function location(game: GameState, cue: Cue, card: Card) {
  switch (cue.action[1]) {
    case "ROLL": {
      const owned = Object.values(game.nodes).filter(
        (node) => node.color === cue.viewer,
      );
      const source = game.tiles.find(
        ({ tile, coordinate }) =>
          tile.type === "RESOURCE_TILE" &&
          tile.number === cue.total &&
          tile.resource === card &&
          String(coordinate) !== String(game.robber_coordinate) &&
          owned.some((node) =>
            game.adjacent_tiles[node.id]?.some(
              (t) => t.type === "RESOURCE_TILE" && t.id === tile.id,
            ),
          ),
      );
      return source && `.tile.rolled[data-coordinate="${source.coordinate}"]`;
    }
    case "BUILD_CITY":
    case "BUILD_ROAD":
    case "BUILD_SETTLEMENT":
      return ".fresh-build";
    case "MOVE_ROBBER":
      return ".tile.raided";
  }
}

export function HandFeedback({
  game,
  cue,
  children,
}: {
  game: GameState;
  cue: Cue | null;
  children: ReactNode;
}) {
  const [changes, setChanges] = useState<Changes>({});
  const timers = useRef(new Set<number>());
  useLayoutEffect(() => {
    const pending = timers.current;
    return () => {
      pending.forEach((id) => window.clearTimeout(id));
      pending.clear();
    };
  }, []);
  useLayoutEffect(() => {
    if (!cue?.comparable) {
      setChanges({});
      return;
    }
    const cards = Object.keys(cue.hand) as Card[];
    if (!cards.length) return;
    const discard = cue.action[1] === "DISCARD_RESOURCE";
    setChanges((previous) => {
      const next = { ...previous };
      for (const card of cards) {
        const last = previous[card];
        next[card] = {
          count: cue.hand[card]! + (discard && last?.discard ? last.count : 0),
          step: cue.index,
          origin: location(game, cue, card),
          discard,
        };
      }
      return next;
    });
    // A quick follow-up (e.g. ending the turn) must not erase a gain, and
    // an older timeout must not clear a second change to the same card.
    const timer = window.setTimeout(() => {
      timers.current.delete(timer);
      setChanges((current) => {
        const next = { ...current };
        for (const card of cards)
          if (next[card]?.step === cue.index) delete next[card];
        return next;
      });
    }, 1900);
    timers.current.add(timer);
  }, [cue, game]);

  return <Highlights.Provider value={changes}>{children}</Highlights.Provider>;
}

export function HandChange({ card, change }: { card: Card; change: Change }) {
  const flight = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const el = flight.current;
    const stage = el?.closest(".board-stage");
    if (!el || !stage || !change.origin) return;
    const board = stage
      .querySelector(".board-container")
      ?.getBoundingClientRect();
    const target = stage.querySelector(change.origin)?.getBoundingClientRect();
    if (!board || !target) return;
    const x = target.left + target.width / 2;
    const y = target.top + target.height / 2;
    if (x < board.left || x > board.right || y < board.top || y > board.bottom)
      return;
    const rect = el.parentElement!.getBoundingClientRect();
    el.style.setProperty("--travel-x", `${x - rect.left - rect.width / 2}px`);
    el.style.setProperty("--travel-y", `${y - rect.top - rect.height / 2}px`);
  }, [change]);
  return (
    <>
      <span ref={flight} className="card-travel" aria-hidden>
        <CardArt face={card} />
      </span>
      <b
        className={change.count > 0 ? "card-delta gain" : "card-delta loss"}
        aria-hidden
      >
        {change.count > 0 ? "+" + change.count : "−" + Math.abs(change.count)}
      </b>
    </>
  );
}
