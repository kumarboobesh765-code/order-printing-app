// Plan usage rules (Phase 3 task 2): usage counts once per order
// per calendar month, reserved when a batch is prepared — not when
// the merchant answers "Did it print? Yes", and never again for a
// reprint/repeat of an order already counted that month. Pure
// helpers — smoke-tested directly, no server imports.

/** Calendar-month key (UTC, the server timezone): "2026-12". */
export function monthKeyForDate(date: Date): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  return `${year}-${month}`;
}

/**
 * Requested orders that are not already counted this month — the
 * only ones that add usage. Deduped, blanks dropped, order kept.
 */
export function newUsageOrderIds(
  alreadyCountedOrderIds: Iterable<string>,
  requestedOrderIds: Iterable<string>,
): string[] {
  const counted = new Set(alreadyCountedOrderIds);
  const fresh: string[] = [];
  for (const orderId of requestedOrderIds) {
    if (!orderId || counted.has(orderId)) continue;
    counted.add(orderId);
    fresh.push(orderId);
  }
  return fresh;
}

export interface UsageLimitDecision {
  allowed: boolean;
  /** Slots left before this batch; null = unlimited plan. */
  remaining: number | null;
}

/** Hard-stop decision based on NEW orders only. */
export function usageLimitDecision(
  limit: number | null,
  usedThisMonth: number,
  newOrders: number,
): UsageLimitDecision {
  if (limit === null) return { allowed: true, remaining: null };
  const remaining = Math.max(0, limit - usedThisMonth);
  return { allowed: newOrders <= remaining, remaining };
}
