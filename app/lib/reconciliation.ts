// Missed-order reconciliation rules (Phase 3 task 6): derive the
// automation-event occurrences an order went through, so the cron
// sweep can run active rules for events whose webhook was lost
// (orders, payments, fulfilments, cancellations, refunds).
// Only occurrences strictly AFTER the rule was turned on count —
// turning a rule on never retroactively emails/prints old orders.
// Occurrence ids match the webhook path (fulfilment/refund id), so
// run idempotency keys collide with webhook runs and a second
// sweep (or a late webhook) creates nothing twice.
// Pure helpers — smoke-tested directly, no server imports.
import type { AutomationEvent } from "./automations.ts";

export interface ReconciliationOrderTimes {
  createdAt: string;
  /** Earliest successful sale/capture, or null when unknown. */
  paidAt: string | null;
  cancelledAt: string | null;
  fulfilmentStatus: string;
  fulfillments: Array<{ id: string; createdAt: string; status: string }>;
  refunds: Array<{ id: string; createdAt: string }>;
}

export interface DerivedOccurrence {
  event: AutomationEvent;
  eventAt: Date;
  occurrenceId: string;
  refundId: string | null;
}

const DEAD_FULFILMENT_STATUSES = new Set(["CANCELLED", "FAILURE", "ERROR"]);

function parseDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Occurrences of `event` for this order after `enabledAt`.
 * A null enabledAt (rule never turned on through a tracked path)
 * derives nothing: reconciliation must not guess.
 */
export function deriveOccurrences(
  order: ReconciliationOrderTimes,
  event: AutomationEvent,
  enabledAt: Date | null | undefined,
): DerivedOccurrence[] {
  if (!enabledAt) return [];
  const after = (date: Date | null): date is Date =>
    date !== null && date.getTime() > enabledAt.getTime();
  const occurrences: DerivedOccurrence[] = [];
  const push = (
    eventAt: Date | null,
    occurrenceId = "",
    refundId: string | null = null,
  ) => {
    if (after(eventAt)) {
      occurrences.push({ event, eventAt, occurrenceId, refundId });
    }
  };

  switch (event) {
    case "order_created":
      push(parseDate(order.createdAt));
      break;
    case "order_paid":
      push(parseDate(order.paidAt));
      break;
    case "order_cancelled":
      push(parseDate(order.cancelledAt));
      break;
    case "refund_created":
      for (const refund of order.refunds) {
        push(parseDate(refund.createdAt), refund.id, refund.id);
      }
      break;
    case "order_fulfilled":
    case "order_partly_fulfilled": {
      const live = order.fulfillments
        .filter((f) => !DEAD_FULFILMENT_STATUSES.has(f.status.toUpperCase()))
        .map((f) => ({ id: f.id, at: parseDate(f.createdAt) }))
        .filter((f): f is { id: string; at: Date } => f.at !== null)
        .sort((a, b) => a.at.getTime() - b.at.getTime());
      const status = order.fulfilmentStatus.toUpperCase();
      if (status === "FULFILLED" && live.length > 0) {
        // The latest fulfilment completed the order; every earlier
        // one left it partly fulfilled at the time.
        if (event === "order_fulfilled") {
          const last = live[live.length - 1];
          push(last.at, last.id);
        } else {
          for (const fulfilment of live.slice(0, -1)) {
            push(fulfilment.at, fulfilment.id);
          }
        }
      } else if (status === "PARTIALLY_FULFILLED" &&
          event === "order_partly_fulfilled") {
        for (const fulfilment of live) push(fulfilment.at, fulfilment.id);
      }
      break;
    }
  }
  return occurrences.sort((a, b) => a.eventAt.getTime() - b.eventAt.getTime());
}
