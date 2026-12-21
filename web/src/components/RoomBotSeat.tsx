import { useState } from "react";
import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
} from "@mui/material";
import { botMeta, colorName, SEAT_COLORS, useLocale } from "../i18n";
import type { Color } from "../utils/api.types";
import type { PlayerSpec } from "../utils/apiClient";
import type { Room } from "../utils/rooms";
import PlayerSetup from "./PlayerSetup";
import "./RoomBotSeat.scss";

export type ConfigureSeat = (
  color: Color,
  spec: PlayerSpec | null,
) => Promise<void>;

function BotEditor({
  room,
  color,
  index,
  disabled,
  apply,
  close,
}: {
  room: Room;
  color: Color;
  index: number;
  disabled: boolean;
  apply: ConfigureSeat;
  close: () => void;
}) {
  const { isZh, locale } = useLocale();
  const options = room.bot_options!;
  const current = room.bots?.[color];
  const [player, setPlayer] = useState<PlayerSpec>(
    current ?? { key: "F", params: {} },
  );
  const entry = options.players.find((p) => p.key === player.key);
  const coach = player.key === "COACH_MODEL" || player.key === "COACH_SEARCH";
  const invalid =
    !entry ||
    (!!player.params.gnn && !options.gnn_available) ||
    entry.params.some((p) => {
      const v =
        player.params[p.name] === undefined ? p.default : player.params[p.name];
      if (v === null) return p.default !== null;
      if (p.type !== "int" && p.type !== "float") return false;
      return (
        typeof v !== "number" ||
        !Number.isFinite(v) ||
        (p.type === "int" && !Number.isInteger(v)) ||
        (p.min !== undefined && v < p.min) ||
        (p.max !== undefined && v > p.max)
      );
    });
  const save = async (spec: PlayerSpec | null) => {
    await apply(color, spec);
    close();
  };
  return (
    <Dialog
      className="room-bot-dialog"
      fullWidth
      maxWidth="sm"
      open
      onClose={close}
    >
      <DialogTitle>
        {colorName(color, locale)} ·{" "}
        {isZh ? "AI 难度与模型" : "Bot difficulty & model"}
      </DialogTitle>
      <DialogContent>
        <PlayerSetup
          color={color}
          index={index}
          player={player}
          available={options.players}
          gnnAvailable={options.gnn_available}
          onPlayerChange={(key) => setPlayer({ key, params: {} })}
          onParamChange={(name, value) =>
            setPlayer((prev) => ({
              ...prev,
              params: { ...prev.params, [name]: value },
            }))
          }
        />
        <p>
          {isZh
            ? "保存后该席位留给 AI，其他真人仍可加入开放席位。"
            : "Saving reserves this seat for a bot. Friends can still join open seats."}
        </p>
        {coach && !options.trained && (
          <Alert severity="info">
            {isZh
              ? "大师和宗师使用四人模型。当前牌桌将使用与单机相同的启发式策略。"
              : "Master and Grandmaster use the single-player heuristic fallback at this table."}
          </Alert>
        )}
        {player.key === "G" && (
          <Alert severity="warning">
            {isZh
              ? "贪心推演会为每个候选行动模拟多局，等待时间可能较长。"
              : "Greedy Playouts simulates many games per choice and can be slow."}
          </Alert>
        )}
        {invalid && (
          <Alert severity="warning">
            {isZh
              ? "请检查参数范围和模型可用性。"
              : "Check the parameter ranges and model availability."}
          </Alert>
        )}
      </DialogContent>
      <DialogActions>
        {current && (
          <Button
            disabled={disabled}
            color="inherit"
            onClick={() => void save(null)}
          >
            {isZh ? "改为开放席位" : "Open to players"}
          </Button>
        )}
        <Button onClick={close}>{isZh ? "取消" : "Cancel"}</Button>
        <Button
          disabled={disabled || invalid}
          variant="contained"
          onClick={() => void save(player)}
        >
          {isZh ? "保存 AI" : "Save bot"}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

export default function RoomBotSeat({
  room,
  color,
  index,
  configure,
  disabled = false,
}: {
  room: Room;
  color: Color;
  index: number;
  configure?: ConfigureSeat;
  disabled?: boolean;
}) {
  const { locale, isZh } = useLocale();
  const [editing, setEditing] = useState(false);
  const bot = room.bots?.[color];
  const meta = botMeta(bot?.key ?? "F", "AI", locale);
  const full = !bot && Object.keys(room.bots ?? {}).length >= room.capacity - 2;
  const canEdit =
    room.viewer === "RED" && !room.state && !!room.bot_options && !!configure;
  const params = bot?.params;
  const notes = [colorName(color, locale)];
  if (!bot && !room.state)
    notes.push(isZh ? "空位默认补进阶 AI" : "Defaults to Value Function");
  if (params?.gnn) notes.push("GNN-S");
  if (
    (bot?.key === "COACH_MODEL" || bot?.key === "COACH_SEARCH") &&
    (room.capacity === 3 || room.bot_options?.trained === false)
  )
    notes.push(isZh ? "启发式策略" : "Heuristic fallback");
  if (typeof params?.depth === "number")
    notes.push(isZh ? `深度 ${params.depth}` : `Depth ${params.depth}`);
  if (params?.value_fn === "contender") notes.push("Contender");
  if (typeof params?.simulations === "number")
    notes.push(
      isZh
        ? `模拟 ${params.simulations} 次`
        : `${params.simulations} simulations`,
    );
  if (params?.know_resources)
    notes.push(isZh ? "知晓资源" : "Knows resource hands");
  return (
    <li>
      <span
        className="room-marker"
        style={{ background: SEAT_COLORS[color] }}
      />
      <div className="room-player">
        <strong>
          {bot || room.state
            ? `${meta.tier} · ${meta.label}`
            : isZh
              ? "等待加入"
              : "Open seat"}
        </strong>
        <small className="room-bot-notes">
          {notes.map((note) => (
            <span key={note}>{note}</span>
          ))}
        </small>
      </div>
      {canEdit && !full && (
        <button
          type="button"
          className="studio-action-btn room-bot-edit"
          disabled={disabled}
          aria-label={
            isZh
              ? `设置${colorName(color, locale)} AI`
              : `Configure ${colorName(color, locale)} bot`
          }
          onClick={() => setEditing(true)}
        >
          {bot ? (isZh ? "编辑 AI" : "Edit bot") : isZh ? "设为 AI" : "Add bot"}
        </button>
      )}
      {canEdit && !full && editing && (
        <BotEditor
          room={room}
          color={color}
          index={index}
          disabled={disabled}
          apply={configure}
          close={() => setEditing(false)}
        />
      )}
    </li>
  );
}
