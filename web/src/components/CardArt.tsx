import type { Card } from "../utils/api.types";

export type CardFace = Card | "RESOURCE_BACK" | "DEVELOPMENT_BACK";

// The three editions share the same 4 × 3 atlas layout. Captions and
// quantities stay in the UI so they remain localized at every size.
const positions: Record<CardFace, number> = {
  WOOD: 0,
  BRICK: 1,
  SHEEP: 2,
  WHEAT: 3,
  ORE: 4,
  KNIGHT: 5,
  MONOPOLY: 6,
  YEAR_OF_PLENTY: 7,
  ROAD_BUILDING: 8,
  VICTORY_POINT: 9,
  RESOURCE_BACK: 10,
  DEVELOPMENT_BACK: 11,
};

export default function CardArt({ face }: { face: CardFace }) {
  const slot = positions[face];
  return (
    <span
      className="card-art"
      aria-hidden="true"
      data-face={face}
      style={{
        backgroundPosition: `${((slot % 4) / 3) * 100}% ${Math.floor(slot / 4) * 50}%`,
      }}
    />
  );
}
