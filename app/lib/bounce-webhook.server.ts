// Resend bounce/complaint webhook verification (Svix-style):
// HMAC-SHA256(secret, "<id>.<timestamp>.<body>"), base64, header
// svix-signature "v1,<sig>". Freshness is enforced: timestamps
// more than 5 minutes from now (either direction) are rejected,
// so a captured delivery cannot be replayed later.
import { createHmac, timingSafeEqual } from "node:crypto";

export const BOUNCE_MAX_AGE_SECONDS = 5 * 60;

export function verifyBounceWebhook(input: {
  secret: string;
  id: string;
  timestamp: string;
  signature: string;
  body: string;
  nowSeconds?: number;
}): { ok: true } | { ok: false; reason: string } {
  const now = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  const ts = Number(input.timestamp);
  if (!input.id || !Number.isFinite(ts) || !input.signature) {
    return { ok: false, reason: "missing or malformed signature headers" };
  }
  if (Math.abs(now - ts) > BOUNCE_MAX_AGE_SECONDS) {
    return { ok: false, reason: "stale timestamp (outside 5-minute freshness window)" };
  }
  const key = Buffer.from(input.secret.replace(/^whsec_/, ""), "base64");
  const expected = createHmac("sha256", key)
    .update(`${input.id}.${input.timestamp}.${input.body}`)
    .digest("base64");
  const ok = input.signature.split(" ").some((part) => {
    const sig = part.split(",")[1] ?? "";
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    return a.length === b.length && timingSafeEqual(a, b);
  });
  return ok ? { ok: true } : { ok: false, reason: "bad signature" };
}
