import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Outlet, useLoaderData, useRouteError } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { AppProvider } from "@shopify/shopify-app-react-router/react";

import { authenticate } from "../shopify.server";
import db from "../db.server";
import { ensureWebhookSubscription } from "../lib/webhooks.server";
import { parseTemplateSettings } from "../lib/settings.server";
import { getTawkConfig } from "../lib/tawk.server";
import { shopDisplayName } from "../lib/tawk";
import { timed, withTimeout, withTimeoutFallback } from "../lib/timeout";
import { SharedUiStyles } from "../components/ui-styles";
import { TawkChat } from "../components/tawk-chat";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  // Bounded: a hung session-store lookup must error, not blank.
  const { admin, session } = await timed("app:authenticate", () =>
    withTimeout(authenticate.admin(request), 15_000, "app authenticate"),
  );
  // Self-register orders/create webhook (Dev Dashboard UI can't add
  // subscriptions; avoids Shopify CLI on a slow machine). Fire-and-
  // forget: awaiting it let one hung GraphQL call blank every page
  // (history/Home) for minutes. Cached/deduped/timeout-bounded inside.
  void ensureWebhookSubscription(admin, session.shop).catch(() => {});
  // Support chat (Tawk.to): off unless TAWK_PROPERTY_ID is set.
  // Shop display name labels the chat visitor; bounded + fallback so
  // a slow DB can never delay the app for a chat label.
  const tawk = getTawkConfig();
  let shopName = shopDisplayName(session.shop);
  if (tawk) {
    const stored = await withTimeoutFallback(
      db.shop.findUnique({
        where: { shopDomain: session.shop },
        select: { templateSettingsJson: true },
      }),
      2_000,
      "tawk shop name",
      null,
    );
    const configured = stored
      ? parseTemplateSettings(stored.templateSettingsJson).storeName.trim()
      : "";
    if (configured) shopName = configured;
  }
  return {
    apiKey: process.env.SHOPIFY_API_KEY || "",
    tawk,
    shopDomain: session.shop,
    shopName,
  };
};

export default function App() {
  const { apiKey, tawk, shopDomain, shopName } = useLoaderData<typeof loader>();

  return (
    <AppProvider apiKey={apiKey}>
      {/* Shopify admin navigation (App Bridge). rel="home" marks /app
          as the app home route in the admin sidebar. */}
      <s-app-nav>
        <s-link href="/app" rel="home">
          Home
        </s-link>
        <s-link href="/app">Home</s-link>
        <s-link href="/app/orders">Orders</s-link>
        <s-link href="/app/documents">Documents</s-link>
        <s-link href="/app/templates">Templates</s-link>
        <s-link href="/app/automations">Automations</s-link>
        <s-link href="/app/plans">Plans</s-link>
        <s-link href="/app/settings">Settings</s-link>
      </s-app-nav>
      <SharedUiStyles />
      <main className="app-page">
        <Outlet />
      </main>
      <TawkChat config={tawk} shopDomain={shopDomain} shopName={shopName} />
    </AppProvider>
  );
}

export function ErrorBoundary() {
  return boundary.error(useRouteError());
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
