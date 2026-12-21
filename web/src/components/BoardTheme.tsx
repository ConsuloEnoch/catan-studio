import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { Dialog, IconButton } from "@mui/material";
import PaletteRoundedIcon from "@mui/icons-material/PaletteRounded";
import CloseRoundedIcon from "@mui/icons-material/CloseRounded";

import { resourceName, useLocale } from "../i18n";
import Tile from "../pages/Tile";
import Node from "../pages/Node";
import Edge from "../pages/Edge";
import Robber from "../pages/Robber";
import type { PlacedTile, TileCoordinate } from "../utils/api.types";
import { fitBoard } from "../utils/boardLayout";
import { RESOURCE_ORDER } from "../utils/resources";
import CardArt from "./CardArt";
import "./BoardTheme.scss";

const editions = {
  mucha: { zh: "穆夏", en: "Mucha" },
  futurism: { zh: "未来主义", en: "Futurism" },
  minimal: { zh: "极简主义", en: "Minimalism" },
};
type Edition = keyof typeof editions;
const storageKey = "catan-studio.board-theme";

function loadEdition(): Edition {
  try {
    const value = localStorage.getItem(storageKey);
    if (value === "minimal" || value === "futurism" || value === "mucha")
      return value;
  } catch {
    // Private browsing can disable storage. Keep the current tab usable.
    const current = document.documentElement.dataset.boardTheme;
    if (current === "futurism" || current === "minimal") return current;
  }
  return "mucha";
}

// An illustration of the available pieces, isolated from any live game.
// Uses the same tile, port, number, road and building components as play.
const origin: TileCoordinate = [0, 0, 0];
const desert: TileCoordinate = [-1, 0, 1];
const sample: PlacedTile[] = [
  {
    coordinate: [0, 1, -1],
    tile: { id: 1, type: "RESOURCE_TILE", resource: "WOOD", number: 6 },
  },
  {
    coordinate: [1, 0, -1],
    tile: { id: 2, type: "RESOURCE_TILE", resource: "ORE", number: 9 },
  },
  {
    coordinate: [-1, 1, 0],
    tile: { id: 3, type: "RESOURCE_TILE", resource: "WHEAT", number: 8 },
  },
  {
    coordinate: origin,
    tile: { id: 4, type: "RESOURCE_TILE", resource: "SHEEP", number: 5 },
  },
  {
    coordinate: [1, -1, 0],
    tile: { id: 5, type: "RESOURCE_TILE", resource: "BRICK", number: 4 },
  },
  { coordinate: desert, tile: { id: 6, type: "DESERT" } },
  {
    coordinate: [0, -1, 1],
    tile: { id: 7, type: "RESOURCE_TILE", resource: "WOOD", number: 10 },
  },
  {
    coordinate: [-1, 2, -1],
    tile: { id: 8, type: "PORT", direction: "EAST", resource: null },
  },
  {
    coordinate: [1, -2, 1],
    tile: { id: 9, type: "PORT", direction: "WEST", resource: "WOOD" },
  },
];

function ThemeSample() {
  const { locale, isZh } = useLocale();
  const ref = useRef<HTMLDivElement>(null);
  const [[width, height], setBox] = useState([0, 0]);
  useLayoutEffect(() => {
    const el = ref.current!;
    const measure = () => setBox([el.clientWidth, el.clientHeight]);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const center: [number, number] = [width / 2, height / 2];
  const size = fitBoard(sample, width, height);
  const shared = { center, size, flashing: false };
  const piece = { ...shared, coordinate: origin, onClick: () => {} };
  return (
    <div className="theme-sample">
      <div
        ref={ref}
        className="board"
        style={{ "--tile-radius": size + "px" } as CSSProperties}
      >
        {size > 0 && (
          <>
            {sample.map((item) => (
              <Tile
                key={item.tile.type + item.coordinate}
                {...item}
                {...shared}
              />
            ))}
            <Edge {...piece} direction="SOUTHWEST" color="RED" />
            <Edge {...piece} direction="SOUTHEAST" color="BLUE" />
            <Node
              {...piece}
              building="SETTLEMENT"
              direction="SOUTHWEST"
              color="RED"
            />
            <Node
              {...piece}
              building="CITY"
              direction="SOUTHEAST"
              color="BLUE"
            />
            <Robber center={center} coordinate={desert} size={size} onDesert />
          </>
        )}
      </div>
      <div className="theme-sample__cards">
        {[...RESOURCE_ORDER, "KNIGHT" as const].map((face) => (
          <div className="theme-card" key={face}>
            <CardArt face={face} />
            <strong>
              {face === "KNIGHT"
                ? isZh
                  ? "骑士"
                  : "Knight"
                : resourceName(face, locale)}
            </strong>
          </div>
        ))}
      </div>
    </div>
  );
}

export default function BoardTheme() {
  const { locale, isZh } = useLocale();
  const [edition, setEdition] = useState(loadEdition);
  const [preview, setPreview] = useState<Edition | null>(null);
  const title = isZh ? "棋盘主题" : "Board theme";
  const close = () => setPreview(null);
  useLayoutEffect(() => {
    document.documentElement.dataset.boardTheme = edition;
  }, [edition]);
  const apply = () => {
    if (!preview) return;
    setEdition(preview);
    try {
      localStorage.setItem(storageKey, preview);
    } catch {
      // Session-only selection if localStorage is not accessible.
    }
    close();
  };
  return (
    <>
      <button
        type="button"
        className="studio-action-btn theme-trigger"
        aria-label={title}
        title={title}
        aria-haspopup="dialog"
        onClick={() => setPreview(edition)}
      >
        <PaletteRoundedIcon fontSize="small" />
        <span>{editions[edition][locale]}</span>
      </button>
      <Dialog
        open={preview !== null}
        onClose={close}
        maxWidth={false}
        aria-label={title}
        onKeyDown={(e) => {
          if (["ArrowLeft", "ArrowRight", " "].includes(e.key))
            e.stopPropagation();
        }}
        slotProps={{ paper: { className: "theme-dialog" } }}
      >
        <div className="theme-preview" data-board-theme={preview ?? edition}>
          <div className="theme-preview__controls">
            <div role="group" aria-label={title}>
              {(Object.keys(editions) as Edition[]).map((key) => (
                <button
                  type="button"
                  key={key}
                  onClick={() => setPreview(key)}
                  aria-pressed={(preview ?? edition) === key}
                >
                  {editions[key][locale]}
                </button>
              ))}
            </div>
            <IconButton
              onClick={close}
              aria-label={isZh ? "关闭预览" : "Close preview"}
            >
              <CloseRoundedIcon />
            </IconButton>
          </div>
          <ThemeSample />
        </div>
        <div className="theme-dialog__footer">
          <span>
            {isZh ? "局部预览 · 仅在本机生效" : "Sample · Only on this device"}
          </span>
          <button
            type="button"
            className="studio-action-btn is-primary"
            onClick={apply}
          >
            {isZh ? "应用主题" : "Apply theme"}
          </button>
        </div>
      </Dialog>
    </>
  );
}
