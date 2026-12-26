// Pure logic for the simplified Orders page (tabs, printed status,
// selection top bar, payment badge). Kept free of Shopify/DB
// imports so smoke tests can cover it directly.

import { isPaperSize } from "./types.ts";

export type OrdersTab = "all" | "to_print" | "cod" | "printed";

export const ORDERS_TABS: Array<{ value: OrdersTab; label: string }> = [
  { value: "all", label: "All" },
  { value: "to_print", label: "To print" },
  { value: "cod", label: "COD to print" },
  { value: "printed", label: "Printed" },
];

/** Orders opens on All: unfulfilled, fulfilled and printed orders,
 *  newest first (the queue query sorts CREATED_AT descending). */
export function parseOrdersTab(value: string | null): OrdersTab {
  return ORDERS_TABS.some((t) => t.value === value)
    ? (value as OrdersTab)
    : "all";
}

/** Orders load 50 at a time; "Load more" adds another page. */
export const ORDERS_PAGE_SIZE = 50;

/** Upper bound for the `show` count, so a hand-edited URL cannot ask
 *  the loader to fetch an unbounded list. */
export const MAX_ORDERS_SHOWN = 5000;

/** read_orders only reaches the last 60 days of orders (going further
 *  would need the read_all_orders permission, which we do not ask
 *  for), so the end of the list says so. */
export const ORDERS_RANGE_NOTE = "Showing orders from the last 60 days";

/** How many orders to show, from the `show` URL param: whole pages
 *  of ORDERS_PAGE_SIZE, at least one page. */
export function parseOrdersShownCount(value: string | null): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return ORDERS_PAGE_SIZE;
  const pages = Math.ceil(parsed / ORDERS_PAGE_SIZE);
  return Math.min(pages * ORDERS_PAGE_SIZE, MAX_ORDERS_SHOWN);
}

export function nextOrdersShownCount(current: number): number {
  return Math.min(current + ORDERS_PAGE_SIZE, MAX_ORDERS_SHOWN);
}

/** The loader fetches one order past the shown count; that extra
 *  order only tells us whether "Load more" should appear. */
export function pageOrders<T>(
  fetched: T[],
  shownCount: number,
): { orders: T[]; hasMore: boolean } {
  return {
    orders: fetched.slice(0, shownCount),
    hasMore: fetched.length > shownCount,
  };
}

/** Flag printed orders for the "Printed" badge (shown on All, where
 *  printed and unprinted orders sit side by side). */
