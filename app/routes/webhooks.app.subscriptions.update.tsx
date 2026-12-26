import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import db from "../db.server";
import {
  parseAppSubscriptionWebhook,
  subscriptionWebhookDecision,
} from "../lib/billing";
import { clearBillingSyncCache } from "../lib/billing.server";

// app_subscriptions/update: a cancelled/declined/expired/frozen
// subscription ends paid access right away — the merchant does not
// have to open the app for a billing sync to notice. An ACTIVE
// update confirms the tier (upgrade/downgrade/replacement).
// Idempotent: redelivery recomputes the same stored plan.
export const action = async ({ request }: ActionFunctionArgs) => {
  const { payload, shop, topic } = await authenticate.webhook(request);
  const update = parseAppSubscriptionWebhook(payload);
  if (!update) {
    console.warn(`Received ${topic} webhook for ${shop} with no usable subscription`);
    return new Response();
  }
  // Two passes at most: if the stored subscription changed under us
  // (concurrent sync/webhook), re-read and re-decide once instead of
  // overwriting the newer state.
  for (let attempt = 0; attempt < 2; attempt++) {
    const row = await db.shop.findUnique({
      where: { shopDomain: shop },
      select: { id: true, planHandle: true, billingSubscriptionId: true },
    });
    if (!row) return new Response(); // not installed / already redacted
    const decision = subscriptionWebhookDecision(row, update);
    if (!decision) return new Response();
    const updated = await (db as unknown as {
      shop: { updateMany: (a: unknown) => Promise<{ count: number }> };
    }).shop.updateMany({
      where: {
        id: row.id,
        billingSubscriptionId: row.billingSubscriptionId,
      },
      data: {
        ...decision,
        // Webhook is a confirmation: clears any failure grace.
        billingConfirmedAt: new Date(),
        billingCheckFailedAt: null,
      },
    });
    if (updated.count > 0) {
      clearBillingSyncCache(row.id);
      console.log(
        `Received ${topic} webhook for ${shop}: ${update.status} -> plan ${decision.planHandle}`,
      );
      return new Response();
    }
  }
  console.warn(`Received ${topic} webhook for ${shop}: plan changed concurrently, left for next sync`);
  return new Response();
};
