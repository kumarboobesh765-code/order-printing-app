// Privacy helpers (Phase 2): exact matching for compliance
// webhooks, customer data-request export expiry, owner notice.
// Pure data (no server imports) so smoke tests cover the matching
// rules that must never over- or under-match a customer.

/** A compiled customer data-request export is kept for the store
 *  owner to download, then deleted (file + record) after 30 days. */
export const CUSTOMER_EXPORT_RETENTION_DAYS = 30;

export function customerExportExpiresAt(createdAt: Date): Date {
  return new Date(
    createdAt.getTime() + CUSTOMER_EXPORT_RETENTION_DAYS * 86_400_000,
  );
}

export function isCustomerExportExpired(
  expiresAt: Date,
  now: Date = new Date(),
): boolean {
  return expiresAt.getTime() <= now.getTime();
}

/** Shopify compliance payloads list numeric order ids
 *  (orders_requested / orders_to_redact). Convert to order GIDs,
 *  deduped; anything that is not a positive integer id is dropped
 *  rather than guessed at. */
export function parseComplianceOrderIds(ids: unknown): string[] {
  if (!Array.isArray(ids)) return [];
  const out: string[] = [];
  for (const id of ids) {
    const numeric =
      typeof id === "number"
        ? id
        : typeof id === "string" && /^\d+$/.test(id.trim())
          ? Number(id.trim())
          : NaN;
    if (!Number.isSafeInteger(numeric) || numeric <= 0) continue;
    const gid = `gid://shopify/Order/${numeric}`;
    if (!out.includes(gid)) out.push(gid);
  }
  return out;
}

/** Parse a stored JSON array of order GIDs. Unparseable/legacy
 *  values yield [] — matching then relies on exact orderId columns,
 *  never on substring search (Order/123 must not match Order/1234). */
export function parseOrderIdsJson(json: string | null | undefined): string[] {
  if (!json) return [];
  try {
    const parsed: unknown = JSON.parse(json);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (value): value is string => typeof value === "string" && value.length > 0,
    );
  } catch {
    return [];
  }
}

/** True when the stored order-id list contains one of `orderIds`
 *  exactly (parsed comparison, never substring). */
export function orderIdsJsonIncludesAny(
  json: string | null | undefined,
  orderIds: readonly string[],
): boolean {
  if (orderIds.length === 0) return false;
  const wanted = new Set(orderIds);
  return parseOrderIdsJson(json).some((id) => wanted.has(id));
}

/** Remove exact order ids from a stored JSON list (customers/redact
 *  scrubbing print-job history without touching other orders). */
export function removeOrderIdsFromJson(
  json: string | null | undefined,
  orderIds: readonly string[],
): { remaining: string[]; changed: boolean } {
  const current = parseOrderIdsJson(json);
  const remove = new Set(orderIds);
  const remaining = current.filter((id) => !remove.has(id));
  return { remaining, changed: remaining.length !== current.length };
}

export function normalizeEmail(
  email: string | null | undefined,
): string | null {
  const normalized = email?.trim().toLowerCase() ?? "";
  return normalized.length > 0 ? normalized : null;
}

/** Exact email equality after trim/case folding — never substring,
 *  so one customer's address cannot match another's. */
export function emailsMatch(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  const left = normalizeEmail(a);
  const right = normalizeEmail(b);
  return left !== null && right !== null && left === right;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/**
 * Email to the store owner when a customer data-request export is
 * ready. Deliberately contains no customer data and no download
 * link: the export itself is downloaded inside the app by the
 * account owner (see app.privacy-export.$exportId).
 */
export function ownerNotificationEmail(input: {
  appName: string;
  shopDomain: string;
  expiresAt: Date;
}): { subject: string; html: string } {
  const expires = input.expiresAt.toISOString().slice(0, 10);
  return {
    subject: `${input.appName}: customer data request export ready`,
    html:
      `<p>Shopify sent a customer data request for ` +
      `${escapeHtml(input.shopDomain)}.</p>` +
      `<p>${escapeHtml(input.appName)} has compiled everything it ` +
      `stores about that customer into an export. Open the app's ` +
      `Home page and download it there — only the store account ` +
      `owner can download it, and it is deleted on ${expires}.</p>` +
      `<p>Please pass the export to the customer through your usual ` +
      `privacy-request process.</p>`,
  };
}
