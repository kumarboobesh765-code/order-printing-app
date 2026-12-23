// Shared automation webhook handler. HMAC is verified by
// authenticate.webhook in each route before this runs. Always
// returns 200 after enqueueing work: failures live on
// AutomationRun with Retry, Shopify redelivery is idempotent.
import { ensureShop } from "./settings.server";
import { enrichFacts, factsFromPayload, runAutomationsForEvent } from "./automations.server";
import { retryDueEmailMessages } from "./email-messages.server";
import { retryDueInvoiceEmails } from "./email.server";
import type { AutomationEvent } from "./automations";

export async function handleAutomationWebhook(
  shopDomain: string, event: AutomationEvent, payload: unknown,
): Promise<Response> {
  const facts = factsFromPayload(event, (payload ?? {}) as Record<string, unknown>);
  if (!facts) return new Response();
  const shop = await ensureShop(shopDomain);
  const enriched = await enrichFacts(shopDomain, facts);
  await runAutomationsForEvent(shop as never, event, enriched)
    .catch((e) => console.error(`automation ${event} failed for ${shopDomain}:`, e));
  // Drain older queued emails (legacy + Phase 5).
  await retryDueInvoiceEmails(shop.id).catch(() => undefined);
  await retryDueEmailMessages(shop.id).catch(() => undefined);
  return new Response();
}
