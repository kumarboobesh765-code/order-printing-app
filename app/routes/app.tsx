import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Outlet, useLoaderData, useRouteError } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { AppProvider } from "@shopify/shopify-app-react-router/react";

import { authenticate } from "../shopify.server";
import { ensureWebhookSubscription } from "../lib/webhooks.server";
import { timed, withTimeout } from "../lib/timeout";
import { SharedUiStyles } from "../components/ui-styles";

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
  // Support chat deliberately does NOT load here: the third-party
  // script only loads on the Help page after an explicit click
  // (app.help.tsx), never on pages showing customer data.
  return {
    apiKey: process.env.SHOPIFY_API_KEY || "",
  };
};

export default function App() {
  const { apiKey } = useLoaderData<typeof loader>();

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
        <s-link href="/app/help">Help</s-link>
      </s-app-nav>
      <SharedUiStyles />
      <main className="app-page">
        <Outlet />
      </main>
    </AppProvider>
  );
}

export function ErrorBoundary() {
  return boundary.error(useRouteError());
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
