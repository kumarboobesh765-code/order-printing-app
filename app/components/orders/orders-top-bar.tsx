import type { ReactNode } from "react";
import type { SelectionBarState } from "../../lib/orders-page";
import { SelectAllControl } from "./select-all-control";

// Orders top bar: one sticky bar that swaps in place at the same
// height, so the list never jumps. Nothing selected: tabs + search
// (passed as children). Something selected: select-all checkbox,
// "N selected", Clear, and the page's only Print button. There is
// no bottom print bar and no Change panel; Print opens the print
// dialog ("Print N orders") where templates/paper/options are
// chosen before anything is sent to the printer.

export function OrdersTopBar({
  bar,
  onSelectAllChange,
  onClear,
  onPrintClick,
  children,
}: {
  bar: SelectionBarState;
  onSelectAllChange: (checked: boolean) => void;
  onClear: () => void;
  /** Open the print dialog for the current selection. */
  onPrintClick: () => void;
  /** Tabs + search, shown while nothing is selected. */
  children: ReactNode;
}) {
  return (
    <div className="orders-top-bar">
      {bar.mode === "tabs" ? (
        children
      ) : (
        <div className="orders-selection-bar">
          <SelectAllControl bar={bar} onChange={onSelectAllChange} />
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
      )}
    </div>
  );
}
