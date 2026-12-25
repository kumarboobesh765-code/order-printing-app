import type { MetaFunction } from "react-router";
import { Link, useLoaderData } from "react-router";

import { branding } from "../config/branding";
import { getSupportContact } from "../lib/support.server";

// Public privacy page (/privacy, no login). DRAFT: written from what
// the code actually stores (prisma/schema.prisma + webhook handlers),
// for review before launch — not legal advice and not yet reviewed
// by a lawyer. Keep it in sync when storage changes.

export const meta: MetaFunction = () => [
  { title: `Privacy policy (draft) — ${branding.appName}` },
  {
    name: "description",
    content: `Draft privacy policy for ${branding.appName}, a Shopify order-printing app: what shop, order and staff data is stored, and what is not.`,
  },
];

export const loader = async () => {
  return { support: getSupportContact() };
};

const pageStyle: React.CSSProperties = {
  maxWidth: "46rem",
  margin: "0 auto",
  padding: "2.5rem 1rem 3rem",
  fontFamily:
    "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
  color: "#1a1d21",
  lineHeight: 1.6,
  boxSizing: "border-box",
};

const draftStyle: React.CSSProperties = {
  border: "1px solid #d9a400",
  background: "#fff8e1",
  color: "#5c4a00",
  borderRadius: "0.5rem",
  padding: "0.85rem 1rem",
};

