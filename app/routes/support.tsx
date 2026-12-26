import type { MetaFunction } from "react-router";
import { Link, useLoaderData } from "react-router";
import { branding } from "../config/branding";
import { getSupportContact } from "../lib/support.server";
import { getPdfAvailability } from "../lib/pdf-availability.server";

// Public support page (/support, no login). Help also lives in
// Settings; error messages in the app link here.
export const meta: MetaFunction = () => [
  { title: `Support — ${branding.appName}` },
  { name: "description",
    content: `Help for ${branding.appName}: printing, auto-print, templates, GST and billing.` },
];

export const loader = async () => ({
  support: getSupportContact(),
  pdfAvailable: (await getPdfAvailability()).available,
});

const pageStyle: React.CSSProperties = {
  maxWidth: "46rem", margin: "0 auto", padding: "2.5rem 1rem 3rem",
  fontFamily: "Inter, -apple-system, 'Segoe UI', sans-serif",
  color: "#1a1d21", lineHeight: 1.6, boxSizing: "border-box",
};

export default function SupportPage() {
  const { support, pdfAvailable } = useLoaderData<typeof loader>();
  return (
    <main style={pageStyle}>
      <h1>Support — {branding.appName}</h1>
      {support.email ? (
        <p>Email us at <a href={`mailto:${support.email}`}>{support.email}</a>.
          Include your shop domain and order number (never customer
          payment details) and we will reply on business days.</p>
      ) : (
        <p>Support email is being set up — please use the support
          contact on our Shopify App Store listing meanwhile.</p>
      )}
      <h2>Common questions</h2>
      <h3>Why did an order not auto-print?</h3>
      <p>Auto-print needs the Print station page (Automations →
        Print station) open in the warehouse browser. Queued orders
        wait there; after the print dialog the station asks
        “Did these print?” — answering No puts them back in the queue.</p>
      <h3>Can I reprint one document?</h3>
      <p>Yes — Documents / Print history reprints a single document on
        every plan, and reprints never count against monthly usage.
        Issued invoices and credit notes reprint exactly as issued.</p>
      <h3>What happens if I downgrade?</h3>
      <p>You keep access to documents already issued — download and
        reprint them on any plan. Plan features (GST, visual editor,
        automations, auto-email, reports{pdfAvailable ? ", PDF bulk" : ""}) pause until you
        upgrade again. You are never charged without approving it in
        Shopify, and the Free plan hard-stops instead of auto-charging.</p>
      <h3>Does the app file GST returns or create e-invoices?</h3>
      <p>No. GST invoices show the tax breakup for your records; the
        app does not file GST returns and does not create government
        e-invoices/IRN.</p>
      <h3>Template help</h3>
      <p>Use the visual editor (Pro) or the HTML/Liquid code editor.
        A broken custom template shows an error and never silently
        prints a different design.</p>
      <p><Link to="/privacy">Privacy policy</Link></p>
    </main>
  );
}
