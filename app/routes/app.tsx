import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Outlet, useLoaderData, useRouteError } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { AppProvider } from "@shopify/shopify-app-react-router/react";

import { authenticate } from "../shopify.server";
import { ensureWebhookSubscription } from "../lib/webhooks.server";
import { timed, withTimeout } from "../lib/timeout";
import { AppShell } from "../components/app-shell";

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
  return { apiKey: process.env.SHOPIFY_API_KEY || "" };
};

export default function App() {
  const { apiKey } = useLoaderData<typeof loader>();

  return (
    <AppProvider apiKey={apiKey}>
      {/* Single in-app left sidebar only. No App Bridge s-app-nav —
          it duplicated this menu in the Shopify admin sidebar. In-app
          links preserve host/shop params (see components/app-shell). */}
      <AppShell>
        <Outlet />
      </AppShell>
    </AppProvider>
  );
}

export function ErrorBoundary() {
  return boundary.error(useRouteError());
}

export const headers: HeadersFunction = (headersArgs) => {
  return boundary.headers(headersArgs);
};
