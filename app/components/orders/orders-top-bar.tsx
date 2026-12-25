import type { ReactNode } from "react";
import type { SelectionBarState } from "../../lib/orders-page";

// Orders top bar: tabs + search always stay visible. When orders are
// selected, a selection row appears below them (count, Clear, Print).
// Select-all lives only in the list header — no duplicate here.

export function OrdersTopBar({
  bar,
  onClear,
  onPrintClick,
  children,
}: {
  bar: SelectionBarState;
  onSelectAllChange?: (checked: boolean) => void;
  onClear: () => void;
  onPrintClick: () => void;
  children: ReactNode;
}) {
  return (
    <div className="orders-top-bar">
      {children}
      {bar.mode !== "tabs" ? (
        <div className="orders-selection-bar">
          <s-text type="strong">{bar.label}</s-text>
          <s-button type="button" variant="tertiary" onClick={onClear}>
            Clear
          </s-button>
          <span className="orders-selection-print">
            <s-button
              type="button"
              variant="primary"
              accessibilityLabel={`Print ${bar.selectedCount} selected order${bar.selectedCount === 1 ? "" : "s"}`}
              onClick={onPrintClick}
            >
              Print
            </s-button>
          </span>
        </div>
      ) : null}
    </div>
  );
}
