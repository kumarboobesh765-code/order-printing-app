# Order Printing App (codename)

The print station for Shopify warehouses: bulk-print up to 500 orders in
parcel order (pick list first, then packing slip + invoice per order),
print by fulfilment for partial shipments, and reprint any single document
in one click. Final brand name TBD at launch — all branding lives in
`app/config/branding.ts`.

Phases 1–4 are built (see the phase notes below): embedded admin with a
single Shopify admin menu (`s-app-nav` — Home / Orders / Templates /
Print history / Print station / Plans / Settings, no in-app sidebar),
Orders with COD/prepaid + fulfilment filters, collated print setup
(documents incl. credit notes, all paper sizes, sort by courier/COD/SKU/
age, print by fulfilment), consolidated + per-order pick lists, template
gallery + named custom-template library, print history with
single-document reprint on every plan, saved presets, draft-order
printing, bulk ZIP export, custom invoice numbering, Shopify Billing
(Free/Basic visible; Pro is a hidden legacy tier), auto-print station
with print confirmation + optional silent printing, optional auto-email
invoices, a public landing page (`/`) and draft privacy page
(`/privacy`), a light orders-list GraphQL query (full details only at
print/export/station time), and CI on every push/PR.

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
  `read_orders, read_products, read_locations, read_fulfillments,
  read_draft_orders` (see `shopify.app.toml.example`). Adding
  `read_draft_orders` needs a new app version in the Dev Dashboard +
  merchant re-approval, and the Render `SCOPES` env must be updated to
  match when that version is released; until then the Draft orders
  section shows a scope banner and everything else keeps working.
  If CLI says the config file is missing, copy the template first:
  `Copy-Item shopify.app.toml.example shopify.app.toml` then re-run
  `npm run dev` / `shopify app config link`.

Success looks like: the app opens embedded in your dev store admin with
the single Shopify admin menu (`s-app-nav`: Home / Orders /
Templates / Print history / Print station / Plans / Settings — there is
no second in-app sidebar), and the Orders lists your dev store
orders. Select a few orders → Print →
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
- Support email comes from the `SUPPORT_EMAIL` env var — there is no
  hard-coded placeholder. When it is missing/invalid, no support
  address is shown and development builds display a clear setup
  warning (landing, `/privacy`, Settings) plus a server log warning;
  production shows neutral "not configured" copy. Set the real inbox
  in `.env` / Render before launch.

## Verify locally

```powershell
npm run test:smoke   # smoke tests with mock orders/admin (no Shopify needed)
npm run build
npm run lint
npm run typecheck
```

CI (`.github/workflows/ci.yml`) runs the same four checks on every push
and pull request: `npm ci`, `prisma generate` (placeholder
`DATABASE_URL`, no database contacted), lint, typecheck, smoke, build.
Keep CI green before pushing to `main` — Render auto-deploys `main`.

## Structure

- `app/routes/_index/route.tsx` — public landing page (real feature /
  Free+Basic pricing copy; Pro hidden, never advertised)
- `app/routes/privacy.tsx` — public `/privacy` page (**draft** for
  review, written from actual storage; keep in sync with the schema)
- `app/routes/app.tsx` — embedded shell: single `s-app-nav` admin menu
- `app/routes/app._index.tsx` — dashboard / onboarding checklist
- `app/routes/app.orders.tsx` — Orders: To print / COD to print /
  Printed / All tabs + search, sticky print bar, Change panel
- `app/routes/app.drafts.tsx` — draft orders (own page, via More menu)
- `app/routes/app.print.tsx` — records PrintJob, returns collated print
  view (full order details fetched by ID here)
- `app/routes/app.export.tsx` — bulk ZIP export (full details by ID)
- `app/routes/app.station.tsx` — auto-print station (confirmation +
  optional silent printing; prints via `/app/print`)
- `app/routes/app.templates.tsx` — 3-step setup: free design gallery
  (Classic / Modern Minimal / Bold Header / Compact Thermal / Elegant
  Serif, one-click apply, live mini previews), store details, paper +
  live preview; named template library + custom HTML/Liquid editor
