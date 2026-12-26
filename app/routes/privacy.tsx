import type { MetaFunction } from "react-router";
import { Link, useLoaderData } from "react-router";

import { branding } from "../config/branding";
import { getSupportContact } from "../lib/support.server";

// Public privacy page (/privacy, no login). DRAFT: written from what
// the code actually stores (prisma/schema.prisma, webhook handlers,
// storage/email/chat integrations) and how long it keeps it, for
// legal review before launch — not legal advice and not yet
// reviewed by a lawyer. Keep it in sync when storage changes.
// Retention decision: docs/privacy-decisions.md.

export const meta: MetaFunction = () => [
  { title: `Privacy policy (draft) — ${branding.appName}` },
  {
    name: "description",
    content: `Draft privacy policy for ${branding.appName}, a Shopify order-printing app: what shop, order, customer and staff data is stored, why, how long, and who processes it.`,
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
        <strong>Draft for legal review.</strong> This policy was
        drafted from the app&apos;s actual data storage, retention
        and service providers. It still needs legal review (and a
        final support address) before public launch and is not legal
        advice.
      </p>
      <p>
        {branding.appName} is a Shopify app that prints and emails
        order documents (pick lists, packing slips, invoices,
        receipts, proformas, delivery notes, credit notes) for a
        merchant&apos;s store. This page describes what the app
        stores, why, how long it keeps it, who processes it, and how
        it is deleted. Stored data is used only to run the app for
        the merchant&apos;s shop — printing, reprints, auto-print,
        automations, document email, invoice numbering, plan usage
        and privacy-request handling. We do not sell personal data
        and do not use it for advertising.
      </p>

      <h2>What we store, why, and how long</h2>
      <ul>
        <li>
          <strong>Shop settings and templates.</strong> Shop domain,
          plan and Shopify Billing subscription status, print and
          auto-print defaults, automation rules, email wording, saved
          print presets (including any search text saved in a
          preset), and template settings you enter: store name and
          address, logo URL, tax number, accent colour, footer text,
          bank details shown on invoices, invoice-number prefix,
          custom template HTML and template library, language/label
          choices, barcode/QR settings, and GST settings (legal name
          and address, GSTIN, state, invoice/credit-note series,
          signature image URL, tax rates, HSN/SAC defaults and tax
          rules). <em>Why:</em> to render your documents the way you
          configured them. <em>How long:</em> while the app is
          installed; deleted on shop-redaction after uninstall.
        </li>
        <li>
          <strong>Shopify session and staff data.</strong> Access and
          refresh tokens and session details Shopify provides, which
          can include the signed-in staff member&apos;s name, email
          address, locale and account-owner/collaborator flags; print
          history also records the staff email of who printed a batch
          when Shopify provides it. <em>Why:</em> authentication,
          calling Shopify for your shop, and showing who printed
          what. <em>How long:</em> sessions are deleted on uninstall
          and shop-redaction; print history is kept while the app is
          installed.
        </li>
        <li>
          <strong>Print, auto-print and automation history.</strong>{" "}
          Order IDs and order names (for example #1001), document
          types, paper size, sort order, template used, fulfilment
          ID, reprint flags, queue/run status, attempt counts, error
          messages, the claiming print-station ID and timestamps. No
          customer names, addresses or emails are stored in this
          history. <em>Why:</em> reprints, queue reliability,
          duplicate prevention, reports and plan usage counting.{" "}
          <em>How long:</em> while the app is installed; entries for a
          customer&apos;s orders are removed or scrubbed on a
          customer-redaction request.
        </li>
        <li>
          <strong>Document email records.</strong> Order ID/name,
          document type, subject line as sent (which can include the
          order name and customer name), delivery status, attempt
          count, error messages, the email provider&apos;s message
          ID, and sent/bounced times. A recipient email address is
          stored only until the email is sent, bounces, finally
          fails, the app is uninstalled, or a customer-redaction
          request arrives — then it is cleared. <em>Why:</em>{" "}
          delivery, retries without duplicates, and bounce handling.{" "}
          <em>How long:</em> the record (without the cleared
          recipient) is kept while the app is installed.
        </li>
        <li>
          <strong>Invoice and credit-note numbering.</strong> The
          order or refund ID and the number assigned to it, with the
          series counters that keep GST numbers consecutive per
          financial year. <em>Why:</em> reprints keep the same number
          and numbers are never reused. <em>How long:</em> while the
          app is installed. These rows contain no customer name,
          address or email, so they are kept as an accounting record
          after a customer-redaction request (part of the legal
          review noted above).
        </li>
        <li>
          <strong>Per-order GST corrections.</strong> If you enter a
          customer GSTIN for an order, or correct its place of supply
          with a reason, that correction is stored against the order
          ID/name. <em>Why:</em> so the next document for that order
          uses it. <em>How long:</em> until a customer-redaction
          request for that order, or shop-redaction.
        </li>
        <li>
          <strong>Issued invoices and credit notes.</strong> When an
          invoice or credit note is printed, exported, generated as a
          PDF or emailed, we store an exact snapshot of the issued
          document: items, amounts, taxes, the customer name, email,
          shipping/billing addresses (which can include phone),
          order note, tags, custom attributes, any GST correction,
          the refund for a credit note, and the template and store
          settings used. Issuing a corrected document stores a new
          version; old versions stay for old reprints.{" "}
          <em>Why:</em> a reprint is identical to what was issued,
          even if the order or template changes later, and invoices
          are accounting records. <em>How long:</em> while the app is
          installed, with no automatic expiry; deleted on
          shop-redaction after uninstall.{" "}
          <strong>
            Download issued copies you need before uninstalling
          </strong>{" "}
          (Documents page) — they cannot be recovered afterwards. On
          a customer-redaction request, customer name, addresses,
          email, phone, note, tags, custom attributes and GSTIN are
          removed from these snapshots; amounts, items and the order
          ID/name remain as the accounting record.
        </li>
        <li>
          <strong>Generated PDF/ZIP files.</strong> The file itself
          (which contains whatever the document shows, including
          customer details on invoices/packing slips; a combined
          batch file contains every order in the batch) plus metadata:
          order IDs/names, document type, template, status, failure
          reason, attempts and expiry. <em>Why:</em> download and
          email attachment. <em>How long:</em> deleted after your
          retention period in Settings (30 days by default) by the
          background worker or the scheduled cleanup; download links
          are signed and expire after 1 hour.
        </li>
        <li>
          <strong>Customer data-request exports.</strong> When
          Shopify sends a customer data request, we compile
          everything stored about that customer (the records above,
          issued copies and generated files) into a ZIP in private
          storage for the store account owner to download inside the
          app; Home shows a notice and, when email sending is
          configured, the owner is emailed a notice with no customer
          data and no download link. The export record itself stores
          only keyed fingerprints and record counts, not the
          customer&apos;s identifiers. <em>How long:</em> the export
          file and record are deleted 30 days after creation, on a
          customer-redaction request for that customer, and on
          shop-redaction.
        </li>
        <li>
          <strong>Pending shop-erasure record.</strong> If deleting a
          shop&apos;s stored files during shop-redaction fails, we
          record the shop domain/ID, the internal file keys still to
          delete, attempt count and a generic error category so the
          erasure can be retried. It contains no customer data and is
          deleted once erasure completes.
        </li>
        <li>
          <strong>Browser local storage.</strong> The Print station
          page keeps a random station ID, whether silent printing is
          on for that device, and the IDs of auto-print batches that
          device already printed; the Orders page keeps your last
          print setup for the shop. This stays in that browser&apos;s
          local storage until you clear it and contains no customer
          data.
        </li>
      </ul>

      <h2>What we process but do not store</h2>
      <p>
        To render a document, the app fetches order details from
        Shopify at print, export or email time — items, prices,
        taxes, discounts, refunds, fulfilments and tracking,
        product images/barcodes, fulfilment locations, and the
        customer name, addresses, phone and email shown on the
        document. Apart from the issued snapshots, generated files,
        email records and corrections listed above, that data is
        used to produce the document you asked for and is not saved
        to our database. Printed, downloaded and emailed documents
        contain whatever your template shows; handling those copies
        is up to you. When a PDF is generated, logo, signature and
        product image URLs are fetched from wherever they are hosted,
        so that host sees the request.
      </p>

      <h2>Who processes the data</h2>
      <ul>
        <li>
          <strong>Shopify</strong> — source of shop/order/customer
          data, authentication, billing, and the compliance webhooks
          (customer data request, customer redaction, shop
          redaction).
        </li>
        <li>
          <strong>Render</strong> — current hosting for the web app
          (and background worker when provisioned), including server
          logs. Logs contain shop domains and record counts, not
          document or export contents.
        </li>
        <li>
          <strong>Neon (Postgres database)</strong> — stores the
          database records listed above and the background job queue.
        </li>
        <li>
          <strong>Private S3-compatible file storage</strong> (for
          example Cloudflare R2 or AWS S3, as configured for the
          deployment) — stores generated PDF/ZIP files and customer
          data-request exports. If object storage is not configured,
          files fall back to the app server&apos;s local disk.
        </li>
        <li>
          <strong>Resend</strong> — email delivery, only when email
          sending is configured and you use document email: it
          receives the recipient address, subject, document HTML
          and/or PDF attachment, and the account-owner notice for a
          customer data request. Bounce/complaint status comes back
          from Resend and is stored as described above.
        </li>
        <li>
          <strong>Tawk.to</strong> — support chat, only when
          configured and only after you click &quot;Open support
          chat&quot; on the Help page (the script does not load on
          other pages). It receives your shop domain and shop name
          so support can identify your store, plus whatever you type
          into the chat. The app sends it no customer or order data.
        </li>
        <li>
          <strong>Error-alert webhook</strong> — only if the operator
          configures one: scrubbed error messages and context with
          personal-data fields removed.
        </li>
      </ul>
      <p>
        We do not sell personal data, use it for advertising, or
        share it with anyone else except as needed to run the app as
        described here or as required by law.
      </p>

      <h2>Retention and deletion</h2>
      <ul>
        <li>
          Records are kept while the app is installed so print
          history, reprints, issued copies and invoice numbers keep
          working, except generated files (your retention setting,
          30 days by default), customer data-request exports (30
          days), and recipient email addresses (cleared after
          sending, bouncing or final failure).
        </li>
        <li>
          When you uninstall, Shopify sessions are deleted and unsent
          recipient email addresses are cleared. Export issued
          copies before uninstalling if you need them for your
          records.
        </li>
        <li>
          When Shopify sends its shop-redaction request after
          uninstall, stored files are deleted first, then the shop
          record and everything under it — settings, templates,
          history, queues, presets, numbering, GST settings and
          corrections, issued documents and snapshots, email records
          and data-request exports — and any remaining sessions. If a
          file deletion fails, the failure is recorded without
          customer data and retried; database rows are kept until
          the files are gone.
        </li>
        <li>
          When Shopify sends a customer-redaction request, that
          customer&apos;s data-request exports, generated files for
          the listed orders, email jobs/messages, auto-print,
          automation and print-history entries, and per-order GST
          corrections are deleted, print-job order lists are scrubbed
          of those order IDs, and customer fields are removed from
          issued snapshots (amounts and items remain as an accounting
          record). Matching uses the exact order IDs Shopify lists
          and exact stored email addresses.
        </li>
        <li>
          When Shopify sends a customer data request, everything
          stored about that customer is compiled into an export the
          store account owner downloads inside the app (see above),
          so the merchant can pass it to the customer.
        </li>
      </ul>

      <h2>Security</h2>
      <p>
        Shopify webhooks are HMAC-verified, the app runs embedded in
        Shopify admin with Shopify-managed authentication, customer
        data-request exports can only be downloaded by the store
        account owner inside the app, generated-file download links
        are signed and expire after 1 hour, files are kept in
        private storage, and access is limited to the scopes the app
        requests (reading orders, products, locations, fulfilments
        and draft orders). No system is perfectly secure; tell us
        promptly if you suspect a problem.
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
            Customers should contact the merchant they bought from;
            Shopify forwards customer data and redaction requests to
            us through the merchant.
          </>
        ) : (
          "A support email address will be published here before launch. Customers should contact the merchant they bought from."
        )}
      </p>
      <p>
        <Link to="/">Back to {branding.appName}</Link>
      </p>
    </main>
  );
}
