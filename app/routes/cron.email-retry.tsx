import type { LoaderFunctionArgs } from "react-router";
import { retryDueInvoiceEmails } from "../lib/email.server";

// Cron-friendly retry trigger: point Render Cron (or any scheduler)
// at GET /cron/email-retry with header Authorization: Bearer
// $CRON_SECRET. Disabled (401) until CRON_SECRET is set in env.
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const secret = process.env.CRON_SECRET;
  const header = request.headers.get("authorization") ?? "";
  if (!secret || header !== `Bearer ${secret}`) {
    return new Response("Unauthorized", { status: 401 });
  }
  const sent = await retryDueInvoiceEmails(undefined, 50);
  return Response.json({ ok: true, sent });
};
