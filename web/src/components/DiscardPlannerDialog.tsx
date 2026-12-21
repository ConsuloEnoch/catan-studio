import { useEffect, useState } from "react";
import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
} from "@mui/material";

import { resourceName, useLocale } from "../i18n";
import CardArt from "./CardArt";
import type { DiscardPlan, ResourceCard } from "../utils/api.types";
import { RESOURCE_ORDER } from "../utils/resources";
import { DiscardAdvice } from "./CoachAdvice";

import "./DiscardPlannerDialog.scss";

type DiscardPlannerDialogProps = {
  open: boolean;
  onClose: () => void;
  onConfirm: (resources: ResourceCard[]) => void;
  remainingDiscardCount: number;
  discardResourceCounts: Partial<Record<ResourceCard, number>>;
  plan?: DiscardPlan | null;
  loadingPlan?: boolean;
  submitting?: boolean;
};

export default function DiscardPlannerDialog({
  open,
  onClose,
  onConfirm,
  remainingDiscardCount: required,
  discardResourceCounts: hand,
  plan,
  loadingPlan = false,
  submitting = false,
}: DiscardPlannerDialogProps) {
  const { locale, isZh } = useLocale();
  const [cards, setCards] = useState<ResourceCard[]>([]);
  useEffect(() => {
    if (!open) setCards([]);
  }, [open]);

  const legal = (drop: ResourceCard[]) =>
    drop.length === required &&
    drop.every((r) => RESOURCE_ORDER.includes(r)) &&
    RESOURCE_ORDER.every(
      (r) => drop.filter((c) => c === r).length <= (hand[r] ?? 0),
    );
  const advice =
    plan &&
    plan.required === required &&
    plan.options.length > 0 &&
    plan.options.every((option) => legal(option.discard))
      ? plan
      : null;
  const left = required - cards.length;
  const adjust = (resource: ResourceCard, delta: number) => {
    if (submitting) return;
    setCards((current) => {
      if (delta > 0) {
        if (
          current.length >= required ||
          current.filter((r) => r === resource).length >= (hand[resource] ?? 0)
        )
          return current;
        return [...current, resource];
      }
      const index = current.lastIndexOf(resource);
      return current.filter((_, i) => i !== index);
    });
  };

  return (
    <Dialog
      open={open}
      onClose={submitting ? undefined : onClose}
      className="discard-planner"
      maxWidth="xs"
      fullWidth
      aria-labelledby="discard-planner-title"
    >
      <DialogTitle id="discard-planner-title">
        <span>{isZh ? "掷出 7 点 · 请选择弃牌" : "Select your discards"}</span>
        <small aria-live="polite" className={left === 0 ? "is-complete" : ""}>
          {isZh
            ? `已选 ${cards.length} / ${required} 张`
            : `${cards.length} / ${required} selected`}
        </small>
      </DialogTitle>
      <DialogContent>
        {advice ? (
          <DiscardAdvice
            key={advice.state_index}
            plan={advice}
            onApply={setCards}
            disabled={submitting}
          />
        ) : (
          loadingPlan && (
            <p role="status">
              {isZh ? "教练正在比较弃牌组合…" : "Comparing discard plans…"}
            </p>
          )
        )}
        <div className="discard-columns">
          <span>{isZh ? "手牌" : "Hand"}</span>
          <span>{isZh ? "弃掉" : "Discard"}</span>
          <span>{isZh ? "保留" : "Keep"}</span>
        </div>
        {RESOURCE_ORDER.filter((r) => hand[r]).map((r) => {
          const available = hand[r] ?? 0;
          const selected = cards.filter((card) => card === r).length;
          const name = resourceName(r, locale);
          return (
            <div className="discard-columns discard-row" key={r}>
              <span className="discard-card-name">
                <CardArt face={r} />
                {name} ×{available}
              </span>
              <div className="discard-stepper">
                <button
                  type="button"
                  aria-label={
                    isZh ? `少弃 1 张${name}` : `Discard one less ${name}`
                  }
                  disabled={submitting || selected === 0}
                  onClick={() => adjust(r, -1)}
                >
                  −
                </button>
                <strong className={selected ? "is-selected" : ""}>
                  {selected}
                </strong>
                <button
                  type="button"
                  aria-label={
                    isZh ? `多弃 1 张${name}` : `Discard one more ${name}`
                  }
                  disabled={submitting || !left || selected >= available}
                  onClick={() => adjust(r, 1)}
                >
                  +
                </button>
              </div>
              <b>{available - selected}</b>
            </div>
          );
        })}
        <p className="discard-hint" aria-live="polite">
          {left
            ? isZh
              ? `还需选择 ${left} 张`
              : `Select ${left} more`
            : isZh
              ? "可以继续调整，确认后才会弃牌。"
              : "Adjust if needed. Only Confirm discards your cards."}
        </p>
      </DialogContent>
      <DialogActions>
        <Button
          onClick={() => setCards([])}
          disabled={submitting || !cards.length}
        >
          {isZh ? "清空" : "Clear"}
        </Button>
        <Button onClick={onClose} disabled={submitting}>
          {isZh ? "取消" : "Cancel"}
        </Button>
        <Button
          variant="contained"
          color="primary"
          onClick={() => onConfirm(cards)}
          disabled={submitting || !legal(cards)}
        >
          {isZh ? "确认弃牌" : "Confirm"}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