- `app/routes/app.history.tsx` — print jobs, single-document reprint
- `app/routes/app.plans.tsx` — Free/Basic plans (Pro only when already
  on it), Shopify Billing
- `app/routes/app.settings.tsx` — print defaults, auto-print/auto-email,
  plan/usage, support contact
- `app/routes/webhooks.*.tsx` — webhook handlers (see Webhooks below)
- `app/routes/cron.email-retry.tsx` — `GET /cron/email-retry` (Bearer
  `CRON_SECRET`)
- `app/lib/documents.ts` — invoice / packing slip / pick list / credit
  note rendering, print CSS (all paper sizes), real Code128 barcode + QR
- `app/lib/orders.server.ts` — GraphQL fetching: light queue queries,
  full by-ID queries for print/export/station/email, COD detection,
  query-cost logging, THROTTLED retry
- `app/lib/support.ts` / `support.server.ts` — `SUPPORT_EMAIL`
  resolution + development setup warning
- `app/config/branding.ts` / `app/config/plans.ts` — brand + pricing
  config (support email is env, not branding)
- `prisma/schema.prisma` — Shop (settings/plan), PrintJob +
  PrintJobItem (history; order IDs/names + staff `createdBy` email
  only, no customer PII), TemplatePreset, SavedPreset, AutoPrintJob,
  InvoiceEmailJob (customer email only until the invoice is sent),
  InvoiceNumberAssignment (+ Session).

## Phase 2 (billing, auto-print, auto-email)

- Plans (2026-12-23): Free $0 (50 printed orders/mo hard stop,
  auto-print included, small app branding on documents, no merchant
  logo), Basic $6.99/mo (unlimited orders, bulk print, logo, no
  branding). Pro $14.99/mo is a legacy tier hidden from new customers:
  the Plans page offers only Free/Basic unless a shop is already on
  Pro, in which case Pro shows as its current plan. Print history +
  reprints are included on every plan and never count against usage;
  the print route verifies a
  reprint against the shop's print history so `isReprint` cannot bypass
  the Free limit. Paid plans: 14-day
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
  jobs; the Print station page (`/app/station`) polls every 15s while
  left open. Each device has a station id; jobs are atomically claimed
  (queued -> printing, claim token embeds the station id) before
  printing, so another station's batch neither blocks nor can be
  printed by this one. Printing uses a hidden iframe (fallback: print
  tab). When the dialog closes the batch moves to
  `awaiting_confirmation` and the station asks "Did these print?"
  (afterprint fires for Cancel too — it is not proof of printing):
  Yes = done, No = queued again. Awaiting batches never block newer
  orders, are never auto-reprinted, and stay visible after a reload.
  A print error releases the batch via its claim token to `failed`
  with the message + Retry; newer orders continue on the next poll.
  Optional per-device silent printing (localStorage, off by default)
  is for Chrome launched with `--kiosk-printing` (Windows/Mac setup on
  the station page): no dialog, marked done on afterprint, with a jam
  warning since the app cannot detect printer problems. Stale claims
  (>10 min) requeue, capped at 5 attempts then failed with a Retry
  button.
  The app self-registers the `orders/create` webhook via Admin GraphQL
  on load (`app/lib/webhooks.server.ts`, cached per shop) — no Dev
  Dashboard version release or Shopify CLI needed. The TOML subscription
  in `shopify.app.toml.example` remains as documentation/fallback.
- Auto-email invoice: optional Resend. Set `RESEND_API_KEY` (+ optional
  `EMAIL_FROM`) in Render env; without it jobs queue as pending and
  send once the key exists. Failures retry with backoff (1m/5m/15m/
  1h, max 5 attempts) on webhook/station/home loads, or via cron:
  `GET /cron/email-retry` with `Authorization: Bearer $CRON_SECRET`.
  A job stuck in `sending` for over 10 minutes is recovered to
  `failed` and retried on the same backoff; sends carry a Resend
  `Idempotency-Key` (the job id) so a retry cannot deliver twice.
  Recipient email is cleared on send, terminal failure (including
  exhausted stuck jobs), uninstall, and customers/redact.
