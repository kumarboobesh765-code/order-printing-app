// Self-register automation webhooks (orders create/paid/fulfilled/
// partly-fulfilled/cancelled, refunds create) and the
// app_subscriptions/update billing webhook via Admin GraphQL.
//
// Why: the Dev Dashboard UI cannot add webhook subscriptions, and running
// Shopify CLI on Ajith's slow Windows machine just to release a version is
// painful. Instead the app ensures its own subscription on load: query
// existing ORDERS_CREATE subscriptions, create ours if missing.
//
// Safety: never throws (page load must not break), cached per shop in
// memory (success: 6h, failure: retry after 15min), in-flight deduped.
// Other subscriptions (e.g. a CLI dev-preview tunnel) are left untouched.
import { withTimeout } from "./timeout";
import { AUTOMATION_EVENTS, EVENT_TO_PATH, EVENT_TO_TOPIC } from "./automations";

const GRAPHQL_TIMEOUT_MS = 5_000;

interface AdminClient {
  graphql: (
    query: string,
    options?: { variables?: Record<string, unknown> },
  ) => Promise<Response>;
}

// Short success TTL: uninstall deletes the subscription, so a long
// cache could leave auto-print dead after reinstall. 30m bounds it;
// uninstall/shop-redact also clear the cache immediately.
const SUCCESS_TTL_MS = 30 * 60 * 1000;
const FAILURE_TTL_MS = 5 * 60 * 1000;

interface CacheEntry {
  callbackUrl: string;
  nextCheckAt: number;
}

// Module-level (per server process). Render is a single long-running
// instance; after a restart the first app load simply re-checks once.
const cache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<void>>();

export function ordersCreateCallbackUrl(): string | null {
  const appUrl = (process.env.SHOPIFY_APP_URL || "").replace(/\/+$/, "");
  if (!appUrl.startsWith("https://")) return null;
  return `${appUrl}/webhooks/orders/create`;
}

async function graphqlJson<T>(
  admin: AdminClient,
  query: string,
  variables?: Record<string, unknown>,
): Promise<T> {
  const response = await withTimeout(
    admin.graphql(query, { variables }),
    GRAPHQL_TIMEOUT_MS,
    "webhook GraphQL",
  );
  const json = (await withTimeout(
    response.json(),
    GRAPHQL_TIMEOUT_MS,
    "webhook GraphQL body",
  )) as {
    data?: T;
    errors?: Array<{ message: string }>;
  };
  if (json.errors?.length) {
    throw new Error(
      `Shopify GraphQL error: ${json.errors.map((e) => e.message).join("; ")}`,
    );
  }
  if (!json.data) throw new Error("Shopify GraphQL returned no data");
  return json.data;
}

async function ensure(admin: AdminClient, shopDomain: string): Promise<void> {
  const appUrl = (process.env.SHOPIFY_APP_URL || "").replace(/\/+$/, "");
  if (!appUrl.startsWith("https://")) {
    console.warn("ensureWebhookSubscription: SHOPIFY_APP_URL missing/not https, skipping");
    return;
  }
  const cached = cache.get(shopDomain);
  if (cached && cached.callbackUrl === appUrl && Date.now() < cached.nextCheckAt) return;
  try {
    const subscriptions = [
      ...AUTOMATION_EVENTS.map((e) => ({
        topic: EVENT_TO_TOPIC[e],
        path: EVENT_TO_PATH[e],
      })),
      // Cancelled subscription ends paid access without the
      // merchant opening the app (see billing.ts decision logic).
      {
        topic: "APP_SUBSCRIPTIONS_UPDATE",
        path: "/webhooks/app/subscriptions/update",
      },
    ];
    const topics = subscriptions.map((s) => s.topic);
    const data = await graphqlJson<{
      webhookSubscriptions: { nodes: Array<{
        id: string; topic: string;
        endpoint: { __typename: string; callbackUrl?: string };
      }> };
    }>(admin, `#graphql
        query AutomationWebhookSubscriptions($topics: [WebhookSubscriptionTopic!]) {
          webhookSubscriptions(first: 100, topics: $topics) {
            nodes { id topic endpoint { __typename
              ... on WebhookHttpEndpoint { callbackUrl } } }
          }
        }`, { topics });
    for (const { topic, path } of subscriptions) {
      const callbackUrl = `${appUrl}${path}`;
      const existing = data.webhookSubscriptions.nodes.find((n) =>
        n.topic === topic && n.endpoint.__typename === "WebhookHttpEndpoint" &&
        (n.endpoint.callbackUrl || "").replace(/\/+$/, "") === callbackUrl);
      if (existing) continue;
      const created = await graphqlJson<{
        webhookSubscriptionCreate: {
          webhookSubscription: { id: string } | null;
          userErrors: Array<{ field: string[] | null; message: string }>;
        };
      }>(admin, `#graphql
          mutation CreateAutomationWebhook($topic: WebhookSubscriptionTopic!, $callbackUrl: URL!) {
            webhookSubscriptionCreate(topic: $topic,
              webhookSubscription: { callbackUrl: $callbackUrl, format: JSON }) {
              webhookSubscription { id }
              userErrors { field message }
            }
          }`, { topic, callbackUrl });
      const { webhookSubscription, userErrors } = created.webhookSubscriptionCreate;
      const messages = userErrors.map((e) => e.message).join("; ");
      if (!webhookSubscription && !/already exists|taken|duplicate/i.test(messages)) {
        throw new Error(`webhookSubscriptionCreate ${topic} failed: ${messages}`);
      }
      console.log(`webhook ${topic} registered for ${shopDomain} -> ${callbackUrl}`);
    }
    cache.set(shopDomain, { callbackUrl: appUrl, nextCheckAt: Date.now() + SUCCESS_TTL_MS });
  } catch (error) {
    console.error(`ensureWebhookSubscription failed for ${shopDomain} (will retry):`, error);
    cache.set(shopDomain, { callbackUrl: appUrl, nextCheckAt: Date.now() + FAILURE_TTL_MS });
  }
}

/**
 * Ensure automation webhook subscriptions exist for this shop.
 * Safe to call on every app load — cached/deduped, never throws.
 */
/** Forget the cached registration (uninstall / shop redact), so the
 *  next authenticated load re-verifies and re-registers if needed. */
export function clearWebhookEnsureCache(shopDomain: string): void {
  cache.delete(shopDomain);
  inFlight.delete(shopDomain);
}

export function ensureWebhookSubscription(
  admin: AdminClient,
  shopDomain: string,
): Promise<void> {
  const pending = inFlight.get(shopDomain);
  if (pending) return pending;
  const promise = ensure(admin, shopDomain)
    .catch((error) => {
      // ensure() already handles errors; this is belt-and-braces.
      console.error("ensureWebhookSubscription unexpected error:", error);
    })
    .finally(() => {
      inFlight.delete(shopDomain);
    });
  inFlight.set(shopDomain, promise);
  return promise;
}
