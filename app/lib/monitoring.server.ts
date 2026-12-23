// Error monitoring hook (Phase 7, no paid service required):
// structured console log always; optional ERROR_WEBHOOK_URL POST
// (e.g. a free webhook receiver / chat alert) with scrubbed context.
// Never send customer names, emails, addresses or tokens: context
// values are allow-listed to short strings/numbers/booleans and
// keys matching PII patterns are dropped.
const PII_KEY = /email|name|address|phone|token|secret|password|gstin/i;

export function scrubContext(
  context: Record<string, unknown> = {},
): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(context)) {
    if (PII_KEY.test(key)) continue;
    if (typeof value === "string") out[key] = value.slice(0, 200);
    else if (typeof value === "number" || typeof value === "boolean") {
      out[key] = value;
    }
  }
  return out;
}

export function captureError(
  error: unknown,
  context: Record<string, unknown> = {},
): void {
  const message = error instanceof Error ? error.message : String(error);
  const payload = {
    level: "error",
    at: new Date().toISOString(),
    message: message.slice(0, 500),
    ...scrubContext(context),
  };
  console.error(JSON.stringify(payload));
  const url = process.env.ERROR_WEBHOOK_URL;
  if (url && url.startsWith("https://")) {
    // Fire-and-forget with a short timeout; monitoring must never
    // break the request path.
    fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(3000),
    }).catch(() => {});
  }
}
