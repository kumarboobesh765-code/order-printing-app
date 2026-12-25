import type { QueueOrder } from "../../lib/orders.server";
import { paymentBadge, type SelectionBarState } from "../../lib/orders-page";
import { SelectAllControl } from "./select-all-control";
import { formatDate, formatMoney, statusLabel } from "../ui";

export const ORDERS_PAGE_CSS = `
.orders-top-bar{position:sticky;top:0;z-index:5;background:#fff;border-bottom:1px solid #e3e3e3;min-height:56px;box-sizing:border-box;padding:8px 4px;display:flex;flex-direction:column;justify-content:center;gap:8px}
.orders-tabs{display:flex;gap:8px;flex-wrap:nowrap;align-items:center;width:100%;min-width:0;overflow-x:auto}
.orders-tab{border:1px solid #c9cccf;background:#fff;border-radius:8px;padding:6px 12px;cursor:pointer;font:inherit;white-space:nowrap;flex:none}
.orders-tab[aria-pressed="true"]{background:#1a1a1a;color:#fff;border-color:#1a1a1a}
.orders-selection-bar{display:flex;gap:12px;align-items:center;width:100%;min-width:0}
.orders-selection-print{margin-left:auto;flex:none}
.orders-list{border:1px solid #e3e3e3;border-radius:12px;overflow:hidden;background:#fff}
.orders-head,.orders-row{display:grid;grid-template-columns:36px 110px 1fr 60px 100px 110px 150px;gap:12px;align-items:center;padding:10px 14px}
.orders-head{font-weight:600;color:#616161;border-bottom:1px solid #e3e3e3;font-size:13px}
.orders-select-all{display:inline-flex;align-items:center;gap:8px;cursor:pointer;font-weight:600;color:#1a1a1a;white-space:nowrap}
.orders-select-all input{width:18px;height:18px;flex:none;cursor:pointer;margin:0}
.orders-head .orders-select-all{grid-column:1/3}
.orders-row{border-bottom:1px solid #f0f0f0;cursor:pointer}
.orders-row:last-child{border-bottom:0}
.orders-row:hover{background:#f7f7f7}
.orders-row[data-selected="true"]{background:#f0f4ff}
.orders-sub{color:#616161;font-size:12px}
.orders-badges{display:flex;flex-wrap:wrap;gap:4px;align-items:center}
@media (max-width:640px){
 .orders-head{display:flex;align-items:center}
 .orders-head-col{display:none}
 .orders-row{grid-template-columns:32px 1fr auto;grid-template-areas:"check main total" "check sub payment";row-gap:2px;padding:10px 12px}
 .orders-cell-check{grid-area:check}.orders-cell-main{grid-area:main}.orders-cell-sub{grid-area:sub}
 .orders-cell-total{grid-area:total;text-align:right}.orders-cell-payment{grid-area:payment;text-align:right}
 .orders-badges{justify-content:flex-end}
 .orders-cell-items,.orders-cell-status{display:none}
}
`;

function smallText(order: QueueOrder): string {
  const parts = [formatDate(order.createdAt)];
  if (order.courier) parts.push(order.courier);
  const status = order.fulfilmentStatus.toUpperCase();
  if (status.includes("PARTIAL")) parts.push("Partly shipped");
  else if (status === "FULFILLED") parts.push("Shipped");
  return parts.join(" · ");
}

/** A queue row plus printed status from our own print history. */
export type OrdersListOrder = QueueOrder & { isPrinted?: boolean };

export function OrderList({
  orders,
  selected,
  onToggle,
  bar,
  onSelectAllChange,
}: {
  orders: OrdersListOrder[];
  selected: Set<string>;
  onToggle: (id: string) => void;
  /** Select-all state: the header checkbox is always visible, even
   *  before anything is selected. */
  bar: SelectionBarState;
  onSelectAllChange: (checked: boolean) => void;
}) {
  return (
    <div className="orders-list" role="table" aria-label="Orders">
      <div className="orders-head" role="row">
        <SelectAllControl bar={bar} onChange={onSelectAllChange} />
        <span className="orders-head-col">Customer</span>
        <span className="orders-head-col">Items</span>
        <span className="orders-head-col">Total</span>
        <span className="orders-head-col">Print status</span>
        <span className="orders-head-col">Payment</span>
      </div>
      {orders.map((order) => {
        const badge = paymentBadge({
          isCod: order.isCod,
          codAmount: order.codAmount,
          financialStatus: order.financialStatus,
          refundCount: order.refundCount,
          formatAmount: (a) => formatMoney(a, order.currency),
        });
        const isSelected = selected.has(order.id);
        return (
          <div
            key={order.id}
            className="orders-row"
            role="row"
            data-selected={isSelected}
            tabIndex={0}
            aria-selected={isSelected}
            onClick={() => onToggle(order.id)}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onToggle(order.id);
              }
            }}
          >
            <span className="orders-cell-check">
              <input
                type="checkbox"
                checked={isSelected}
                aria-label={`Select order ${order.name}`}
                onClick={(e) => e.stopPropagation()}
                onChange={() => onToggle(order.id)}
                style={{ width: 18, height: 18 }}
              />
            </span>
            <span className="orders-cell-main">
              <strong>{order.name}</strong>
            </span>
            <span className="orders-cell-sub">
              {order.customerName ?? "—"}
              <span className="orders-sub" style={{ display: "block" }}>
                {smallText(order)}
              </span>
              {order.fulfilmentStatus.toUpperCase() === "UNFULFILLED" &&
              order.fulfilmentCount > 0
                ? ` · ${statusLabel(order.fulfilmentStatus)}`
                : ""}
            </span>
            <span className="orders-cell-items">{order.itemCount}</span>
            <span className="orders-cell-total">
              {formatMoney(order.total, order.currency)}
            </span>
            <span className="orders-cell-status">
              {order.isPrinted ? <s-badge tone="info">Printed</s-badge>
                : <span className="orders-sub">Not printed</span>}
            </span>
            <span className="orders-cell-payment">
              <span className="orders-badges">
                <s-badge tone={badge.tone}>{badge.label}</s-badge>
              </span>
            </span>
          </div>
        );
      })}
    </div>
  );
}
