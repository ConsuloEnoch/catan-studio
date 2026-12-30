// Patch the two read-only upstream releases only at compilation. Fail early on API drift.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const dir = path.dirname(fileURLToPath(import.meta.url));
const source = (file) => fs.readFileSync(path.join(dir, file), "utf8");
export const cameraModule = path.join(dir, "camera.js").replaceAll("\\", "/");
// While fingers move, the classic client's event log and revision cursor must
// advance immediately, but React only needs the last visual state at rest.
export function pacedBoard(id, src, once) {
  const lead = 'import {deferVisual, cancelVisual} from "virtual:studio-gesture";\n';
  src = src.replaceAll("\r\n", "\n");
  if (id.endsWith("/hooks/useRoom.ts")) {
    src = once(
      src,
      "        setRoom(next);\n        present(next, initial);",
      "        const publish = (caughtUp:boolean) => {\n" +
        "          if(!alive.current || revision.current!==next.revision) return;\n" +
        "          setRoom(next);present(next, initial||caughtUp);\n" +
        "        };\n" +
        "        if(!initial && next.state && deferVisual(revision,()=>publish(true))) return;\n" +
        "        cancelVisual(revision);publish(false);",
    );
    return lead + once(src, "alive.current = false;", "alive.current = false; cancelVisual(revision);");
  }
  if (id.endsWith("/hooks/useRoomPlayback.ts")) {
    src = once(
      src,
      "const clear = useCallback(() => {",
      "const clear = useCallback(() => { cancelVisual(timer);",
    );
    return (
      lead +
      once(
        src,
        "const advance = () => {",
        "const advance = () => { if(deferVisual(timer,skip)){timer.current=undefined;return;}",
      )
    );
  }
  if (id.endsWith("/pages/GameScreen.tsx")) {
    src = once(
      src,
      "if (botRequest.current?.gameId === gameId) {",
      "cancelVisual(botRequest);\n      if (botRequest.current?.gameId === gameId) {",
    );
    src = once(
      src,
      "setTimeout(() => {\n            if (\n              activeGameId.current !== gameId",
      "setTimeout(() => {\n            const display = () => {\n            if (\n              activeGameId.current !== gameId",
    );
    return (
      lead +
      once(
        src,
        "}, presentationDelay);",
        "}; if(!deferVisual(botRequest,display))display();\n          }, presentationDelay);",
      )
    );
  }
}
export function classicZoom(src, once) {
  src = src.replaceAll("\r\n", "\n");
  src = once(src, "type ZoomableBoardProps = {", "type ZoomableBoardProps = {\n  blocked?: boolean;");
  src = once(src, "function ZoomableBoard({", "function ZoomableBoard({\n  blocked=false,");
  const begin = src.indexOf("  return (\n    <TransformWrapper");
  const end = src.indexOf("    </TransformWrapper>", begin);
  const board = src.indexOf("            <Board", begin);
  const close = src.indexOf("\n          )}", board);
  const choice = src.indexOf("      <RobberChoice", close);
  if (!(begin > 0 && begin < board && board < close && close < choice && choice < end))
    throw Error("Check upstream ZoomableBoard structure");
  const overlay = src.slice(choice, end);
  const contents = src.slice(board, close);
  const wrapper = src.slice(
    src.indexOf("<TransformWrapper", begin),
    src.indexOf('<div className="board-container"', begin),
  );
  const intro = once(
    src.slice(0, begin),
    "function ZoomButtons()",
    source("ClassicBoard.tsx") + "\nfunction ZoomButtons()",
  );
  return [
    'import { mountCamera } from "virtual:studio-gesture";',
    'import { fitBoard as fitMobileBoard } from "../utils/boardLayout";',
    'import RemoveRoundedIcon from "@mui/icons-material/RemoveRounded";',
    intro,
    "  const contents = boxSize && (" + contents + ");",
    '  const scene = <><div className="board-container" ref={containerRef}>',
    "    {mobileBoard ? <MobileBoard key={gameState.game.id} blocked={blocked} tiles={gameState.tiles}>{contents}</MobileBoard> : <>",
    "      <TransformComponent>{contents}</TransformComponent>",
    "      {!replayMode && <ZoomButtons />}",
    "    </>}",
    "  </div>",
    overlay,
    "</>;",
    "  return mobileBoard ? scene : (" + wrapper + "{scene}</TransformWrapper>);",
    "}",
    "export default memo(ZoomableBoard);",
  ].join("\n");
}
export function roomInputGuard(src, once) {
  src = src.replaceAll("\r\n", "\n");
  src = once(
    src,
    'import ZoomableBoard from "./ZoomableBoard";',
    'import ZoomableBoard, { mobileBoard } from "./ZoomableBoard";',
  );
  src = once(
    src,
    '<div className="board-stage" inert={offline || busy}>',
    '<div className="board-stage" inert={!mobileBoard && (offline || busy)}>',
  );
  src = once(
    src,
    "<ZoomableBoard replayMode={false} />",
    '<ZoomableBoard replayMode={false} blocked={offline||busy} />\n<div style={{display:"contents"}} inert={offline||busy}>',
  );
  return once(
    src,
    "/>\n              </div>\n            </div>\n            <LeftDrawer",
    "/>\n              </div></div>\n            </div>\n            <LeftDrawer",
  );
}
export function seaZoom(f, s, once) {
  s = s.replaceAll("\r\n", "\n");
  if (f === "chart.js") {
    const remove = s.indexOf("export const camera = ");
    if (remove < 0) throw Error("Check old camera entry");
    s = s.slice(0, remove);
    s = once(
      s,
      "from = null, hint = null) {",
      "from = null, hint = null, split = false) {\n  const light=[];",
    );
    s = once(s, "const tile = sprite(", "if(lit)light.push(t);\n      const tile = sprite(");
    s = once(
      s,
      'class="land ${lit ? "produced" : ""}',
      'data-hex="${t}" class="land ${!split&&lit ? "produced" : ""}',
    );
    s = once(s, 'return `<svg class="map-svg"', 'const shell = `<svg class="map-svg"');
    s = once(
      s,
      "${water}${land}${ports}${raised}${pieces}${buildings}${markers}${actions}",
      '${split ? "" : water+land+ports+raised+pieces+buildings+markers+actions}',
    );
    s = once(
      s,
      "\n </svg>`;\n}",
      "\n </svg>`;\n  return split ? {shell,water,land,ports,raised,pieces,buildings,markers,actions,light} : shell;\n}",
    );
  }
  if (f === "table.js") {
    s = once(s, "import { boardSvg, mapTools }", "import { mapTools }");
    s = once(s, "${boardSvg(v.board, s, u.modePick, u.source, u.hint)}", '<div class="camera-plane"></div>');
  }
  if (f === "app.js") {
    s = once(
      s,
      "if (u.room?.state || u.review) {\n    reset();\n    render();",
      "if (u.room?.state || u.review) {\n    render();",
    );
    s = once(
      s,
      "  run(() => interaction(btn));",
      '  if (["zoom-in","zoom-out","recenter"].includes(btn.dataset.do)) {void hands(btn.dataset.do,btn.dataset);return;}\n  run(() => interaction(btn));',
    );
    s = once(s, "import { current, renderTable, prepare }", "import { current, prepare }");
    s = once(
      s,
      'import { reset, transform, gestures, zoom } from "./chart.js";',
      'import { reset, displayBoard, deferDuringDrag, disposeBoard, gestures, zoom } from "./viewport.js";',
    );
    s = once(s, "function render() {", "function render() {\n  if (deferDuringDrag(u,render)) return;");
    s = once(
      s,
      "app.innerHTML = u.review || u.room?.state ? renderTable(u) : u.room ? waiting(u) : homePage(u);",
      "if (u.review || u.room?.state) displayBoard(app,u);\n  else {disposeBoard();app.innerHTML=u.room?waiting(u):homePage(u);}",
    );
    s = once(s, "if (u.room?.state || u.review) transform();", "");
  }
  return s;
}
export function installSea(dirOut) {
  for (const name of ["camera.js", "viewport.js"]) fs.writeFileSync(path.join(dirOut, name), source(name));
}
