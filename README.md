# Order Printing App (codename)

The print station for Shopify warehouses: bulk-print up to 500 orders in
parcel order (pick list first, then packing slip + invoice per order),
print by fulfilment for partial shipments, and reprint any single document
in one click. Final brand name TBD at launch — all branding lives in
`app/config/branding.ts`.

Phase 1 (this build): embedded admin, orders queue with COD/prepaid +
fulfilment filters, collated print setup (documents, A4/Letter/4×6 thermal,
sort by courier/COD/SKU/age), consolidated + per-order pick lists, no-code
templates, print history with single-document reprint, saved presets,
settings/defaults. Billing, auto-print, and auto-email are Phase 2 (plan
constants + usage counting already in `app/config/plans.ts`).

## Cloud staging (preferred — no local server)

Deployed on Render (free) + Neon Postgres (free); pushes to GitHub `main`
auto-deploy. Full step-by-step: [DEPLOY.md](DEPLOY.md). The database is
PostgreSQL everywhere now — local dev needs a Postgres `DATABASE_URL`
(e.g. a free Neon dev branch in `.env`), or just test on cloud staging.

## Windows setup (Ajith, local dev only)

Prereqs: Node 22+ and Shopify CLI (`npm i -g @shopify/cli`), logged in to
your Partner account.

```powershell
cd C:\Shopifyapp
git clone <private-repo-url> order-printing-app
cd order-printing-app
npm install
npx prisma generate
npx prisma migrate deploy
npm run dev
```

On first `npm run dev`, Shopify CLI asks to link/create the app:

- Create a **new app** named **Order Printing Dev** (or link the existing
  one if already created in the Partner Dashboard).
- Pick your dev store when prompted and install the app on it.
- Scopes are read from `shopify.app.toml`:
  `read_orders, read_products, read_locations, read_fulfillments`.
  If CLI says the config file is missing, copy the template first:
  `Copy-Item shopify.app.toml.example shopify.app.toml` then re-run
  `npm run dev` / `shopify app config link`.

Success looks like: the app opens embedded in your dev store admin with
Home / Orders queue / Templates / Print history / Settings in the nav, and
the orders queue lists your dev store orders. Select a few orders → Print →
a new tab opens with the collated documents and the print dialog.

Later updates:

```powershell
cd C:\Shopifyapp\order-printing-app
git pull
npm install
npx prisma generate
npx prisma migrate deploy
npm run dev
```

## Config & secrets

- `shopify.app.toml` (linked, contains client_id/URLs) is **gitignored** —
  it stays on each machine. `shopify.app.toml.example` is the committed
  template.
- `.env` is gitignored and created/managed by Shopify CLI during dev.
  Never commit it, and never paste API secrets into chat.
- Database is Neon Postgres via `DATABASE_URL` (Render env var in cloud;
  `.env` locally). Never commit a connection string.

## Verify locally

```powershell
npm run test:smoke   # document rendering smoke test with mock orders
npm run build
npm run lint
npm run typecheck
```

## Structure

- `app/routes/app._index.tsx` — dashboard / onboarding checklist
- `app/routes/app.orders.tsx` — orders queue + print setup + presets
- `app/routes/app.print.tsx` — records PrintJob, returns collated print view
- `app/routes/app.templates.tsx` — 3-step setup: free design gallery
  (Classic / Modern Minimal / Bold Header / Compact Thermal / Elegant
  Serif, one-click apply, live mini previews), store details, paper +
  live preview; custom HTML/Liquid editor below
- `app/routes/app.history.tsx` — print jobs, single-document reprint
- `app/routes/app.settings.tsx` — print defaults, plan/usage
- `app/lib/documents.ts` — invoice / packing slip / pick list rendering,
  print CSS (A4 / Letter / 4×6), real Code128 barcode + QR
- `app/lib/orders.server.ts` — GraphQL order fetching, COD detection
- `app/config/branding.ts` / `app/config/plans.ts` — brand + pricing config
- `prisma/schema.prisma` — Shop, PrintJob, PrintJobItem, TemplatePreset,
  SavedPreset (+ Session). Print history stores order IDs/names only, no
  customer PII.

