// Pure logic for the simplified Orders page (tabs, printed status,
// selection, payment badge, setup summary). Kept free of Shopify/DB
// imports so smoke tests can cover it directly.

export type OrdersTab = "to_print" | "cod" | "printed" | "all";

export const ORDERS_TABS: Array<{ value: OrdersTab; label: string }> = [
  { value: "to_print", label: "To print" },
  { value: "cod", label: "COD to print" },
  { value: "printed", label: "Printed" },
  { value: "all", label: "All" },
];

export function parseOrdersTab(value: string | null): OrdersTab {
  return ORDERS_TABS.some((t) => t.value === value)
    ? (value as OrdersTab)
    : "to_print";
}

/** Empty-state heading per tab (exact copy, no emoji). */
export function ordersEmptyHeading(tab: OrdersTab, search: string): string {
  if (search) return "No orders match";
  switch (tab) {
    case "to_print":
      return "All caught up. New orders will appear here.";
    case "cod":
      return "No COD orders to print.";
    case "printed":
      return "No printed orders yet.";
    case "all":
      return "No orders yet.";
  }
}

export interface PrintedStatusRow {
  orderId: string;
  /** PrintJob.status: printed | reprint | exported */
  status?: string;
  isReprint?: boolean;
}

/** Orders that count as printed: a normal (non-reprint) print job, or
 *  a completed auto-print job. ZIP exports and reprints alone do not
 *  count. */
export function computePrintedOrderIds(
  printItems: PrintedStatusRow[],
  autoPrintJobs: Array<{ orderId: string; status: string }>,
): Set<string> {
  const printed = new Set<string>();
  for (const item of printItems) {
    if (item.isReprint) continue;
    if (item.status && item.status !== "printed") continue;
    printed.add(item.orderId);
  }
  for (const job of autoPrintJobs) {
    if (job.status === "done") printed.add(job.orderId);
  }
  return printed;
}

export interface TabOrder {
  id: string;
  isCod: boolean;
  fulfilmentStatus: string;
}

export function isToPrintStatus(fulfilmentStatus: string): boolean {
  const s = fulfilmentStatus.toUpperCase();
  return s === "UNFULFILLED" || s.includes("PARTIAL");
}

export function orderMatchesTab(
  order: TabOrder,
  tab: OrdersTab,
  printedIds: Set<string>,
): boolean {
  switch (tab) {
    case "to_print":
      return isToPrintStatus(order.fulfilmentStatus) && !printedIds.has(order.id);
    case "cod":
      return (
        order.isCod &&
        isToPrintStatus(order.fulfilmentStatus) &&
        !printedIds.has(order.id)
      );
    case "printed":
      return printedIds.has(order.id);
    case "all":
      return true;
  }
}

export function filterOrdersByTab<T extends TabOrder>(
  orders: T[],
  tab: OrdersTab,
  printedIds: Set<string>,
): T[] {
  return orders.filter((o) => orderMatchesTab(o, tab, printedIds));
}

/** Selection never survives a tab/search change, so hidden orders
 *  are never printed by accident. */
export function selectionAfterListChange(): Set<string> {
  return new Set();
}

export function selectAllShown(
  shownIds: string[],
  limit: number,
): { selected: Set<string>; capped: boolean } {
  return {
    selected: new Set(shownIds.slice(0, limit)),
    capped: shownIds.length > limit,
  };
}

export function toggleSelection(
  selected: Set<string>,
  id: string,
  limit: number,
): Set<string> {
  const next = new Set(selected);
  if (next.has(id)) next.delete(id);
  else if (next.size < limit) next.add(id);
  return next;
}

export interface PaymentBadge {
  label: string;
  tone: "success" | "warning" | "neutral" | "caution";
}

/** One payment badge per row: Paid, Collect COD <amount>, Refunded,
 *  or the plain payment status. */
export function paymentBadge(order: {
  isCod: boolean;
  codAmount: string | null;
  financialStatus: string;
  refundCount: number;
  formatAmount: (amount: string) => string;
}): PaymentBadge {
  if (order.refundCount > 0 || order.financialStatus.toUpperCase() === "REFUNDED") {
    return { label: "Refunded", tone: "neutral" };
  }
  if (order.isCod) {
    return {
      label: order.codAmount
        ? `Collect COD ${order.formatAmount(order.codAmount)}`
        : "Collect COD",
      tone: "warning",
    };
  }
  if (order.financialStatus.toUpperCase() === "PAID") {
    return { label: "Paid", tone: "success" };
  }
  const words = order.financialStatus.toLowerCase().replace(/_/g, " ");
  return {
    label: words.charAt(0).toUpperCase() + words.slice(1),
    tone: "caution",
  };
}

const DOCUMENT_LABELS: Record<string, string> = {
  pick_list: "Pick list",
  packing_slip: "Packing slip",
  invoice: "Invoice",
  credit_note: "Credit note",
};

/** "Packing slip + invoice · A4" */
export function setupSummary(
  documents: string[],
  paperLabelText: string,
): string {
  const docs = documents
    .map((d) => DOCUMENT_LABELS[d] ?? d)
    .join(" + ");
  return docs ? `${docs} · ${paperLabelText}` : paperLabelText;
}

export interface PrintSetup {
  documents: string[];
  paperSize: string;
  sortBy: string;
  pickListMode: string;
  byFulfilment: boolean;
}

/** Last setup remembered on this device; invalid data falls back. */
export function parseStoredSetup(
  raw: string | null,
  fallback: PrintSetup,
): PrintSetup {
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw) as Partial<PrintSetup>;
    if (!Array.isArray(parsed.documents) || parsed.documents.length === 0) {
      return fallback;
    }
    return {
      documents: parsed.documents.filter((d) => typeof d === "string"),
      paperSize: typeof parsed.paperSize === "string" ? parsed.paperSize : fallback.paperSize,
      sortBy: typeof parsed.sortBy === "string" ? parsed.sortBy : fallback.sortBy,
      pickListMode:
        typeof parsed.pickListMode === "string" ? parsed.pickListMode : fallback.pickListMode,
      byFulfilment: Boolean(parsed.byFulfilment),
    };
  } catch {
    return fallback;
  }
}
