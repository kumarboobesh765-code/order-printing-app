import { useEffect, useRef, type ReactNode } from "react";
import type { SelectionBarState } from "../../lib/orders-page";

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
  const selectAllRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = bar.someShownSelected;
    }
  }, [bar.someShownSelected, bar.mode]);

  return (
    <div className="orders-top-bar">
      {bar.mode === "tabs" ? (
        children
      ) : (
        <div className="orders-selection-bar">
          <input
            ref={selectAllRef}
            type="checkbox"
            checked={bar.allShownSelected}
            aria-label={`Select all shown (${bar.selectAllCount})`}
            onChange={(e) => onSelectAllChange(e.target.checked)}
            style={{ width: 18, height: 18, flex: "none" }}
          />
          <s-text type="strong">{bar.label}</s-text>
          <s-button type="button" variant="tertiary" onClick={onClear}>
            Clear
          </s-button>
          <span className="orders-selection-print">
            <s-button
              type="button"
              variant="primary"
              icon="print"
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
