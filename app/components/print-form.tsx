import { useState, type CSSProperties, type FormEvent, type ReactNode } from "react";

// Embedded-app print submission.
//
// A plain <form target="_blank"> opens /app/print in a new tab WITHOUT the
// App Bridge session token, so authenticate.admin fails there and the tab
// renders blank. Instead: open a blank tab synchronously on submit (popup
// blockers allow it during the user gesture), fetch the print HTML with the
// session token in the Authorization header, then navigate the tab to a
// Blob URL holding that HTML (its inline script triggers window.print()).

declare global {
  interface Window {
    shopify?: {
      idToken: () => Promise<string>;
    };
  }
}

interface PrintFormProps {
  children: ReactNode | ((printing: boolean) => ReactNode);
  style?: CSSProperties;
  // Fired after the print tab opens successfully / on failure, so the
  // Print Station can mark claimed jobs done only on real success.
  onSuccess?: () => void;
  onError?: (message: string) => void;
}

export function PrintForm({ children, style, onSuccess, onError }: PrintFormProps) {
  const [printing, setPrinting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (printing) return;
    const formData = new FormData(event.currentTarget);
    // Open the tab now, while we still have the click gesture.
    const printWindow = window.open("", "_blank");
    if (printWindow) {
      printWindow.document.write(
        "<!doctype html><title>Preparing print…</title><p style=\"font-family:sans-serif;padding:24px\">Preparing your print documents…</p>",
      );
      printWindow.document.close();
    }
    setPrinting(true);
    setError(null);
    try {
      const token = await window.shopify?.idToken();
      if (!token) {
        throw new Error(
          "Could not get a Shopify session token. Reopen the app inside Shopify admin and try again.",
        );
      }
      const response = await fetch("/app/print", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: formData,
      });
      const html = await response.text();
      if (!response.ok) {
        throw new Error(html || `Print failed (HTTP ${response.status}).`);
      }
      const url = URL.createObjectURL(
        new Blob([html], { type: "text/html; charset=utf-8" }),
      );
      if (printWindow && !printWindow.closed) {
        printWindow.location.href = url;
      } else if (!window.open(url, "_blank")) {
        throw new Error(
          "Your browser blocked the print tab. Allow popups for this app and try again.",
        );
      }
      // Give the tab time to load before releasing the blob.
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      onSuccess?.();
    } catch (e) {
      printWindow?.close();
      const message = e instanceof Error ? e.message : "Print failed. Try again.";
      setError(message);
      onError?.(message);
    } finally {
      setPrinting(false);
    }
  };

  return (
    <form method="post" action="/app/print" onSubmit={handleSubmit} style={style}>
      {error ? <s-banner tone="critical">{error}</s-banner> : null}
      {typeof children === "function" ? children(printing) : children}
    </form>
  );
}