## Phase 2 (billing, auto-print, auto-email)

- Plans (2026-12-23): Free $0 (50 printed orders/mo hard stop,
  auto-print included, 1 printer, small app branding on documents, no
  merchant logo), Basic $6.99/mo (unlimited orders, bulk print, logo,
  no branding, 1 printer), Pro $14.99/mo (unlimited printers, print
  rules placeholder/gating, reprint history). Paid plans: 14-day
  trial, Shopify Billing. Legacy Starter/Growth handles and
  subscription names map to Basic/Pro (`starter`->`basic`,
  `growth`->`pro`) so existing DB rows keep working.
  `BILLING_TEST` env: test charges unless set to `false` (launch only).
  Billing API needs public (Shopify App Store) distribution in Dev
  Dashboard; before that, Plans shows a "Billing isn't available yet"
  banner instead of erroring. For pre-launch testing of paid features,
  set `DEV_PLAN_OVERRIDE=basic|pro` (legacy `starter|growth` accepted;
  dev only — ignored when `BILLING_TEST=false`, never persisted;
  remove to restore real plan).
- Auto-print (all plans incl. Free): `orders/create` webhook queues
  jobs; the Print
  station page (`/app/station`) polls and prints while left open.
  Jobs are atomically claimed (queued -> printing) before printing and
  marked done on print success, so reloads/next orders never reprint;
  stale claims (>10 min) requeue, capped at 5 attempts then failed
  with a Retry button.
  The app self-registers the `orders/create` webhook via Admin GraphQL
  on load (`app/lib/webhooks.server.ts`, cached per shop) — no Dev
  Dashboard version release or Shopify CLI needed. The TOML subscription
  in `shopify.app.toml.example` remains as documentation/fallback.
- Auto-email invoice: optional Resend. Set `RESEND_API_KEY` (+ optional
  `EMAIL_FROM`) in Render env; without it jobs queue as pending and
  send once the key exists. Failures retry with backoff (1m/5m/15m/
  1h/4h, max 5 attempts) on webhook/station/home loads, or via cron:
  `GET /cron/email-retry` with `Authorization: Bearer $CRON_SECRET`.
  Recipient email is cleared on send, terminal failure, uninstall,
  and customers/redact.
- Barcode (Code128, order name) + QR are real/scannable.

## Competitor-gap features (2026-12-23)

- Credit notes: orders with refunds show a Refunded badge in the
  queue; tick "Credit note (refunds)" in print setup to print one
  credit note per refund (items/shipping/tax rows reconcile to
  Shopify's total refunded). Custom Liquid template supported.
  Reprintable from Print history like any document.
- Draft orders: queue section lists open / invoice-sent drafts and
  prints invoice / packing slip for them. Needs the
  `read_draft_orders` scope: add it in a NEW app version in the Dev
  Dashboard, update the Render `SCOPES` env to match, and re-approve
  on the store. Until then the section shows a scope banner and
  everything else keeps working (graceful degradation).
- Bulk ZIP export: "Export ZIP" in print setup downloads the selected
  documents as one HTML file per order/document + `index.html`.
  Counts against plan usage like printing and is recorded in history.
- Custom invoice numbering + bank details: Templates settings
  (prefix, sequence start, bank transfer details). Numbers allocate
  once per order on first invoice print/export and stay stable on
  reprints (`InvoiceNumberAssignment` table; migration
  `20261223190000_invoice_numbering`). Bank details print on invoices.

## Known limits

- Print output is browser print (HTML + print CSS), not generated PDF.
- Orders queue cursor-paginates (250/page) up to 500 matching orders;
  selection/print batches support up to 500 orders. Paper sizes: A4, A5, Letter, Legal, 4x6 thermal label, 3x5 label,
  80mm receipt, 76mm receipt roll, 58mm thermal (compact stacked
  layout on small/roll formats).
- COD detection is heuristic (gateway names, tags, outstanding amount).
