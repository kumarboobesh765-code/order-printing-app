// Support contact resolution — pure logic, smoke-testable.
//
// The support inbox is deployment configuration (SUPPORT_EMAIL env
// var), never a hard-coded placeholder: showing a fake address like
// a placeholder address would send merchants' mail nowhere. When the
// env var is missing/invalid we show no address at all, plus a clear
// setup warning in development so it gets fixed before launch. In
// production a missing address degrades to neutral "not configured"
// copy (no setup instructions for merchants).

export interface SupportContact {
  /** Real support inbox from SUPPORT_EMAIL, or null when unset/invalid. */
  email: string | null;
  /** Development-only setup warning; null in production or when set. */
  setupWarning: string | null;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function resolveSupportContact(
  rawEmail: string | null | undefined,
  nodeEnv: string | null | undefined,
): SupportContact {
  const email = rawEmail?.trim() ?? "";
  // example.com is a reserved placeholder domain — treat it as unset
  // so a copied placeholder can never ship as the support address.
  const usable =
    EMAIL_RE.test(email) &&
    !/@([^@]*\.)?example\.(com|org|net)$/i.test(email);
  if (usable) return { email, setupWarning: null };
  if (nodeEnv === "production") return { email: null, setupWarning: null };
  return {
    email: null,
    setupWarning:
      "Setup warning (development only): SUPPORT_EMAIL is " +
      (email ? "set but not a usable support address" : "not set") +
      ", so no support email is shown. Set SUPPORT_EMAIL to the real " +
      "support inbox in .env (local) or the Render environment " +
      "(deployed) before launch.",
  };
}
