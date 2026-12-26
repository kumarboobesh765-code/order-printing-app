// Missed-order reconciliation sweep (Phase 3 task 6), run from
// the protected cron endpoint: for every shop with active
// automation rules, look at recently updated orders and run each
// rule for event occurrences (created / paid / fulfilled / partly
// fulfilled / cancelled / refund) that happened after the rule was
// turned on — covering webhooks that were lost entirely.
//
// Idempotent twice over: occurrence ids and run idempotency keys
// match the webhook path, so a second sweep (or a late webhook)
// finds the finished run and creates nothing again; a failed or
// stuck run resumes its unfinished actions instead.
import db from "../db.server";
import { unauthenticated } from "../shopify.server";
import {
  ensureAutomations,
  runAutomationsForEvent,
} from "./automations.server";
import { fetchReconciliationOrders } from "./orders.server";
import { deriveOccurrences } from "./reconciliation";
import { retainInvoiceNumbersForCancelledOrder } from "./numbering.server";
import type { AutomationEvent } from "./automations";

export const RECONCILIATION_LOOKBACK_DAYS = 7;

interface ShopRow {
  id: string; shopDomain: string; planHandle: string;
  autoPrintEnabled: boolean; autoPrintDocuments: string;
  autoPrintPaperSize: string; autoPrintPayment: string;
  autoEmailInvoice: boolean; emailAttachPdf: boolean;
  uninstalledAt: Date | null;
}

// Narrow DB interface (stale generated client in the build VM).
const reconDb = db as unknown as {
  automation: {
    findMany: (args: unknown) => Promise<Array<{
      id: string; shopId: string; event: string; enabledAt: Date | null;
    }>>;
  };
  shop: {
    findMany: (args: unknown) => Promise<ShopRow[]>;
  };
};

export interface ReconciliationResult {
  shops: number;
  orders: number;
  occurrences: number;
  failures: number;
}

export async function reconcileMissedOrders(
  now: Date = new Date(),
): Promise<ReconciliationResult> {
  const result: ReconciliationResult = {
    shops: 0, orders: 0, occurrences: 0, failures: 0,
  };
  // Active rules only, with a known turn-on time.
  const activeRules = await reconDb.automation.findMany({
    where: { enabled: true, enabledAt: { not: null } },
    select: { id: true, shopId: true, event: true, enabledAt: true },
  });
  if (!activeRules.length) return result;
  const shopIds = [...new Set(activeRules.map((rule) => rule.shopId))];
  const shops = await reconDb.shop.findMany({
    where: { id: { in: shopIds }, uninstalledAt: null },
  });
  const lookbackStart = new Date(
    now.getTime() - RECONCILIATION_LOOKBACK_DAYS * 24 * 60 * 60 * 1000,
  );

  for (const shop of shops) {
    const rules = activeRules.filter((rule) => rule.shopId === shop.id);
    if (!rules.length) continue;
    try {
      // Seed/refresh rule rows so runAutomationsForEvent sees the
      // same enabledAt values the sweep derived from.
      await ensureAutomations(shop as never);
      const earliestEnabledAt = Math.min(
        ...rules.map((rule) => rule.enabledAt?.getTime() ?? now.getTime()),
      );
      const since = new Date(
        Math.max(lookbackStart.getTime(), earliestEnabledAt),
      );
      const { admin } = await unauthenticated.admin(shop.shopDomain);
      const orders = await fetchReconciliationOrders(
        admin,
        since.toISOString(),
      );
      result.shops++;
      result.orders += orders.length;
      for (const order of orders) {
        for (const rule of rules) {
          const occurrences = deriveOccurrences(
            order,
            rule.event as AutomationEvent,
            rule.enabledAt,
          );
          for (const occurrence of occurrences) {
            result.occurrences++;
            if (occurrence.event === "order_cancelled") {
              await retainInvoiceNumbersForCancelledOrder(
                shop.id,
                order.id,
                occurrence.eventAt,
              );
            }
            await runAutomationsForEvent(
              shop as never,
              occurrence.event,
              {
                orderId: order.id,
                orderName: order.name,
                refundId: occurrence.refundId,
                occurrenceId: occurrence.occurrenceId,
                email: order.email,
                financialStatus: order.financialStatus,
                isCod: order.isCod,
                country: order.country,
                tags: order.tags,
                total: order.total,
                shippingMethod: order.shippingMethod,
                locationId: "",
              },
              { onlyAutomationId: rule.id, eventAt: occurrence.eventAt },
            );
          }
        }
      }
    } catch (error) {
      result.failures++;
      console.error(
        `reconciliation failed for ${shop.shopDomain}:`,
        error instanceof Error ? error.message : "unknown error",
      );
    }
  }
  return result;
}
