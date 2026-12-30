// Build both clients in an overlay. Neither game's source tree is modified.
import fs from "node:fs";
import {
  cameraModule,
  classicZoom,
  installSea,
  seaZoom,
  roomInputGuard,
  pacedBoard,
} from "./mobile/apply.mjs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const here = path.dirname(fileURLToPath(import.meta.url));
const base = path.resolve(here, "..");
const root = path.resolve(base, "../web");
const app = path.resolve(base, "build/app");
const fromSea = path.resolve(base, "../sea/voyage/static");
const toSea = path.join(app, "voyage/static");
const { build } = await import(pathToFileURL(path.join(root, "node_modules/vite/dist/node/index.js")));
const common =
  '<link rel="stylesheet" href="/studio/ui.css"><script type="module" src="/studio/ui.js"></script>';
function once(src, before, after) {
  const n = src.indexOf(before);
  if (n < 0) throw new Error("Upstream changed: " + before.slice(0, 100));
  return src.slice(0, n) + after + src.slice(n + before.length);
}
function replaceBlock(src, start, end, content) {
  const i = src.indexOf(start),
    j = src.indexOf(end, i + start.length);
  if (i < 0 || j < 0) throw new Error("Missing " + start);
  return src.slice(0, i) + content + src.slice(j);
}
function transform(src, source) {
  if (source.replaceAll("\\", "/").split("?")[0].endsWith("/pages/ZoomableBoard.tsx"))
    return classicZoom(src, once);
  const id = source.replaceAll("\\", "/").split("?")[0];
  if (
    id.endsWith("/hooks/useRoom.ts") ||
    id.endsWith("/hooks/useRoomPlayback.ts") ||
    id.endsWith("/pages/GameScreen.tsx")
  )
    return pacedBoard(id, src, once);
  if (id.endsWith("/src/configuration.ts")) {
    return src.replace('import.meta.env.CTRON_API_URL || ""', '""');
  }
  if (id.endsWith("/components/StudioHeader.tsx")) {
    src = 'import { createElement } from "react";\n' + src;
    src = once(src, "⬡", '<img src="/studio/mark.svg" width="30" height="30" alt="" />');
    return once(
      src,
      '<div className="studio-header__center">{center}</div>',
      '<div className="studio-header__center">{center ?? (["/", "/rooms"].includes(window.location.pathname) ? createElement("studio-nav", { lang: isZh ? "zh" : "en" }) : null)}</div>',
    );
  }
  if (id.endsWith("/pages/HomePage.tsx")) {
    src = once(
      src,
      'onClick={() => navigate("/rooms")}',
      'onClick={() => window.dispatchEvent(new CustomEvent("studio-multiplayer", {detail:"/rooms"}))}',
    );
    src = replaceBlock(
      src,
      '<div className="hero-banner__eyebrow">',
      '<h1 className="logo hero-banner__title">',
      "",
    );
    src = once(src, '"卡坦岛集成工作台" : "Catan Studio"', '"经典对局" : "Classic game"');
    return once(
      src,
      "集成开局选点热力图、实时 4 人胜率条、受限玩家交易、多档强力 AI 与运气/决策赛后复盘。",
      "选择地图和对手，开始一局经典对战。你可以在对局中开启教练提示，赛后逐步复盘。",
    );
  }
  if (id.endsWith("/pages/RoomsPage.tsx")) {
    src = once(
      src,
      "const publicGuest = !!info?.public_url && !canHost();",
      "const publicGuest = info?.local === false;",
    );
    src = once(
      src,
      "if (pending || (joining && !validCode(code))) return;",
      'if (pending || (joining && !validCode(code))) return;\n    if(!joining && !info?.shared) { window.dispatchEvent(new CustomEvent("studio-multiplayer",{detail:"/rooms"})); return; }',
    );
    src = replaceBlock(
      src,
      "当前仅限本机。要邀请其他电脑",
      "</>",
      '当前仅限本机。开启局域网后，朋友可以通过同一 Wi-Fi 加入。异地好友请使用远程联机。" : "Enable LAN for friends on the same network, or choose remote play."}</p><button type="button" className="studio-action-btn is-primary" data-studio-connect>{isZh?"选择联机方式":"Connection settings"}</button>',
    );
    src = once(src, '? "创建并邀请好友"', '? info?.shared ? "创建并邀请好友" : "选择联机方式"');
    src = once(
      src,
      ': "Create and invite"}',
      ': info?.shared ? "Create and invite" : "Connection settings"}',
    );
    return src;
  }
  if (id.endsWith("/utils/rooms.ts")) {
    return once(src, "public_url?: string;", "public_url?: string;\n  share_port?: number;");
  }
  if (id.endsWith("/pages/RoomTable.tsx")) {
    src = roomInputGuard(src, once);
    src = once(
      src,
      "const link = url.toString();",
      "if(info?.share_port) url.port=String(info.share_port);\n  const link = url.toString();",
    );
    src = once(
      src,
      "info?.local && !info.addresses.length",
      "info?.local && !info.public_url && !info.addresses.length",
    );
    src = once(
      src,
      "仅本机可用。请用 -Lan 重新启动服务，再打开本房间邀请好友。",
      "仅本机可用。请先开启联机，再邀请好友。",
    );
    src = once(
      src,
      "Local only. Restart with -Lan and reopen this room to invite friends.",
      "Open connection settings to invite friends.",
    );
    return once(
      src,
      'Open connection settings to invite friends."}',
      'Open connection settings to invite friends."} <button type="button" data-studio-connect className="studio-action-btn">{isZh?"联机设置":"Network"}</button>',
    );
  }
}
const out = path.resolve(app, "classic/web");
await build({
  root,
  configFile: false,
  envDir: false,
  cacheDir: path.join(base, "build/vite-cache"),
  logLevel: "warn",
  esbuild: { jsx: "automatic" },
  build: {
    outDir: out,
    emptyOutDir: false,
    sourcemap: false,
    manifest: true,
    chunkSizeWarningLimit: 1300,
    rollupOptions: {
      onwarn(warn, report) {
        if (warn.code !== "MODULE_LEVEL_DIRECTIVE") report(warn);
      },
    },
  },
  plugins: [
    {
      name: "studio-lobby",
      enforce: "pre",
      transform,
      resolveId(id) {
        if (id === "virtual:studio-gesture") return cameraModule;
      },
    },
  ],
});
const idx = path.join(out, "index.html");
fs.writeFileSync(idx, once(fs.readFileSync(idx, "utf8"), "</head>", common + "</head>"));
for (const f of fs.readdirSync(fromSea)) {
  if (!/\.(css|html|js)$/.test(f) || f === "qr-code.js") continue;
  let s = fs
    .readFileSync(path.join(fromSea, f), "utf8")
    .replaceAll("/assets/", "/sea/assets/")
    .replaceAll("/api/", "/sea/api/");
  if (f === "index.html") s = once(s, "</head>", common + "</head>");
  if (f === "app.js") {
    s = once(s, 'history.replaceState(null, "", "/");', 'history.replaceState(null, "", "/sea/");');
    s = once(s, '"/room/" + r.code', '"/sea/room/" + r.code');
    s = once(s, "location.pathname.match(", "location.pathname.slice(4).match(");
    s = once(s, 'location.pathname.startsWith("/join/")', 'location.pathname.startsWith("/sea/join/")');
    s = once(
      s,
      'if (k === "mode") {',
      'if (k === "mode") { if (d.value==="friends" && u.info.network==="local") { window.dispatchEvent(new CustomEvent("studio-multiplayer",{detail:"/sea/"})); return; }',
    );
    s = once(
      s,
      'theme(safeGet("theme", "mucha"));',
      'try {theme(localStorage.getItem("catan-studio.board-theme")||safeGet("theme","mucha"))}catch{theme("mucha")}',
    );
    s = once(
      s,
      'safePut("theme", d.value);',
      'safePut("theme", d.value);try{ localStorage.setItem("catan-studio.board-theme",d.value) }catch{}',
    );
    s = once(
      s,
      "function render() {",
      'function render() { if(!u.room && u.mode!=="join") safePut("chart-config", JSON.stringify([u.scene,u.size,u.chart_key]));',
    );
    s = once(
      s,
      "u.info = info;",
      'u.info = info;\n    try {const [scene,size,key]=JSON.parse(safeGet("chart-config","[]"));if(Object.hasOwn(scenes,scene)&&Object.hasOwn(scales,size)&&(scene!=="SC_NEW" || (Number.isInteger(key)&&key>=0&&key<=999999999)))Object.assign(u,{scene,size,chart_key:scene==="SC_NEW"?key:null});}catch{}',
    );
  }
  if (f === "lobby.js") {
    s = once(s, 'return base + "/join/"', 'return base + "/sea/join/"');
    s = once(
      s,
      '<div class="top-center">${content}</div>',
      '<div class="top-center">${!game&&!u.room?\'<studio-nav lang="zh"></studio-nav>\':content}</div>',
    );
    s = once(s, '${game ? "" : `<span class="network', '${game || !u.room ? "" : `<span class="network');
    s = once(
      s,
      "<span>Catan Studio</span><strong>航海版</strong>",
      '<span>卡坦岛工作台</span>${game||u.room?"<strong>航海版</strong>":""}',
    );
    s = once(s, "需要切换启动方式", "开启好友联机");
    s = once(
      s,
      "同一网络双击 start_multiplayer.cmd，远程邀请双击 start_public.cmd 或 start_relay.cmd。使用新打开的房主窗口建房。",
      "在顶部选择局域网或远程联机，开启后即可邀请朋友。",
    );
  }
  fs.writeFileSync(path.join(toSea, f), seaZoom(f, s, once));
}
installSea(toSea);
console.log("Built classic and sea clients with common navigation");
