import React from "react";
import {
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Button,
  Typography,
} from "@mui/material";

import { RESOURCE_COLORS, resourceName, useLocale } from "../i18n";
import CardArt from "./CardArt";
import type { ResourceCard } from "../utils/api.types";
import { RESOURCE_ORDER } from "../utils/resources";

import "./ResourceSelector.scss";

type SelectorOption = ResourceCard | ResourceCard[];

type ResourceSelectorProps = {
  open: boolean;
  onClose: () => void;
  onSelect: (option: SelectorOption) => void;
  options: SelectorOption[];
  mode: "monopoly" | "yearOfPlenty";
};

export default function ResourceSelector({
  open,
  onClose,
  options,
  onSelect,
  mode,
}: ResourceSelectorProps) {
  const { locale, isZh } = useLocale();
  const isSingleResourceOption = (
    option: SelectorOption,
  ): option is ResourceCard => !Array.isArray(option);

  const sortedOptions = React.useMemo(() => {
    if (mode === "monopoly") {
      return RESOURCE_ORDER;
    }

    const yearOfPlentyOptions = options.filter(
      (option): option is ResourceCard[] => Array.isArray(option),
    );
    const hasDoubleOptions = yearOfPlentyOptions.some(
      (option) => option.length === 2,
    );
    const filteredOptions = hasDoubleOptions
      ? yearOfPlentyOptions.filter((option) => option.length === 2)
      : yearOfPlentyOptions;

    return filteredOptions.sort((a: ResourceCard[], b: ResourceCard[]) => {
      if (a[0] !== b[0]) {
        return RESOURCE_ORDER.indexOf(a[0]) - RESOURCE_ORDER.indexOf(b[0]);
      }
      if (a.length === 2 && b.length === 2) {
        return RESOURCE_ORDER.indexOf(a[1]) - RESOURCE_ORDER.indexOf(b[1]);
      }
      return a.length === 1 ? 1 : -1;
    });
  }, [options, mode]);

  const getResourceSpan = (resource: ResourceCard) => (
    <span
      style={{
        color: RESOURCE_COLORS[resource],
        fontWeight: 700,
      }}
    >
      <CardArt face={resource} /> {resourceName(resource, locale)}
    </span>
  );

  const optionToResourceSpan = (option: SelectorOption) => {
    if (isSingleResourceOption(option)) {
      return getResourceSpan(option);
    }
    if (option.length === 1) {
      return (
        <>
          {getResourceSpan(option[0])}
          <span className="plus"> ×1</span>
        </>
      );
    }
    return (
      <>
        {getResourceSpan(option[0])}
        <span className="plus"> + </span>
        {getResourceSpan(option[1])}
      </>
    );
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      className="resource-selector"
      maxWidth="xs"
      fullWidth
    >
      <DialogTitle>
        {mode === "monopoly"
          ? isZh
            ? "选择要垄断的资源"
            : "Select Resource to Monopolize"
          : isZh
            ? "丰收年 · 选择领取资源"
            : "Select Resources for Year of Plenty"}
      </DialogTitle>
      <DialogContent>
        <div className="resource-grid">
          {sortedOptions.map((option, index) => (
            <Button
              key={index}
              variant="contained"
              className="resource-button"
              onClick={() => onSelect(option)}
              style={{
                background: "rgba(255, 255, 255, 0.06)",
                color: "#f4f1ea",
                border: "1px solid rgba(255,255,255,0.12)",
              }}
            >
              <Typography variant="body2">
                {optionToResourceSpan(option)}
              </Typography>
            </Button>
          ))}
        </div>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{isZh ? "取消" : "Cancel"}</Button>
      </DialogActions>
    </Dialog>
  );
}