export function withPrintedFlag<T extends { id: string }>(
  orders: T[],
  printedIds: Set<string>,
): Array<T & { isPrinted: boolean }> {
  return orders.map((order) => ({
    ...order,
    isPrinted: printedIds.has(order.id),
  }));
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

/** Selection never survives a tab/search/filter change, so hidden
 *  orders are never printed by accident. */
export function selectionAfterListChange(): Set<string> {
  return new Set();
}

/** "Load more" only grows the shown list, so the selection is kept —
 *  pruned to orders still shown, so nothing hidden stays selected. */
export function selectionKeptForShown(
  selected: Set<string>,
  shownIds: string[],
): Set<string> {
  const shown = new Set(shownIds);
  return new Set([...selected].filter((id) => shown.has(id)));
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

/** The Orders top bar swaps in place (same height, sticky): tabs +
 *  search while nothing is selected, selection actions once at
 *  least one order is ticked. There is no bottom print bar. */
export type OrdersTopBarMode = "tabs" | "selection";

export function ordersTopBarMode(selectedCount: number): OrdersTopBarMode {
  return selectedCount > 0 ? "selection" : "tabs";
}

export interface SelectionBarState {
  mode: OrdersTopBarMode;
  selectedCount: number;
  /** "1 selected" / "N selected" */
  label: string;
  /** How many shown orders select-all would tick (capped). */
  selectAllCount: number;
  /** More orders are shown than one batch may hold. */
  capped: boolean;
  /** Every order select-all would tick is already ticked. */
  allShownSelected: boolean;
  /** Some but not all: the select-all checkbox is indeterminate. */
  someShownSelected: boolean;
}

export function selectionBarState(
  shownIds: string[],
  selected: Set<string>,
  limit: number,
): SelectionBarState {
  const selectable = shownIds.slice(0, limit);
  const allShownSelected =
    selectable.length > 0 && selectable.every((id) => selected.has(id));
  return {
    mode: ordersTopBarMode(selected.size),
    selectedCount: selected.size,
    label: `${selected.size} selected`,
    selectAllCount: selectable.length,
    capped: shownIds.length > limit,
    allShownSelected,
    someShownSelected: selected.size > 0 && !allShownSelected,
  };
}

/** Top-bar select-all checkbox: ticking selects the shown orders up
 *  to the batch limit; unticking clears the selection (the bar
 *  swaps back to tabs + search), same as Clear. */
export function selectionAfterSelectAllToggle(
  checked: boolean,
  shownIds: string[],
  limit: number,
): Set<string> {
  return checked
    ? selectAllShown(shownIds, limit).selected
    : selectionAfterListChange();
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

export interface PrintSetup {
  /** Document types covered by templateIds (summary + presets). */
  documents: string[];
  /** Printable-template ids selected in the print dialog. */
  templateIds: string[];
  paperSize: string;
  sortBy: string;
  pickListMode: string;
  byFulfilment: boolean;
}

/** Minimal template shape the print dialog logic needs. */
export interface ShownTemplateRef {
  id: string;
  documentType: string;
}

/** Document types covered by a template selection, in the order the
 *  shown templates are grouped (Packing slip, Invoice, Pick list,
 *  Credit note). */
export function documentsForTemplateIds(
  shownTemplates: ShownTemplateRef[],
  templateIds: string[],
): string[] {
  const wanted = new Set(templateIds);
  const documents: string[] = [];
  for (const template of shownTemplates) {
    if (wanted.has(template.id) && !documents.includes(template.documentType)) {
      documents.push(template.documentType);
    }
  }
  return documents;
}

/**
 * Which templates the print dialog ticks when it opens: the last
 * setup used on this device wins, ignoring ids that are stale
 * (deleted) or turned off in Settings ("Show when printing" off, so
 * not in `shownTemplates`). When there is no usable last-used choice
 * — first print on this device, or every last-used template has
 * since been deleted/turned off — fall back to Settings' "Selected
 * by default" ids, likewise filtered to shown templates. Order
 * follows the shown-template grouping.
 */
export function initialTemplateIds(
  shownTemplates: ShownTemplateRef[],
  defaultSelectedIds: string[],
  lastUsedIds?: string[] | null,
): string[] {
  const shownIds = shownTemplates.map((t) => t.id);
  const usable = (ids: string[] | null | undefined): string[] => {
    const wanted = new Set(ids ?? []);
    return shownIds.filter((id) => wanted.has(id));
  };
  const lastUsed = usable(lastUsedIds);
  return lastUsed.length > 0 ? lastUsed : usable(defaultSelectedIds);
}

const SORT_VALUES = ["age", "courier", "cod", "sku"];
const PICK_LIST_VALUES = ["consolidated", "per_order"];

/**
 * Last setup remembered on this device; invalid data falls back.
 * When `shownTemplates` is given (the print dialog), the ticked
 * templates are the last-used ones still shown, else Settings'
 * "Selected by default" (see initialTemplateIds) — a template that
 * was deleted or turned off since the last print is never ticked.
 * Paper/sort/pick-list values that no longer exist fall back too.
 * Without `shownTemplates` the fallback templates are kept as-is.
 */
export function parseStoredSetup(
  raw: string | null,
  fallback: PrintSetup,
  shownTemplates?: ShownTemplateRef[],
): PrintSetup {
  const withTemplates = (templateIds: string[]): PrintSetup => ({
    ...fallback,
    templateIds,
    documents: shownTemplates
      ? documentsForTemplateIds(shownTemplates, templateIds)
      : fallback.documents,
  });
  if (!raw) {
    return shownTemplates
      ? withTemplates(
          initialTemplateIds(shownTemplates, fallback.templateIds, null),
        )
      : fallback;
  }
  try {
    const parsed = JSON.parse(raw) as Partial<PrintSetup>;
    const lastUsedIds = Array.isArray(parsed.templateIds)
      ? parsed.templateIds.filter(
          (id): id is string => typeof id === "string",
        )
      : null;
    const templateIds = shownTemplates
      ? initialTemplateIds(shownTemplates, fallback.templateIds, lastUsedIds)
      : fallback.templateIds;
    return {
      ...withTemplates(templateIds),
      paperSize:
        typeof parsed.paperSize === "string" && isPaperSize(parsed.paperSize)
          ? parsed.paperSize
          : fallback.paperSize,
      sortBy:
        typeof parsed.sortBy === "string" && SORT_VALUES.includes(parsed.sortBy)
          ? parsed.sortBy
          : fallback.sortBy,
      pickListMode:
        typeof parsed.pickListMode === "string" &&
        PICK_LIST_VALUES.includes(parsed.pickListMode)
          ? parsed.pickListMode
          : fallback.pickListMode,
      byFulfilment:
        typeof parsed.byFulfilment === "boolean"
          ? parsed.byFulfilment
          : fallback.byFulfilment,
    };
  } catch {
    return shownTemplates
      ? withTemplates(
          initialTemplateIds(shownTemplates, fallback.templateIds, null),
        )
      : fallback;
  }
}

/**
 * Server-side batch-size guard: a selection over the limit is
 * rejected whole with this message — never silently sliced to the
 * first 500 (the merchant would think every order printed).
 * `action` is the past-tense verb: "printed" / "exported" / "queued".
 */
export function batchSelectionError(
  count: number,
  max: number,
  action: string,
): string | null {
  if (count <= max) return null;
  return (
    `You selected ${count} orders. One batch can include at most ` +
    `${max} orders, so nothing was ${action}. ` +
    `Split the selection into batches of ${max} or fewer and try again.`
  );
}
