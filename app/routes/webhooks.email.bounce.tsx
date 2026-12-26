import type { ActionFunctionArgs } from "react-router";
import { recordEmailBounce } from "../lib/email-messages.server";
import { verifyBounceWebhook } from "../lib/bounce-webhook.server";

// Resend bounce/complaint webhook. Set RESEND_WEBHOOK_SECRET and
// point Resend at /webhooks/email/bounce. Svix-style signature
// with a 5-minute freshness window (replays rejected). Without
// the secret, rejects all.
export const action = async ({ request }: ActionFunctionArgs) => {
  const secret = process.env.RESEND_WEBHOOK_SECRET;
  const body = await request.text();
  if (!secret) return new Response("Not configured", { status: 503 });
  const verdict = verifyBounceWebhook({
    secret,
    id: request.headers.get("svix-id") ?? "",
    timestamp: request.headers.get("svix-timestamp") ?? "",
    signature: request.headers.get("svix-signature") ?? "",
    body,
  });
  if (!verdict.ok) {
    console.warn(`[bounce] webhook rejected: ${verdict.reason}`);
    return new Response("Bad signature", { status: 401 });
  }
  let event: { type?: string; data?: { email_id?: string } };
  try {
    event = JSON.parse(body) as typeof event;
  } catch {
    return new Response("Bad payload", { status: 400 });
  }
  if (event.type === "email.bounced" || event.type === "email.complained") {
    await recordEmailBounce(event.data?.email_id ?? "",
      event.type.replace("email.", ""));
  }
  return new Response();
};
