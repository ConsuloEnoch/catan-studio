import { DecisionClock } from "@table/Clock";
import { Button, Dialog, DialogContent, DialogTitle } from "@mui/material";

import { colorName, SEAT_COLORS, useLocale } from "../i18n";
import type { Color, MoveRobberAction } from "../utils/api.types";

export default function RobberChoice({
  actions,
  onChoose,
  onClose,
}: {
  actions: MoveRobberAction[] | null;
  onChoose: (action: MoveRobberAction) => void;
  onClose: () => void;
}) {
  const { locale, isZh } = useLocale();
  return (
    <Dialog open={actions !== null} onClose={onClose} maxWidth="xs" fullWidth>
      <DialogTitle>
        {isZh ? "选择要抢劫的对手" : "Who do you rob?"}
        <DecisionClock />
      </DialogTitle>
      <DialogContent sx={{ display: "flex", flexWrap: "wrap", gap: 1 }}>
        {actions?.map((action) => {
          const victim = action[2][1];
          const label = victim ? colorName(victim, locale) : isZh ? "不抢劫任何人" : "Nobody";
          return (
            <Button
              key={victim ?? "none"}
              variant="outlined"
              color="primary"
              onClick={() => onChoose(action)}
              startIcon={
                victim ? (
                  <span
                    style={{
                      width: 10,
                      height: 10,
                      borderRadius: "50%",
                      background: SEAT_COLORS[victim as Color] ?? "#888",
                      display: "inline-block",
                    }}
                  />
                ) : undefined
              }
            >
              {label}
            </Button>
          );
        })}
      </DialogContent>
    </Dialog>
  );
}
