// Tawk.to support chat configuration (pure, unit-testable).
//
// Chat is OFF unless TAWK_PROPERTY_ID is set in the environment.
// TAWK_WIDGET_ID is optional: Tawk's default widget id is "default".
// IDs come from the Tawk.to dashboard embed code:
//   https://embed.tawk.to/<TAWK_PROPERTY_ID>/<TAWK_WIDGET_ID>
// They are public identifiers (visible in every page that loads the
// widget), not secrets — but they still live in env, not code, so the
// widget can be swapped/disabled without a deploy.

export interface TawkConfig {
  propertyId: string;
  widgetId: string;
  embedUrl: string;
}

// Tawk property/widget ids are alphanumeric tokens; reject anything
// else so a typo'd env value can never inject into the script URL.
const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export function resolveTawkConfig(
  env: Record<string, string | undefined>,
): TawkConfig | null {
  const propertyId = env.TAWK_PROPERTY_ID?.trim();
  if (!propertyId || !ID_PATTERN.test(propertyId)) return null;
  const widgetRaw = env.TAWK_WIDGET_ID?.trim();
  const widgetId = widgetRaw && ID_PATTERN.test(widgetRaw) ? widgetRaw : "default";
  return {
    propertyId,
    widgetId,
    embedUrl: `https://embed.tawk.to/${propertyId}/${widgetId}`,
  };
}

/** Human-ish shop name from its myshopify domain, e.g.
 * "order-printing-dev.myshopify.com" -> "Order Printing Dev".
 * Used only to label the chat visitor; the exact domain is sent too. */
export function shopDisplayName(shopDomain: string): string {
  const slug = shopDomain.replace(/\.myshopify\.com$/i, "").split(".")[0] ?? "";
  const words = slug.split(/[-_]+/).filter(Boolean);
  if (!words.length) return shopDomain;
  return words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
}
