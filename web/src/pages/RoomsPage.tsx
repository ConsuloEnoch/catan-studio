import { useEffect, useState, type FormEvent } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Alert, Button } from "@mui/material";
import GroupsRoundedIcon from "@mui/icons-material/GroupsRounded";
import LanOutlinedIcon from "@mui/icons-material/LanOutlined";
import ArrowForwardRoundedIcon from "@mui/icons-material/ArrowForwardRounded";
import StudioHeader from "../components/StudioHeader";
import { useLocale } from "../i18n";
import {
  canHost,
  captureHostKey,
  enterRoom,
  hasSeat,
  nicknameKey,
  recentRooms,
  roomInfo,
  roomErrorCode,
  roomMessage,
  validCode,
  type RoomInfo,
} from "../utils/rooms";
import RoomTable from "./RoomTable";
import "./RoomsPage.scss";

export default function RoomsPage() {
  const { gameId } = useParams();
  const code = gameId?.toUpperCase() ?? "";
  const [info, setInfo] = useState<RoomInfo | null>(null);
  const [connected, setConnected] = useState(() => hasSeat(code));

  useEffect(() => {
    captureHostKey();
    let current = true;
    let timer: number;
    const loadInfo = async () => {
      try {
        const data = await roomInfo();
        if (current) setInfo(data);
      } catch {
        if (current) timer = window.setTimeout(loadInfo, 3000);
      }
    };
    void loadInfo();
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, []);

  if (connected) return <RoomTable key={code} code={code} info={info} />;
  return (
    <Entry info={info} invitation={code} onJoined={() => setConnected(true)} />
  );
}

function Entry({
  info,
  invitation,
  onJoined,
}: {
  info: RoomInfo | null;
  invitation: string;
  onJoined: () => void;
}) {
  const navigate = useNavigate();
  const { isZh } = useLocale();
  const [mode, setJoining] = useState<boolean | null>(null);
  const publicGuest = !!info?.public_url && !canHost();
  const joining =
    publicGuest ||
    (mode ?? (!!invitation || (info?.local === false && !info.public_url)));
  const [code, setCode] = useState(invitation);
  const [name, setName] = useState(
    () => localStorage.getItem(nicknameKey) ?? "",
  );
  const [capacity, setCapacity] = useState(4);
  const [vps, setVps] = useState(10);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const recent = recentRooms();
  const rejoin = joining && hasSeat(code);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (pending || (joining && !validCode(code))) return;
    setPending(true);
    setError("");
    try {
      const next = rejoin
        ? code
        : await enterRoom(name.trim(), joining ? { code } : { capacity, vps });
      if (next === invitation) onJoined();
      else navigate("/rooms/" + next);
    } catch (err) {
      setError(roomErrorCode(err));
      setPending(false);
    }
  }

  return (
    <div className="home-page rooms-page">
      <StudioHeader
        showBackHome={!!invitation || !!info?.local}
        homePath={invitation || !info?.local ? "/rooms" : "/"}
      />
      <main className="rooms-wrap">
        <header className="rooms-title">
          <GroupsRoundedIcon />
          <h1>
            {info?.public_url
              ? isZh
                ? "公网联机"
                : "Online multiplayer"
              : isZh
                ? "多人联机"
                : "Multiplayer"}
          </h1>
          <p>
            {isZh
              ? "2–4 位好友同桌对战，空位可由 AI 补齐。"
              : "Play with 2–4 friends. Bots can fill open seats."}
          </p>
        </header>
        <div className="rooms-grid">
          <form className="studio-card room-form" onSubmit={submit}>
            {!publicGuest && (
              <div className="room-switch">
                {[false, true].map((join) => (
                  <button
                    key={String(join)}
                    type="button"
                    aria-pressed={joining === join}
                    onClick={() => {
                      setJoining(join);
                      setError("");
                    }}
                  >
                    {join
                      ? isZh
                        ? "加入房间"
                        : "Join room"
                      : isZh
                        ? "创建房间"
                        : "Create room"}
                  </button>
                ))}
              </div>
            )}
            {!rejoin && (
              <label className="room-field">
                {isZh ? "玩家昵称" : "Nickname"}
                <input
                  required
                  maxLength={16}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={
                    isZh ? "你在牌桌上的名字" : "Your name at the table"
                  }
                  autoComplete="nickname"
                />
              </label>
            )}
            {joining ? (
              <label className="room-field">
                {isZh ? "房间码" : "Room code"}
                <input
                  className="room-code"
                  value={code}
                  maxLength={8}
                  required
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={isZh ? "8 位房间码" : "8 characters"}
                  onChange={(e) =>
                    setCode(e.target.value.toUpperCase().replace(/\s/g, ""))
                  }
                />
                <small>
                  {isZh
                    ? "房间码仅在房主电脑提供的地址上有效。"
                    : "Codes work only at the host’s address."}
                </small>
              </label>
            ) : (
              <div className="room-rules">
                <label className="room-field">
                  {isZh ? "牌桌人数" : "Table size"}
                  <select
                    value={capacity}
                    onChange={(e) => setCapacity(Number(e.target.value))}
                  >
                    {[3, 4].map((n) => (
                      <option key={n} value={n}>
                        {n}
                        {isZh ? " 人" : " seats"}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="room-field">
                  {isZh ? "获胜点数" : "Points to win"}
                  <select
                    value={vps}
                    onChange={(e) => setVps(Number(e.target.value))}
                  >
                    {Array.from({ length: 18 }, (_, i) => i + 3).map((n) => (
                      <option key={n}>{n}</option>
                    ))}
                  </select>
                </label>
              </div>
            )}
            {error && (
              <Alert severity="error">{roomMessage(error, isZh)}</Alert>
            )}
            <Button
              size="large"
              variant="contained"
              type="submit"
              endIcon={<ArrowForwardRoundedIcon />}
              disabled={
                pending ||
                (!rejoin && !name.trim()) ||
                (joining && !validCode(code))
              }
            >
              {rejoin
                ? isZh
                  ? "重返牌桌"
                  : "Resume"
                : joining
                  ? isZh
                    ? "加入对局"
                    : "Join table"
                  : isZh
                    ? "创建并邀请好友"
                    : "Create and invite"}
            </Button>
          </form>
          <aside className="room-guide">
            <h2>
              <LanOutlinedIcon />
              {info?.public_url
                ? isZh
                  ? "通过 HTTPS 加入"
                  : "Join over HTTPS"
                : isZh
                  ? "连接到房主电脑"
                  : "Connect to the host"}
            </h2>
            {info?.public_url ? (
              <p>
                {isZh
                  ? "好友可在不同网络下打开邀请链接。只分享房间里的邀请链接，请勿转发房主专用链接。"
                  : "Friends can join from other networks. Share only the room invitation. Keep the host link private."}
              </p>
            ) : info?.local && !info.shared ? (
              <>
                <p>
                  {isZh
                    ? "当前仅限本机。要邀请其他电脑，请先关闭本机服务，再双击项目目录里的 start_multiplayer.cmd，或在 PowerShell 里运行"
                    : "This server is local only. Stop it and open start_multiplayer.cmd or run this in PowerShell."}
                </p>
                <code>.\start_studio.ps1 -Lan</code>
                <p>
                  {isZh
                    ? "跨网络对局可双击 start_public.cmd 启动临时公网房间。"
                    : "Open start_public.cmd for a temporary internet room."}
                </p>
              </>
            ) : (
              <p>
                {isZh
                  ? "房主保持工作台服务运行，好友在同一局域网或虚拟局域网内用浏览器打开邀请链接即可。"
                  : "Keep the host running. Friends on the same LAN or virtual LAN can open the invitation in a browser."}
              </p>
            )}
            <p>
              {isZh
                ? "已入座的玩家可用原浏览器、原地址重连。房主可以为全桌开启实时胜率，默认关闭。"
                : "Resume in the same browser at this address. The host can enable live win rates for everyone. They are off by default."}
            </p>
            {recent.length > 0 && (
              <div className="room-recent">
                <h3>{isZh ? "最近的房间" : "Recent rooms"}</h3>
                {recent.map((item) => (
                  <button
                    key={item}
                    type="button"
                    className="studio-action-btn"
                    onClick={() => navigate("/rooms/" + item)}
                  >
                    {item}
                  </button>
                ))}
              </div>
            )}
          </aside>
        </div>
      </main>
    </div>
  );
}
