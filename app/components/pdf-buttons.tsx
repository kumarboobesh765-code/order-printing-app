import { useState } from "react";
// Download PDF (combined) / Separate PDFs in ZIP: queues background
// generation, then merchant downloads from Documents page.
export function PdfButtons(props: { orderIds: string[]; templateIds: string[]; paperSize: string; sortBy: string; pickListMode: string; byFulfilment: boolean; disabled?: boolean }) {
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (mode: string) => {
    setBusy(true); setMsg(null);
    try {
      const token = await window.shopify?.idToken();
      if (!token) throw new Error("Reopen the app inside Shopify admin and try again.");
      const fd = new FormData();
      fd.set("mode", mode); fd.set("paperSize", props.paperSize); fd.set("sortBy", props.sortBy);
      fd.set("pickListMode", props.pickListMode);
      if (props.byFulfilment) fd.set("byFulfilment", "on");
      props.orderIds.forEach((id) => fd.append("orderIds", id));
      props.templateIds.forEach((id) => fd.append("templateIds", id));
      const res = await fetch("/app/pdf", { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: fd });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload.error || `PDF failed (HTTP ${res.status})`);
      setMsg(payload.message || "PDF queued — see Documents.");
    } catch (e) { setMsg(e instanceof Error ? e.message : "PDF failed."); }
    finally { setBusy(false); }
  };
  return (<>
    <s-button type="button" disabled={props.disabled || busy || undefined} onClick={() => run(props.orderIds.length === 1 ? "single" : "combined")}>Download PDF</s-button>
    <s-button type="button" disabled={props.disabled || busy || undefined} onClick={() => run("combined")}>One combined PDF</s-button>
    <s-button type="button" disabled={props.disabled || busy || undefined} onClick={() => run("separate")}>Separate PDFs in ZIP</s-button>
    {msg ? <s-text>{msg}</s-text> : null}
  </>);
}
