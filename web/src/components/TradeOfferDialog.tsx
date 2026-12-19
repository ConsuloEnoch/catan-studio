import { useEffect, useState } from "react";
import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
} from "@mui/material";

import { RESOURCE_COLORS, resourceName, useLocale } from "../i18n";
import type { ResourceCard } from "../utils/api.types";
import { RESOURCE_ORDER } from "../utils/resources";
import {
  emptyCounts,
  offerIsValid,
  type ResourceCounts,
} from "../utils/trade";

import "./TradeOfferDialog.scss";

function CounterRow({
  label,
  counts,
  limit,
  blocked,
  onChange,
}: {
  label: string;
  counts: ResourceCounts;
  limit?: ResourceCounts;
  blocked: ResourceCounts;
  onChange: (resource: ResourceCard, next: number) => void;
}) {
  const { locale, isZh } = useLocale();
  return (
    <div className="trade-column">
      <div className="trade-column__title">{label}</div>
      {RESOURCE_ORDER.map((resource) => {
        const count = counts[resource];
        const cap = limit?.[resource] ?? 4;
        const maxHint = limit ? `${limit[resource]}` : null;
        return (
          <div
            key={resource}
            className={`trade-row ${count > 0 ? "is-picked" : ""}`}
          >
            <div className="trade-row__res">
              <span
                className="trade-row__swatch"
                style={{ background: RESOURCE_COLORS[resource] }}
              />
              <span className="trade-row__name">
                {resourceName(resource, locale)}
              </span>
              {maxHint !== null && (
                <span className="trade-row__cap tabular-nums">
                  {isZh ? `持有 ${maxHint}` : `Have ${maxHint}`}
                </span>
              )}
            </div>
            <div className="trade-row__stepper">
              <button
                type="button"
                className="step-btn"
                disabled={count === 0}
                onClick={() => onChange(resource, count - 1)}
              >
                −
              </button>
              <span className="step-count tabular-nums">{count}</span>
              <button
                type="button"
                className="step-btn"
                disabled={count >= cap || blocked[resource] > 0}
                onClick={() => onChange(resource, count + 1)}
              >
                +
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}

export default function TradeOfferDialog({
  open,
  hand,
  onClose,
  onOffer,
}: {
  open: boolean;
  hand: ResourceCounts;
  onClose: () => void;
  onOffer: (giving: ResourceCounts, receiving: ResourceCounts) => void;
}) {
  const { isZh } = useLocale();
  const [giving, setGiving] = useState(emptyCounts);
  const [receiving, setReceiving] = useState(emptyCounts);

  useEffect(() => {
    if (open) {
      setGiving(emptyCounts());
      setReceiving(emptyCounts());
    }
  }, [open]);

  return (
    <Dialog open={open} onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle>
        {isZh ? "发起玩家间交易报价" : "Offer a Player Trade"}
      </DialogTitle>
      <DialogContent>
        <div className="trade-offer-grid">
          <CounterRow
            label={isZh ? "我给出" : "You Give"}
            counts={giving}
            limit={hand}
            blocked={receiving}
            onChange={(resource, next) =>
              setGiving({ ...giving, [resource]: next })
            }
          />
          <CounterRow
            label={isZh ? "我想要" : "You Want"}
            counts={receiving}
            blocked={giving}
            onChange={(resource, next) =>
              setReceiving({ ...receiving, [resource]: next })
            }
          />
        </div>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{isZh ? "取消" : "Cancel"}</Button>
        <Button
          variant="contained"
          color="primary"
          disabled={!offerIsValid(giving, receiving)}
          onClick={() => onOffer(giving, receiving)}
        >
          {isZh ? "发出报价" : "Send Offer"}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
