// Standalone overlay, applied by Vite to the existing ZoomableBoard module.
// Touch poses live outside React so room renders do not interrupt the fingers.
export const mobileBoard =
  typeof PointerEvent !== "undefined" &&
  (navigator.maxTouchPoints > 0 || matchMedia("(pointer: coarse)").matches);
function MobileBoard({
  children,
  blocked,
  tiles,
}: {
  children: React.ReactNode;
  blocked: boolean;
  tiles: GameState["tiles"];
}) {
  const view = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const lens = useRef<ReturnType<typeof mountCamera> | null>(null);
  const { isZh } = useLocale();
  const fixedTiles = useRef(tiles);
  useLayoutEffect(() => {
    if (!view.current || !surface.current) return;
    const instance = mountCamera(view.current, surface.current, {
      world: {
        width: 1 / fitMobileBoard(fixedTiles.current, 1, 10000),
        height: 1 / fitMobileBoard(fixedTiles.current, 10000, 1),
      },
      max: 3,
      tools: view.current.parentElement?.querySelector(".mobile-camera"),
    });
    lens.current = instance;
    return () => {
      lens.current = null;
      instance.destroy();
    };
  }, []);
  return (
    <>
      <div className="camera-view" ref={view}>
        <div className="camera-plane" ref={surface} inert={blocked}>
          {children}
        </div>
      </div>
      <div className="board-zoom mobile-camera">
        <button
          type="button"
          aria-label={isZh ? "放大棋盘" : "Zoom in"}
          onClick={() => lens.current?.zoom(1.4)}
        >
          <AddRoundedIcon fontSize="small" />
        </button>
        <button
          type="button"
          aria-label={isZh ? "缩小棋盘" : "Zoom out"}
          onClick={() => lens.current?.zoom(1 / 1.4)}
        >
          <RemoveRoundedIcon fontSize="small" />
        </button>
        <button
          type="button"
          aria-label={isZh ? "还原棋盘" : "Reset zoom"}
          onClick={() => lens.current?.reset()}
        >
          <CenterFocusStrongRoundedIcon fontSize="small" />
        </button>
      </div>
    </>
  );
}
