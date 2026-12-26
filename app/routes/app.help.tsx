import { useState } from "react";
import type { LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { authenticate } from "../shopify.server";
import db from "../db.server";
import { parseTemplateSettings } from "../lib/settings.server";
import { getSupportContact } from "../lib/support.server";
import { getTawkConfig } from "../lib/tawk.server";
import { shopDisplayName } from "../lib/tawk";
import { withTimeoutFallback } from "../lib/timeout";
import { TawkChat } from "../components/tawk-chat";

// Help page: the ONLY place support chat can load, and only after
// the merchant explicitly clicks "Open support chat". This page
// shows no customer data, so the third-party chat script never
// runs alongside it (previously the widget loaded on every page).
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session } = await authenticate.admin(request);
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
    tawk,
    shopDomain: session.shop,
    shopName,
    support: getSupportContact(),
  };
};

export default function HelpPage() {
  const { tawk, shopDomain, shopName, support } =
    useLoaderData<typeof loader>();
  const [chatOpen, setChatOpen] = useState(false);

  return (
    <s-page heading="Help">
      <s-section heading="Support chat">
        <s-stack direction="block" gap="base">
          <s-text>
            Chat with support about printing, templates, GST or billing.
            The chat loads only when you open it, and only on this page.
          </s-text>
          {tawk ? (
            chatOpen ? (
              <s-text color="subdued">
                Chat is open at the bottom right. Leaving this page
                closes and unloads it.
              </s-text>
            ) : (
              <s-button
                type="button"
                variant="primary"
                onClick={() => setChatOpen(true)}
              >
                Open support chat
              </s-button>
            )
          ) : (
            <s-text color="subdued">
              Support chat is not switched on right now.
            </s-text>
          )}
          {support.email ? (
            <s-text color="subdued">
              Prefer email?{" "}
              <s-link href={`mailto:${support.email}`}>
                {support.email}
              </s-link>{" "}
              — include your shop domain and we reply on business days.
            </s-text>
          ) : null}
        </s-stack>
      </s-section>
      {chatOpen ? (
        <TawkChat
          config={tawk}
          shopDomain={shopDomain}
          shopName={shopName}
          autoOpen
        />
      ) : null}
    </s-page>
  );
}
