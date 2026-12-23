import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import db from "../db.server";

// Mandatory compliance webhook (HMAC verified). Customer PII held:
// a pending invoice-email recipient address (cleared on send/terminal
// failure) and issued invoice/credit-note snapshots for the
// customer's orders (scrubbed by customers/redact). Log counts so
// the merchant request can be answered from records.
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic, payload } = await authenticate.webhook(request);
  const body = payload as { customer?: { email?: string | null } };
  const email = body.customer?.email ?? null;
  let heldEmailJobs = 0;
  if (email) {
    heldEmailJobs = await db.invoiceEmailJob.count({
      where: { shop: { shopDomain: shop }, recipientEmail: email },
    });
  }
  console.log(
    `Received ${topic} webhook for ${shop}; pending email jobs held for customer: ${heldEmailJobs}`,
  );
  return new Response();
};
