import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { handleAutomationWebhook } from "../lib/automation-webhook.server";

// order_partly_fulfilled: HMAC verified by authenticate.webhook; automation runs
// are saved first, answered quickly, processed in the background;
// duplicate deliveries create nothing twice.
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic, payload, webhookId, eventId, triggeredAt } =
    await authenticate.webhook(request);
  console.log(`Received ${topic} webhook for ${shop}`);
  return handleAutomationWebhook(shop, "order_partly_fulfilled", payload, {
    webhookId, eventId, triggeredAt,
  });
};
