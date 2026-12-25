import { useEffect } from "react";
import type { TawkConfig } from "../lib/tawk";

// Tawk.to support chat widget (bottom-right bubble inside the
// embedded Shopify admin iframe).
//
// - Rendered only when the server resolved a Tawk config from env
//   (TAWK_PROPERTY_ID set); otherwise nothing loads.
// - Identifies the merchant shop (domain + display name) via
//   Tawk_API.setAttributes so support sees which store is asking.
//   No customer PII, no email, no order data is sent.
// - Fully failure-isolated: if embed.tawk.to is blocked (ad blocker,
//   CSP, offline) the script error is swallowed and the app works
//   exactly as before.

interface TawkApi {
  onLoad?: () => void;
  visitor?: { name?: string };
  customStyle?: Record<string, unknown>;
  minimize?: () => void;
  setAttributes?: (
    attributes: Record<string, string>,
    callback?: (error?: unknown) => void,
  ) => void;
}

declare global {
  interface Window {
    Tawk_API?: TawkApi;
    Tawk_LoadStart?: Date;
  }
}

const SCRIPT_ID = "tawk-to-embed";

export function TawkChat({
  config,
  shopDomain,
  shopName,
}: {
  config: TawkConfig | null;
  shopDomain: string;
  shopName: string;
}) {
  useEffect(() => {
    if (!config) return;
    try {
      const api: TawkApi = (window.Tawk_API = window.Tawk_API || {});
      window.Tawk_LoadStart = window.Tawk_LoadStart || new Date();
      // Visitor label = shop, never a person. No email is set.
      api.visitor = { name: shopName };
      // Bottom-right bubble, clear of Shopify admin chrome.
      api.customStyle = {
        visibility: {
          desktop: { position: "br", xOffset: 16, yOffset: 16 },
          mobile: { position: "br", xOffset: 12, yOffset: 12 },
        },
      };
      const identify = () => {
        try {
          window.Tawk_API?.setAttributes?.(
            { shopDomain, shopName, name: shopName },
            () => {},
          );
        } catch {
          // Chat still works unidentified.
        }
      };
      const previousOnLoad = api.onLoad;
      api.onLoad = () => {
        try {
          previousOnLoad?.();
        } catch {
          // Ignore.
        }
        identify();
        // Keep the bubble, but never auto-open the greeting/chat.
        try { window.Tawk_API?.minimize?.(); } catch { /* bubble stays */ }
      };

      if (document.getElementById(SCRIPT_ID)) {
        // Already loaded (route remount): refresh identity only.
        identify();
        return;
      }
      const script = document.createElement("script");
      script.id = SCRIPT_ID;
      script.async = true;
      script.src = config.embedUrl;
      script.charset = "UTF-8";
      script.setAttribute("crossorigin", "*");
      // Blocked/failed embed must never break the app.
      script.onerror = () => script.remove();
      document.body.appendChild(script);
    } catch {
      // Support chat is best-effort only.
    }
  }, [config, shopDomain, shopName]);

  return null;
}