export default function PrivacyPage() {
  const { support } = useLoaderData<typeof loader>();

  return (
    <main style={pageStyle}>
      <h1>Privacy policy — {branding.appName}</h1>
      <p style={draftStyle} role="note">
        <strong>Draft for review.</strong> This policy was drafted from
        the app&apos;s actual data storage and still needs review (and a
        final app name and support address) before public launch. It is
        not legal advice.
      </p>
      <p>
        {branding.appName} is a Shopify app that prints order documents
        (pick lists, packing slips, invoices, receipts, proformas,
        delivery notes, credit notes) for a
        merchant&apos;s store. This page describes what the app stores,
        what it only processes to print, and how data is deleted.
      </p>

      <h2>What we store</h2>
      <ul>
        <li>
          <strong>Shop settings.</strong> Your shop domain, plan and
          Shopify Billing subscription status, print defaults (documents,
          paper size, sort order, pick-list mode), auto-print and
          auto-email settings, and template settings you enter — store
          name and address, logo URL, tax number, accent colour, footer
          text, bank details shown on invoices, invoice-number prefix
          and sequence, custom template HTML, saved print presets, and
          GST settings you enter (legal name and address, GSTIN, state,
          invoice/credit-note series, signature image URL, default tax
          rate and HSN/SAC, and HSN/SAC tax rules).
        </li>
        <li>
          <strong>Print history.</strong> For each print or ZIP export:
          the Shopify order IDs and order names (for example #1001) in
          the batch, document types, paper size, sort order, whether it
          was a reprint, the time, and — when Shopify provides it — the
          staff email address of the person who printed, so history can
          show who printed a batch. Customer names, addresses and emails
          are not stored in print history.
        </li>
        <li>
          <strong>Auto-print queue.</strong> Order ID and order name,
          document types, paper size, queue status, attempt count, the
          claiming print-station ID, error messages and timestamps.
        </li>
        <li>
          <strong>Automations and document emails.</strong> Your rules,
          each run (event, order ID/name, status, message), and email
          delivery status. A recipient email address is stored only
          until the email is sent, bounces, or finally fails, then it
          is cleared.
        </li>
        <li>
          <strong>Invoice numbering.</strong> The order ID and the
          custom invoice number assigned to it, so reprints keep the
          same number. GST invoice and credit-note numbers are stored
          the same way, per financial year, with the series counters
          that keep them consecutive.
        </li>
        <li>
          <strong>Per-order GST corrections.</strong> If you enter a
          customer GSTIN for an order, or correct its place of supply
          with a reason, that correction is stored against the order
          ID/name so the next document uses it. It is deleted when
          Shopify sends a customer-redaction request for that order.
        </li>
        <li>
          <strong>Issued invoices and credit notes.</strong> When an
          invoice or credit note is printed, exported, generated as a
          PDF or emailed, we store an exact snapshot of the issued
          document — items, amounts, the customer name, addresses and
          email shown on it, the template and store settings used — so
          a reprint is identical even if the order or template changes
          later. Issuing a corrected document stores a new version.
          Generated PDF/ZIP files are stored privately and deleted
          after the retention period in Settings (30 days by default).
        </li>
        <li>
          <strong>Customer email for invoice delivery — only until
          sent.</strong> If you turn on auto-email invoices, the
          customer&apos;s email address for a new order is stored in a
          delivery queue so the invoice can be sent and retried. It is
          cleared when the invoice is sent, when delivery permanently
          fails, when the app is uninstalled, and when Shopify sends a
          customer-redaction request. The queue otherwise keeps the
          order ID/name, status, attempt count and error messages.
        </li>
        <li>
          <strong>Shopify session data.</strong> The access tokens and
          session details Shopify provides to run the embedded app,
          which can include the signed-in staff member&apos;s name,
          email address, locale and account-owner/collaborator flags.
        </li>
      </ul>

      <h2>What we process but do not store</h2>
      <p>
        To render a document, the app fetches order details from Shopify
        at print, export or email time — items, prices, taxes, refunds,
        fulfilments, product images/barcodes, fulfilment locations, and
        the customer name, addresses, phone and email shown on the
        document. Apart from the issued-document snapshots and
        generated files listed above, that data is used to produce the
        document you asked for and is not saved to our database.
        Printed and emailed documents contain whatever your template
        shows; handling those copies is up to you.
      </p>
      <p>
        The Print station page also keeps small settings in that
        browser&apos;s local storage: a random station ID, whether
        silent printing is on for that device, and the IDs of auto-print
        batches that device already printed. No customer data is kept
        there.
      </p>

      <h2>How data is used and shared</h2>
      <p>
        Stored data is used only to run the app for your shop: printing,
        reprints, usage counting against your plan, auto-print,
        invoice numbering and invoice email. We do not sell personal
        data and do not use it for advertising. Data is processed by
        Shopify, by our hosting and database providers, and — only if
        auto-email invoices are enabled and configured — by our email
        delivery provider to send the invoice to your customer. If
        in-app support chat is enabled, the chat provider (Tawk.to)
        receives your shop domain and shop name so we can identify
        your store, plus whatever you type into the chat; no customer
        data is sent to it.
      </p>

      <h2>Retention and deletion</h2>
      <ul>
        <li>
          Records above are kept while the app is installed so print
          history, reprints and invoice numbers keep working.
        </li>
        <li>
          When you uninstall, Shopify sessions are deleted and any
          unsent customer email addresses in the invoice queue are
          cleared.
        </li>
        <li>
          When Shopify sends its shop-redaction request after uninstall,
          the shop record and its settings, print history, queues,
          presets, invoice numbers, GST settings, tax rules, number
          series, per-order GST corrections, issued documents and
          snapshots are deleted.
        </li>
        <li>
          When Shopify sends a customer-redaction request, that
          customer&apos;s queued invoice emails, the related
          auto-print and print-history entries, and generated files for
          the listed orders are deleted, and customer names, addresses,
          email and notes are removed from issued invoice/credit-note
          snapshots (amounts and items are kept as an accounting
          record), and per-order GST corrections for those orders are
          deleted. Customer data-request webhooks are logged so the
          request can be answered from our records.
        </li>
      </ul>

      <h2>Security</h2>
      <p>
        Shopify webhooks are HMAC-verified, the app runs embedded in
        Shopify admin with Shopify-managed authentication, and access
        is limited to the scopes the app requests (reading orders,
        products, locations, fulfilments and draft orders). No system
        is perfectly secure; tell us promptly if you suspect a problem.
      </p>

      <h2>Contact</h2>
      {support.setupWarning ? (
        <p style={draftStyle} role="alert">
          {support.setupWarning}
        </p>
      ) : null}
      <p>
        {support.email ? (
          <>
            Privacy questions:{" "}
            <a href={`mailto:${support.email}`}>{support.email}</a>.
          </>
        ) : (
          "A support email address will be published here before launch."
        )}
      </p>
      <p>
        <Link to="/">Back to {branding.appName}</Link>
      </p>
    </main>
  );
}
