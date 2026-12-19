import React from "react";
import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Typography,
} from "@mui/material";

import { RESOURCE_COLORS, resourceName, useLocale } from "../i18n";
import type { ResourceCard } from "../utils/api.types";
import { RESOURCE_ORDER } from "../utils/resources";

import "./DiscardPlannerDialog.scss";

type DiscardResourceCounts = Partial<Record<ResourceCard, number>>;

type DiscardPlannerDialogProps = {
  open: boolean;
  onClose: () => void;
  onConfirm: (resources: ResourceCard[]) => void;
  remainingDiscardCount: number;
  discardResourceCounts: DiscardResourceCounts;
  submitting?: boolean;
};

export default function DiscardPlannerDialog({
  open,
  onClose,
  onConfirm,
  remainingDiscardCount,
  discardResourceCounts,
  submitting = false,
}: DiscardPlannerDialogProps) {
  const { locale, isZh } = useLocale();
  const [discardSelections, setDiscardSelections] = React.useState<
    ResourceCard[]
  >([]);

  React.useEffect(() => {
    if (!open) {
      setDiscardSelections([]);
    }
  }, [open]);

  const selectedCount = discardSelections.length;
  const selectedResourceCount = (resource: ResourceCard) =>
    discardSelections.filter((selection) => selection === resource).length;
  const canSelectResource = (resource: ResourceCard) => {
    const availableCount = discardResourceCounts[resource] ?? 0;
    return (
      selectedCount < remainingDiscardCount &&
      selectedResourceCount(resource) < availableCount
    );
  };
  const addDiscardSelection = (resource: ResourceCard) => {
    if (!canSelectResource(resource) || submitting) return;
    setDiscardSelections((current) => [...current, resource]);
  };
  const removeDiscardSelection = (resource: ResourceCard) => {
    setDiscardSelections((current) => {
      const index = current.lastIndexOf(resource);
      if (index === -1) return current;
      return [...current.slice(0, index), ...current.slice(index + 1)];
    });
  };
  const groupedDiscardSelections = RESOURCE_ORDER.map((resource) => ({
    resource,
    count: selectedResourceCount(resource),
  })).filter(({ count }) => count > 0);

  return (
    <Dialog
      open={open}
      onClose={submitting ? undefined : onClose}
      className="discard-planner"
      maxWidth="xs"
      fullWidth
    >
      <DialogTitle>
        {isZh ? "掷出 7 点 · 请选择弃牌" : "Select Your Discards"}
        <Typography variant="body2" sx={{ color: "text.secondary", mt: 0.5 }}>
          {isZh
            ? `已选择 ${selectedCount} / ${remainingDiscardCount} 张`
            : `${selectedCount} of ${remainingDiscardCount} selected`}
        </Typography>
      </DialogTitle>
      <DialogContent>
        <div className="discard-summary">
          {groupedDiscardSelections.length > 0 && (
            <div className="selected-discard-list">
              {groupedDiscardSelections.map(({ resource, count }) => (
                <Button
                  key={resource}
                  variant="outlined"
                  className="selected-discard-chip"
                  onClick={() => removeDiscardSelection(resource)}
                  disabled={submitting}
                >
                  {resourceName(resource, locale)} ×{count}
                </Button>
              ))}
            </div>
          )}
        </div>
        <div className="resource-grid">
          {RESOURCE_ORDER.filter(
            (resource) => discardResourceCounts[resource] != null,
          ).map((resource) => (
            <Button
              key={resource}
              variant="contained"
              className="resource-button"
              onClick={() => addDiscardSelection(resource)}
              disabled={submitting || !canSelectResource(resource)}
              style={{
                borderLeft: `4px solid ${RESOURCE_COLORS[resource]}`,
                background: "rgba(255, 255, 255, 0.06)",
                color: "#f4f1ea",
              }}
            >
              <Typography variant="body2">
                <strong>{resourceName(resource, locale)}</strong>
                <br />
                <span className="resource-meta tabular-nums">
                  {selectedResourceCount(resource)}/
                  {discardResourceCounts[resource]}
                </span>
              </Typography>
            </Button>
          ))}
        </div>
      </DialogContent>
      <DialogActions>
        <Button
          onClick={() => setDiscardSelections([])}
          disabled={submitting || selectedCount === 0}
        >
          {isZh ? "清空" : "Clear"}
        </Button>
        <Button onClick={onClose} disabled={submitting}>
          {isZh ? "取消" : "Cancel"}
        </Button>
        <Button
          variant="contained"
          color="primary"
          onClick={() => onConfirm(discardSelections)}
          disabled={submitting || selectedCount !== remainingDiscardCount}
        >
          {isZh ? "确认弃牌" : "Confirm"}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
