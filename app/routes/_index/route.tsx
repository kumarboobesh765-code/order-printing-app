import type { LoaderFunctionArgs, MetaFunction } from "react-router";
import { redirect, Form, Link, useLoaderData } from "react-router";

import { branding } from "../../config/branding";
import { TRIAL_DAYS, visiblePlansFor } from "../../config/plans";
import { getSupportContact } from "../../lib/support.server";
import { login } from "../../shopify.server";
import { getPdfAvailability } from "../../lib/pdf-availability.server";
import { planFeaturesForPdfAvailability } from "../../lib/pdf";

import styles from "./styles.module.css";

// Public landing page (outside the embedded admin). Copy lists only
// features that exist in the app today; pricing comes from
// config/plans.ts via visiblePlansFor(null): Free / Basic / Pro.

export const meta: MetaFunction = () => [
  { title: `${branding.appName} — bulk order printing for Shopify` },
  {
    name: "description",
    content:
      "Bulk-print Shopify pick lists, packing slips, invoices and credit notes in parcel order, auto-print new orders at a print station, and reprint any single document from print history.",
  },
];

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const url = new URL(request.url);

  if (url.searchParams.get("shop")) {
    throw redirect(`/app?${url.searchParams.toString()}`);
  }

  const pdfAvailable = (await getPdfAvailability()).available;
  return {
    showForm: Boolean(login),
    // All three plans for new customers. PDF claim only while a
    // worker heartbeat + shared S3 prove PDF actually works.
    plans: visiblePlansFor(null).map((plan) => ({
      handle: plan.handle,
      name: plan.name,
      priceUsd: plan.priceUsd,
      features: planFeaturesForPdfAvailability(plan.features, pdfAvailable),
    })),
    trialDays: TRIAL_DAYS,
    support: getSupportContact(),
  };
};

const FEATURES: Array<{ title: string; text: string }> = [
  {
    title: "Bulk print in parcel order",
    text: "Select up to 500 orders and print one collated batch — pick list first, then packing slip and invoice per order, in the order you pack. Filter by fulfilment, COD or prepaid, search or tag; sort by courier, COD first, SKU or order age.",
  },
  {
    title: "COD and partial shipments handled",
    text: "COD orders show the amount to collect on the queue and the documents. Print by fulfilment prints only the items in each shipment; receipts, proforma invoices and delivery notes are built in, and refunded orders can print a credit note per refund.",
  },
  {
    title: "Auto-print new orders",
    text: "Included on every plan, including Free. Leave the Print station page open in the warehouse and new Orders up to print there. Each batch opens the print dialog and then asks “Did these print?” — a cancelled dialog is never marked as printed, and “No” puts the batch back in the queue.",
  },
  {
    title: "Optional silent printing",
    text: "For a dedicated station computer, silent printing (off by default, set per device) sends batches straight to the default printer using Chrome's kiosk-printing mode — no dialog and no confirmation question. Test it with one order first: the app cannot detect printer jams.",
  },
  {
    title: "Reprint any single document",
    text: "Print history and one-click single-document reprints are included on every plan, including Free — printer jam halfway through a batch never means reprinting the whole batch. Issued invoices and credit notes reprint exactly as issued, even after the order or template changes. Reprints never count against your monthly usage.",
  },
  {
    title: "Templates without code — or with it",
    text: "Five built-in designs, your store details, tax number, bank details, custom invoice numbering, barcodes and QR codes, plus a named template library with an HTML/Liquid-style editor for full control. Paper sizes from A4/A5/Letter/Legal to 4×6 labels and 58–80mm receipt printers.",
  },
  {
    title: "Presets and ZIP export",
    text: "Save a print setup (documents, paper, sort) as a one-click preset for the morning batch, or export the selected documents as a ZIP with one HTML file per document.",
  },
  {
    title: "No surprise charges",
    text: "The Free plan hard-stops at its monthly limit instead of auto-charging you. You upgrade explicitly, only if you want to.",
  },
];

export default function App() {
  const { showForm, plans, trialDays, support } = useLoaderData<typeof loader>();

  return (
    <div className={styles.index}>
      <div className={styles.content}>
        <header className={styles.hero}>
          <h1 className={styles.heading}>
            {branding.appName}: the print station for Shopify warehouses
          </h1>
          <p className={styles.text}>
            Bulk-print pick lists, packing slips and invoices in parcel
            order, auto-print new orders as they arrive, and reprint any
            single document in one click — instead of opening orders one
            by one.
          </p>
          {showForm && (
            <Form className={styles.form} method="post" action="/auth/login">
              <label className={styles.label}>
                <span>Shop domain</span>
                <input
                  className={styles.input}
                  type="text"
                  name="shop"
                  placeholder="my-shop-domain.myshopify.com"
                />
              </label>
              <button className={styles.button} type="submit">
                Log in
              </button>
            </Form>
          )}
        </header>

        <section aria-label="Features">
          <ul className={styles.list}>
            {FEATURES.map((feature) => (
              <li key={feature.title}>
                <strong>{feature.title}</strong>. {feature.text}
              </li>
            ))}
          </ul>
        </section>

        <section aria-label="Pricing" className={styles.pricing}>
          <h2 className={styles.sectionHeading}>Pricing</h2>
          <div className={styles.plans}>
            {plans.map((plan) => (
              <article key={plan.handle} className={styles.plan}>
                <h3 className={styles.planName}>{plan.name}</h3>
                <p className={styles.planPrice}>
                  {plan.priceUsd === 0
                    ? "Free"
                    : `$${plan.priceUsd.toFixed(2)}/month`}
                </p>
                {plan.priceUsd > 0 ? (
                  <p className={styles.planNote}>
                    {trialDays}-day free trial, billed through Shopify.
                  </p>
                ) : (
                  <p className={styles.planNote}>
                    Hard stop at the limit — never auto-charged.
                  </p>
                )}
                <ul className={styles.planFeatures}>
                  {plan.features.map((feature) => (
                    <li key={feature}>{feature}</li>
                  ))}
                </ul>
              </article>
            ))}
          </div>
        </section>

        <footer className={styles.footer}>
          {support.setupWarning ? (
            <p className={styles.warning} role="alert">
              {support.setupWarning}
            </p>
          ) : null}
          <p>
            {support.email ? (
              <>
                Questions? Email{" "}
                <a href={`mailto:${support.email}`}>{support.email}</a>.{" "}
              </>
            ) : null}
            <Link to="/privacy">Privacy policy</Link>
          </p>
        </footer>
      </div>
    </div>
  );
}
