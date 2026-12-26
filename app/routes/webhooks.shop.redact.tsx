import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { clearWebhookEnsureCache } from "../lib/webhooks.server";
import { redactShop } from "../lib/shop-redact.server";

// Mandatory compliance webhook: erase all shop data.
// authenticate.webhook verifies HMAC. Stored files are deleted
// before DB rows; when a file deletion fails the failure is
// recorded (no customer data) for cron retry and this returns 500
// so Shopify retries too — DB rows are kept until files are gone.
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic } = await authenticate.webhook(request);
  console.log(`Received ${topic} webhook for ${shop}`);
  clearWebhookEnsureCache(shop);
  try {
    await redactShop(shop);
    return new Response();
  } catch (error) {
    console.error(
      `shop/redact for ${shop} incomplete; returning 500 for Shopify retry:`,
      error instanceof Error ? error.message : "unknown error",
    );
    return new Response("Shop redaction incomplete", { status: 500 });
  }
};
