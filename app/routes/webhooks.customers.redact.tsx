import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { redactCustomerData } from "../lib/customer-redact.server";

// Mandatory compliance webhook (HMAC verified by
// authenticate.webhook): erase this customer's data. The erasure
// core lives in lib/customer-redact.server.ts (exact order-id /
// email matching, files before rows, idempotent); this route only
// authenticates, delegates, and returns 500 on failure so Shopify
// retries.
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic, payload } = await authenticate.webhook(request);
  console.log(`Received ${topic} webhook for ${shop}`);
  const body = payload as {
    customer?: {
      id?: number | string | null;
      email?: string | null;
      phone?: string | null;
    };
    orders_to_redact?: unknown;
  };
  try {
    await redactCustomerData({
      shopDomain: shop,
      customer: body.customer ?? {},
      ordersToRedact: body.orders_to_redact,
    });
    return new Response();
  } catch (error) {
    console.error(
      `customers/redact for ${shop} failed; returning 500 for Shopify retry:`,
      error instanceof Error ? error.message : "unknown error",
    );
    return new Response("Customer redaction failed", { status: 500 });
  }
};