- Barcode (Code128, order name) + QR are real/scannable.

## Competitor-gap features (2026-12-23, phases 2–3)

- Credit notes: orders with refunds show a Refunded badge in the
  queue; tick "Credit note (refunds)" in print setup to print one
  credit note per refund (items/shipping/tax rows reconcile to
  Shopify's total refunded). Custom Liquid template supported.
  Reprintable from Print history like any document.
- Draft orders: `/app/drafts` lists open / invoice-sent drafts and
  prints invoice / packing slip for them. Draft invoices are titled
  "Draft invoice" with the draft name and never get (or consume) a
  custom invoice number. Needs the
  `read_draft_orders` scope: add it in a NEW app version in the Dev
  Dashboard, update the Render `SCOPES` env to match, and re-approve
  on the store. Until then the section shows a scope banner and
  everything else keeps working (graceful degradation).
- Bulk ZIP export: "Export ZIP" in print setup downloads the selected
  documents as one HTML file per order/document + `index.html`.
  Counts against plan usage like printing and is recorded in history.
- Custom invoice numbering + bank details: Templates settings
  (prefix, sequence start, bank transfer details). Numbers allocate
  once per issued order on first invoice print/export (drafts are
  skipped) and stay stable on reprints
  (`InvoiceNumberAssignment` table; migration
  `20261223190000_invoice_numbering`). Bank details print on invoices.

## Known limits

- Print output is browser print (HTML + print CSS), not generated PDF.
- Orders cursor-paginates (250/page) up to 500 matching orders
  using the light query; selection/print batches support up to 500
  orders (full details fetched by ID at print time). Paper sizes: A4,
  A5, Letter, Legal, 4x6 thermal label, 3x5 label, 80mm receipt, 76mm
  receipt roll, 58mm thermal (compact stacked layout on small/roll
  formats).
- COD detection is heuristic (gateway names, tags, outstanding amount).

## Phase 4 (public pages, support email, light queue query)

- Public landing `/` replaces the Shopify template placeholder with
  real copy for existing features only. Pricing renders from
  `visiblePlansFor(null)` in `app/config/plans.ts`, so only Free and
  Basic are offered — Pro ($14.99) is a hidden legacy tier shown only
  to shops already on it. Copy states the actual behaviour: print
  history + reprints on every plan (never count against usage),
  auto-print batches ask "Did these print?" after the dialog closes,
  and silent printing is optional, per-device, off by default
  (Chrome `--kiosk-printing`; no dialog, no confirmation, jams cannot
  be detected).
- Public `/privacy` is a **draft for review** (marked as such on the
  page) based on actual storage: shop/template/print settings, order
  IDs/names in print history + auto-print queue + invoice numbering,
  staff email in `PrintJob.createdBy`, customer email in
  `InvoiceEmailJob` only until the invoice is sent (cleared on send,
  terminal failure, uninstall, customer redact), Shopify session data,
  and Print-station localStorage. Order/customer details are fetched
  from Shopify at print/export/email time and not persisted beyond
  those records. Final name, support address and legal review are
  still pending before launch.
- `SUPPORT_EMAIL` env var is the only source of the support address
  (landing, privacy, Settings). Missing/invalid (including
  `example.*` placeholders): no address shown, clear setup warning in
  development, neutral copy in production. The old
  hard-coded placeholder address is gone.
- Orders list uses a **light GraphQL query**
  (`fetchQueueOrders` / `fetchQueueDraftOrders` in
  `app/lib/orders.server.ts`): status, tags, gateways, totals/
  outstanding, customer name only, courier, item quantities,
  fulfilment count, refund count/total — enough for queue filters,
  COD amounts and the refund badge. Full order
  details (addresses, line pricing, fulfilment/refund line items) are
  fetched by ID only for printing, ZIP export, the print station
  (via `/app/print`), history reprints and invoice email
  (`fetchPrintableByIds` / `fetchOrdersByIds`).
- Every order GraphQL query logs Shopify's `requestedQueryCost`
  (plus actual cost / available bucket when returned) as
  `[graphql] <Operation> requestedQueryCost=…` — variables are never
  logged. `THROTTLED` responses (error code or HTTP 429) retry up to
  3 times after a delay derived from `throttleStatus`
  (wait until the bucket refills to the requested cost, clamped
  250ms–10s; exponential backoff without cost data), then fail with a
  clear throttled message. Non-throttle errors fail fast. All queries
  through this helper are read-only, so retries are safe.

## Environment variables

| Variable | Required | Purpose |
|---|---|---|
| `SHOPIFY_API_KEY` | yes | App client ID (Dev Dashboard) |
| `SHOPIFY_API_SECRET` | yes | App client secret — Render/`.env` only, never commit/chat |
| `SHOPIFY_APP_URL` | yes (deployed) | Public app URL, no trailing slash; also the `orders/create` webhook base |
| `SCOPES` | yes | Must match the released app version (see Scopes) |
| `DATABASE_URL` | yes | Neon Postgres connection string (`?sslmode=require`) |
| `NODE_ENV` | set by host/Docker | `production` on Render; anything else = development warnings |
| `SUPPORT_EMAIL` | before launch | Real support inbox shown on landing/privacy/Settings |
| `BILLING_TEST` | staging | Test charges unless `false` (set `false` only at public launch) |
| `RESEND_API_KEY` | optional | Enables auto-email invoices; without it jobs queue pending |
| `EMAIL_FROM` | optional | From address for invoice email (Resend-verified domain) |
| `CRON_SECRET` | optional | Bearer secret for `GET /cron/email-retry`; endpoint disabled until set |
| `DEV_PLAN_OVERRIDE` | dev only | `basic`/`pro` (legacy `starter`/`growth`) forces a plan for testing; ignored when `BILLING_TEST=false`, never persisted |
| `SHOP_CUSTOM_DOMAIN` | optional | Extra custom shop domain passed to the Shopify app config |
| `HOST` / `PORT` | host-provided | Bind address/port for `react-router-serve` (Render injects `PORT`) |

`render.yaml` declares the deployed subset (secrets as `sync: false`,
entered in the Render dashboard). Local `.env` is managed by Shopify
CLI during `npm run dev` plus any of the above you set yourself.

## Scopes

Requested scopes (`shopify.app.toml.example`): `read_orders`,
`read_products`, `read_locations`, `read_fulfillments`,
`read_draft_orders`. The deployed Render `SCOPES` env currently omits
`read_draft_orders`: releasing it needs a new Dev Dashboard app
version with the scope, updating Render `SCOPES` to match, and
merchant re-approval. Until then draft printing degrades to a banner
and the rest of the app keeps working. Keep the TOML, the Dev
Dashboard version and `SCOPES` in sync whenever scopes change.

## Webhooks

Declared in `shopify.app.toml.example` (API version 2026-10), handlers
in `app/routes/webhooks.*.tsx`, all HMAC-verified via
`authenticate.webhook`:

- `orders/create` — enqueues auto-print + auto-email jobs
  (idempotent upserts). Also self-registered via Admin GraphQL on app
  load (`app/lib/webhooks.server.ts`), so no CLI/version release is
  needed for this one; the TOML entry is documentation/fallback.
- `app/uninstalled` — deletes sessions, clears unsent customer
  emails, marks the shop uninstalled.
- `app/scopes_update` — updates the stored session scopes.
- `customers/data_request` — logs how many pending invoice-email jobs
  are held for the customer (no customer names/addresses are stored).
- `customers/redact` — deletes the customer's invoice-email jobs and
  related auto-print/print-history entries for the listed orders.
- `shop/redact` — deletes the shop record (cascades to settings,
  history, queues, presets, invoice numbers) and sessions.

Verify the compliance-topic subscriptions are present in the Dev
Dashboard app configuration before launch; only `orders/create` is
self-registered by the app.
