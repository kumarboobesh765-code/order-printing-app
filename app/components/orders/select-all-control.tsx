import { useEffect, useRef } from "react";
import type { SelectionBarState } from "../../lib/orders-page";

/**
 * Always-visible "Select all (N)" checkbox with a text label, used
 * in the order list header (even when nothing is selected yet) and
 * in the selection top bar. Ticking selects the shown orders up to
 * the 500 limit; unticking when all are selected clears them. A
 * partial selection shows the indeterminate state. The native
 * checkbox keeps keyboard (Tab + Space) and screen-reader support.
 */
export function SelectAllControl({
  bar,
  onChange,
}: {
  bar: SelectionBarState;
  onChange: (checked: boolean) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = bar.someShownSelected;
  }, [bar.someShownSelected]);

  const label = `Select all (${bar.selectAllCount})`;
  return (
    <label className="orders-select-all">
      <input
        ref={ref}
        type="checkbox"
        checked={bar.allShownSelected}
        disabled={bar.selectAllCount === 0}
        aria-label={label}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span>{label}</span>
    </label>
  );
}
