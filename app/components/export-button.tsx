import { useState } from "react";

// ZIP export download from the orders queue. Like PrintForm, the POST
// needs the App Bridge session token; the response is a .zip blob saved
// via a temporary anchor download.

interface ExportButtonProps {
  orderIds: string[];
  documents: string[];
  paperSize: string;
  sortBy: string;
  pickListMode: string;
  byFulfilment: boolean;
  disabled?: boolean;
}

export function ExportButton(props: ExportButtonProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleExport = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const token = await window.shopify?.idToken();
      if (!token) {
        throw new Error(
          "Could not get a Shopify session token. Reopen the app inside Shopify admin and try again.",
        );
      }
      const formData = new FormData();
      for (const id of props.orderIds) formData.append("orderIds", id);
      for (const doc of props.documents) formData.append("documents", doc);
      formData.set("paperSize", props.paperSize);
      formData.set("sortBy", props.sortBy);
      formData.set("pickListMode", props.pickListMode);
      if (props.byFulfilment) formData.set("byFulfilment", "on");
      const response = await fetch("/app/export", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: formData,
      });
      if (!response.ok) {
        throw new Error(
          (await response.text()) || `Export failed (HTTP ${response.status}).`,
        );
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `order-documents-${new Date().toISOString().slice(0, 10)}.zip`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Export failed. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {error ? <s-banner tone="critical">{error}</s-banner> : null}
      <s-button
        type="button"
        variant="secondary"
        icon="download"
        onClick={handleExport}
        {...(busy || props.disabled ? { disabled: true } : {})}
      >
        {busy ? "Preparing ZIP…" : "Export ZIP"}
      </s-button>
    </>
  );
}
