import type { ActionFunctionArgs } from "react-router";
import { authenticate } from "../shopify.server";
import { parseComplianceOrderIds } from "../lib/privacy";
import { createCustomerDataExport } from "../lib/privacy.server";

// Mandatory compliance webhook (HMAC verified): a customer asked
// the merchant for their data. Compile everything stored about
// them (issued invoice/credit-note snapshots and rendered copies,
// generated files, email records, GST corrections, print/automation
// history, numbering) into a private-storage export the store
// owner downloads inside the app; Home shows a notice and the
// owner is emailed a notice when email sending is configured.
// Contents are never logged. On failure return 500 so Shopify
// retries instead of the request being silently dropped.
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic, payload } = await authenticate.webhook(request);
  const body = payload as {
    customer?: {
      id?: number | string | null;
      email?: string | null;
      phone?: string | null;
    };
    orders_requested?: unknown;
  };
  try {
    const result = await createCustomerDataExport({
      shopDomain: shop,
      customer: body.customer ?? {},
      orderIds: parseComplianceOrderIds(body.orders_requested),
    });
    console.log(
      `Received ${topic} webhook for ${shop}; export ` +
        `${result.exportId ? (result.reused ? "already ready" : "ready") : "not needed (no stored shop data)"}`,
    );
    return new Response();
  } catch (error) {
    console.error(
      `customers/data_request for ${shop} failed; returning 500 for Shopify retry:`,
      error instanceof Error ? error.message : "unknown error",
    );
    return new Response("Data request export failed", { status: 500 });
  }
};
