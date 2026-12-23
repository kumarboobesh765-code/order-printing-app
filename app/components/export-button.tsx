import { useState } from "react";

// ZIP export download from the Orders. Like PrintForm, the POST
// needs the App Bridge session token; the response is a .zip blob saved
// via a temporary anchor download.
//
// Templates: callers may pass explicit templateIds (several allowed);
// otherwise the documents export with each type's current default
// template. A custom template that fails to render returns 422 naming
// it — the merchant can continue without it, nothing is substituted.

interface ExportButtonProps {
  orderIds: string[];
  documents: string[];
  templateIds?: string[];
  paperSize: string;
  sortBy: string;
  pickListMode: string;
  byFulfilment: boolean;
  disabled?: boolean;
}

export function ExportButton(props: ExportButtonProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [continueWithout, setContinueWithout] = useState<{
    formData: FormData;
    templateIds: string[];
  } | null>(null);

  const runExport = async (formData: FormData) => {
    setBusy(true);
    setError(null);
    try {
      const token = await window.shopify?.idToken();
      if (!token) {
        throw new Error(
          "Could not get a Shopify session token. Reopen the app inside Shopify admin and try again.",
        );
      }
      const response = await fetch("/app/export", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: formData,
      });
      if (!response.ok) {
        const text = await response.text();
        try {
          const payload = JSON.parse(text) as {
            code?: string;
            error?: string;
            continueWithoutTemplateIds?: string[];
          };
          if (
            payload.code === "template_render_failed" &&
            payload.continueWithoutTemplateIds?.length
          ) {
            setError(
              payload.error ??
                "A custom template could not be rendered. Nothing was exported.",
            );
            setContinueWithout({
              formData,
              templateIds: payload.continueWithoutTemplateIds,
            });
            return;
          }
        } catch {
          // Plain-text error below.
        }
        throw new Error(text || `Export failed (HTTP ${response.status}).`);
      }
      setContinueWithout(null);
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

  const handleExport = async () => {
    if (busy) return;
    const formData = new FormData();
    for (const id of props.orderIds) formData.append("orderIds", id);
    for (const doc of props.documents) formData.append("documents", doc);
    for (const id of props.templateIds ?? []) {
      formData.append("templateIds", id);
    }
    formData.set("paperSize", props.paperSize);
    formData.set("sortBy", props.sortBy);
    formData.set("pickListMode", props.pickListMode);
    if (props.byFulfilment) formData.set("byFulfilment", "on");
    await runExport(formData);
  };

  const handleContinueWithout = async () => {
    if (!continueWithout || busy) return;
    const formData = new FormData();
    for (const [key, value] of continueWithout.formData.entries()) {
      formData.append(key, value);
    }
    for (const id of continueWithout.templateIds) {
      formData.append("continueWithoutTemplateIds", id);
    }
    setContinueWithout(null);
    await runExport(formData);
  };

  return (
    <>
      {error ? (
        <s-banner tone="critical">
          <s-stack gap="small-100">
            <s-text>{error}</s-text>
            {continueWithout ? (
              <s-button
                type="button"
                variant="secondary"
                onClick={handleContinueWithout}
              >
                Continue without the failed template
                {continueWithout.templateIds.length === 1 ? "" : "s"}
              </s-button>
            ) : null}
          </s-stack>
        </s-banner>
      ) : null}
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
