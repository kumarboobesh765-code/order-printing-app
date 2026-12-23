import type { ActionFunctionArgs } from "react-router";
import { createHmac, timingSafeEqual } from "node:crypto";
import { recordEmailBounce } from "../lib/email-messages.server";

// Resend bounce/complaint webhook. Set RESEND_WEBHOOK_SECRET and
// point Resend at /webhooks/email/bounce. Svix-style signature:
// HMAC-SHA256(secret, "<id>.<timestamp>.<body>"), base64, header
// svix-signature "v1,<sig>". Without the secret, rejects all.
export const action = async ({ request }: ActionFunctionArgs) => {
  const secret = process.env.RESEND_WEBHOOK_SECRET;
  const body = await request.text();
  if (!secret) return new Response("Not configured", { status: 503 });
  const id = request.headers.get("svix-id") ?? "";
  const ts = request.headers.get("svix-timestamp") ?? "";
  const sigHeader = request.headers.get("svix-signature") ?? "";
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const expected = createHmac("sha256", key)
    .update(`${id}.${ts}.${body}`).digest("base64");
  const ok = sigHeader.split(" ").some((part) => {
    const sig = part.split(",")[1] ?? "";
    const a = Buffer.from(sig); const b = Buffer.from(expected);
    return a.length === b.length && timingSafeEqual(a, b);
  });
  if (!ok) return new Response("Bad signature", { status: 401 });
  const event = JSON.parse(body) as {
    type?: string; data?: { email_id?: string } };
  if (event.type === "email.bounced" || event.type === "email.complained") {
    await recordEmailBounce(event.data?.email_id ?? "",
      event.type.replace("email.", ""));
  }
  return new Response();
};
