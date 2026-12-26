import { useEffect } from "react";
import type { TawkConfig } from "../lib/tawk";

// Tawk.to support chat widget. Mounted ONLY on the Help page and
// only after the merchant clicks "Open support chat" — the
// third-party script never loads on pages showing customer data.
// Leaving Help hides the widget and removes the embed script.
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
  maximize?: () => void;
  hideWidget?: () => void;
  showWidget?: () => void;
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
  autoOpen = false,
}: {
  config: TawkConfig | null;
  shopDomain: string;
  shopName: string;
  /** Open the chat window on load (merchant just clicked Help). */
  autoOpen?: boolean;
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
        // The merchant explicitly clicked "Open support chat":
        // open the window. Without autoOpen, never auto-open.
        try {
          if (autoOpen) window.Tawk_API?.maximize?.();
          else window.Tawk_API?.minimize?.();
        } catch { /* bubble stays */ }
      };

      if (document.getElementById(SCRIPT_ID)) {
        // Already loaded (route remount): refresh identity only.
        identify();
        try { window.Tawk_API?.showWidget?.(); } catch { /* ignore */ }
        if (autoOpen) {
          try { window.Tawk_API?.maximize?.(); } catch { /* ignore */ }
        }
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
    return () => {
      // Leaving Help: hide the widget and remove the embed script
      // so chat does not follow the merchant onto other pages.
      try { window.Tawk_API?.hideWidget?.(); } catch { /* ignore */ }
      document.getElementById(SCRIPT_ID)?.remove();
    };
  }, [config, shopDomain, shopName, autoOpen]);

  return null;
}
