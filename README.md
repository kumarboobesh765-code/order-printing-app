# Prinvera

The print station for Shopify warehouses: bulk-print up to 500 orders in
parcel order (pick list first, then packing slip + invoice per order),
print by fulfilment for partial shipments, and reprint any single document
in one click. Final name **Prinvera** (chosen 2026-12-25; Packora rejected after close packaging/printing conflicts were found); repo,
dev store and dev app keep their `order-printing-*` / "Order
Printing Dev" names. All branding lives in `app/config/branding.ts`.

All build phases are in code (see the phase notes below and
`docs/AUDIT.md` for what is verified vs still needs live testing):
embedded admin with a single Shopify admin menu (`s-app-nav` — Home /
Orders / Documents / Templates / Automations / Plans / Settings, no
in-app sidebar),
Orders with COD/prepaid + fulfilment filters, collated print setup
(documents incl. receipts, proformas, delivery notes and credit
notes, all paper sizes, sort by courier/COD/SKU/
age, print by fulfilment), consolidated + per-order pick lists, template
gallery + named custom-template library, print history with
single-document reprint on every plan, draft-order
printing, bulk ZIP export, custom invoice numbering, Shopify Billing (Free/Basic/Pro all visible), automations + document
email, GST invoices, a public landing page (`/`) and draft privacy page
(`/privacy`), a light orders-list GraphQL query (full details only at
print/export/station time). A CI workflow
(`.github/workflows/ci.yml`) is in the repo; it starts running once
the workflow file is on GitHub (push needs workflow permission —
see `docs/PROGRESS.md`).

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
Documents / Templates / Automations / Plans / Settings — there is
no second in-app sidebar), and the Orders lists your dev store
orders. Select a few orders → Print → the **Print N orders** dialog
opens (templates, paper, More options) → **Print N documents** opens
the browser print window with the collated documents.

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

CI (`.github/workflows/ci.yml`) is set up to run the same four checks
on every push and pull request: `npm ci`, `prisma generate`
(placeholder `DATABASE_URL`, no database contacted), lint, typecheck,
smoke, build. Until the workflow file is on GitHub and its first run
is green, run the four checks locally before pushing to `main` —
Render auto-deploys `main`.

## Structure

- `app/routes/_index/route.tsx` — public landing page (real feature /
  Free/Basic/Pro pricing copy)
- `app/routes/privacy.tsx` — public `/privacy` page (**draft** for
  review, written from actual storage; keep in sync with the schema)
- `app/routes/app.tsx` — embedded shell: single `s-app-nav` admin menu
- `app/routes/app._index.tsx` — dashboard / onboarding checklist
- `app/routes/app.orders.tsx` — Orders: opens on All (unfulfilled +
  fulfilled + printed, newest first, Printed badge on printed rows),
  then To print / COD to print / Printed tabs + search (Enter
  searches immediately), 50 orders at a time with Load more
  (selection kept), one sticky top bar that swaps tabs + search for
  select-all / "N selected" / Clear / Print (same height, no bottom
  print bar, no Change panel); Print opens the print dialog and
  the route also saves print presets
- `app/components/orders/print-dialog.tsx` — Polaris `s-modal`
  print dialog ("Print N orders"); `app/lib/print-dialog.ts` —
  pure grouping/document-count/validation/preset logic
- `app/routes/app.drafts.tsx` — draft orders (own page, via More menu)
- `app/routes/app.print.tsx` — records PrintJob, returns collated print
  view (full order details fetched by ID here)
- `app/routes/app.export.tsx` — bulk ZIP export (full details by ID)
- `app/routes/app.station.tsx` — auto-print station (confirmation +
  optional silent printing; prints via `/app/print`)
- `app/routes/app.templates.tsx` — 3-step setup: free design gallery
  (Classic / Modern Minimal / Bold Header / Compact Thermal / Elegant
  Serif, one-click apply, live mini previews), store details, paper +
  live preview; named template library, visual block editor
  (draft/publish/versions, 12 presets) + custom HTML/Liquid editor
- `app/routes/app.history.tsx` — print jobs, single-document reprint
- `app/routes/app.plans.tsx` — Free/Basic/Pro plans (Pro
  on it), Shopify Billing
- `app/routes/app.settings.tsx` — print defaults, auto-print/auto-email,
  plan/usage, support contact
- `app/routes/webhooks.*.tsx` — webhook handlers (see Webhooks below)
- `app/routes/cron.email-retry.tsx` — `GET /cron/email-retry` (Bearer
  `CRON_SECRET`)
- `app/lib/documents.ts` — invoice / packing slip / pick list / credit
  note / receipt / proforma / delivery note rendering (several
  templates per order), print CSS (all paper sizes, every design
  scoped per document, repeated table headers), real Code128 + QR
- `app/lib/document-snapshot.ts` / `issued-documents.server.ts` —
  issued invoice/credit-note snapshots (exact data, correction
  versions, one credit note per shop+refund, redact scrubbing)
- `app/lib/printable-templates.ts` — shared printable-template
  registry (`listPrintableTemplates`), selection validation/defaults
- `app/lib/css-scope.ts` — scopes a custom template's `<style>` to its
  own document so designs in one batch don't affect each other
- `app/lib/orders.server.ts` — GraphQL fetching: light queue queries,
  full by-ID queries for print/export/station/email, COD detection,
  query-cost logging, THROTTLED retry
- `app/lib/support.ts` / `support.server.ts` — `SUPPORT_EMAIL`
  resolution + development setup warning
- `app/config/branding.ts` / `app/config/plans.ts` — brand + pricing
  config (support email is env, not branding)
- `prisma/schema.prisma` — Shop (settings/plan), PrintJob +
  PrintJobItem (history; order IDs/names + staff `createdBy` email
  only), TemplatePreset, SavedPreset, AutoPrintJob, InvoiceEmailJob
  (customer email only until the invoice is sent),
  InvoiceNumberAssignment, Document (generated files + canonical
  issued invoice/credit notes) and DocumentSnapshot (exact issued
  data incl. customer details as issued; scrubbed on
  customers/redact, cascaded on shop/redact) (+ Session).

## Phase 2 (billing, auto-print, auto-email)

- Plans (2026-12-23): Free $0 (50 printed orders/mo hard stop,
  auto-print included, small app branding on documents, no merchant
  logo), Basic $6.99/mo (unlimited orders, bulk print, logo, no
  branding, PDF generation + bulk download), Pro $14.99/mo (GST,
  visual editor, automations, auto-email, reports) — all three plans
  visible since Phase 7 (2026-12-24). Feature gates live in
  `app/config/plans.ts`; downgrading keeps issued-document access. Print history +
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
  Shopify's total refunded, incl. partial and shipping-only refunds
  and tax-inclusive orders). Each credit note is numbered
  `CN-<refund id>`, linked to the original invoice number (allocated
  if the credit note is the first issued document), and unique per
  shop+refund in the DB. Custom Liquid template supported.
  Reprintable from Print history like any document.
- Draft orders: `/app/drafts` lists open / invoice-sent drafts and
  prints proforma / invoice / packing slip for them. Draft invoices are titled
  "Draft invoice" with the draft name and never get (or consume) a
  custom invoice number. Needs the
  `read_draft_orders` scope: add it in a NEW app version in the Dev
  Dashboard, update the Render `SCOPES` env to match, and re-approve
  on the store. Until then the section shows a scope banner and
  everything else keeps working (graceful degradation).
- Bulk ZIP export: "Export ZIP" (Orders → More) downloads the selected
  documents as one HTML file per order/document + `index.html`.
  Counts against plan usage like printing and is recorded in history.
- Custom invoice numbering + bank details: Templates settings
  (prefix, sequence start, bank transfer details). Numbers allocate
  once per issued order on first invoice/credit-note issue (drafts
  and proformas never get or consume a number; receipts and delivery
  notes only reference an already-issued number) and stay stable on
  reprints
  (`InvoiceNumberAssignment` table; migration
  `20261223190000_invoice_numbering`). Bank details print on invoices.

## Multi-template print/export (Task 1, 2026-12-23)

- `listPrintableTemplates(settings)` (`app/lib/printable-templates.ts`)
  is the shared registry: every gallery design for every document
  type (`builtin:invoice:classic`, `builtin:receipt:modern`, …) plus
  every custom library template (`custom:<libraryId>`), each
  `{id, name, documentType, kind, enabled}`. Enabled = shown when
  printing (Task 2, below).
- `/app/print` and `/app/export` accept several `templateIds`; each
  selected template renders per order. The old `documents` input
  still works (auto-print, drafts, presets, history, emails): it
  prints each type's current default (applied custom template, else
  the current gallery design). Sending both unions them (explicit
  templates + defaults for uncovered document types). The server
  validates ids against the shop's enabled templates and rejects
  unknown/deleted/disabled/other-shop ids with a clear message; HTML
  from the browser is never accepted.
- Collation: combined pick lists print once per selected pick-list
  template before the orders; per order the order is pick list
  (per-order mode), packing slip, delivery note, invoice, receipt,
  proforma, credit note. Built-in
  theme CSS and custom `<style>` are scoped per document. The same
  assigned invoice number shows on every invoice template, and usage
  counts orders, not documents/templates.
- `PrintJobItem.templateId` / `templateName` (nullable, migration
  `20261223210000_print_job_item_template`) record what printed.
  History reprints use the same template; a deleted/disabled
  template is named there and the reprint offers the current default
  (server-validated fallback). Legacy items reprint by document type.
- A custom template that fails to render is never silently replaced:
  print/export return 422 (`template_render_failed`) naming it, no
  job/usage is recorded, and the print/export UI offers "Continue
  without the failed template" (resubmits with
  `continueWithoutTemplateIds`).

## Templates shown when printing (Task 2, 2026-12-23)

- Settings → **Templates shown when printing** lists every template
  grouped Packing slip, Invoice, Pick list, Credit note — name,
  Preview link (renders that exact template with a sample order,
  shown or hidden; a broken custom template errors by name, never a
  substitute), and a **Custom** label on library templates. Each row
  has **Show when printing** and **Selected by default** (the second
  only applies when the first is on). Choices are template ids in
  `templateSettingsJson` (`templateVisibility` +
  `defaultSelectedTemplateIds`) — no migration.
- Existing shops (nothing configured yet) show the current design /
  applied custom template per document, selected by default for the
  shop's default documents — exactly what printed before. Once
  configured, an explicit hide wins and a missing entry stays shown.
- Created/duplicated templates auto-show but are not selected by
  default, and can be turned off in Settings. Renames propagate by
  id to Settings and the print dialog; deleting a template removes
  it from both and cleans its stored ids. Applying a template/design
  in Templates shows it and replaces that document's default-selected
  choice (a custom default-selected template is not replaced by a
  design apply).
- Orders has no Change panel: the sticky top bar's Print button
  opens the print dialog (Task 5, below), which submits the ticked
  templates (`templateIds`); ZIP export uses the last-used /
  default setup. Settings and Templates saves merge (each
  preserves the other's fields). Auto-print documents are chosen
  separately in Settings → Auto-print and are not changed by
  show/default choices.

## Print dialog (Task 5, 2026-12-23)

- Selecting orders and choosing **Print** opens a Polaris modal
  titled **Print N orders**. Only templates turned on in Settings
  (**Show when printing**) appear, grouped Packing slip / Invoice /
  Pick list / Credit note as checkboxes, with a **Custom** label on
  library templates. A created template appears here (and in
  Settings); turning it off removes it from the dialog only;
  deleting it removes it from both.
- Ticked on open: the last setup actually used on this device
  (per shop, `localStorage` `orders-print-setup:<shop>`), ignoring
  templates since deleted or turned off; with no usable last-used
  setup, Settings' **Selected by default** templates are ticked
  (shop paper/sort/pick-list/fulfilment defaults otherwise).
  Cancelled edits are not remembered; a setup is remembered only
  once a batch is prepared server-side.
- **Paper size** sits below the templates. **More options** is
  closed by default and holds sort order, pick list type
  (one list for all orders / one per order), **Only print shipped
  items** (packing slips per shipment), and **Saved presets**
  (apply + save-as-preset; new presets store exact template ids in
  `SavedPreset.filtersJson` — no migration — while older presets
  that stored document types map to each document's current
  default template; stale/turned-off ids are ignored).
- The main action is **Print N documents**, counting what will
  actually render: combined pick list once per template, per-order
  documents per order, shipped-only packing slips per fulfilment,
  and credit notes per refund — orders without refunds add no
  credit notes.
- Validations keep the dialog open: no template ticked →
  "Choose at least one template."; nothing turned on in Settings →
  "No templates are turned on" with a link to
  Settings → Templates shown when printing
  (`/app/settings#templates-shown-when-printing`, which scrolls to
  that section); only credit notes ticked for orders with no
  refunds → explains there is nothing to print and what to change.
- While preparing, the dialog's controls lock and the action shows
  "Preparing print…" (double-submit is also guarded in the print
  form). A failure — server error, broken custom template (with
  "Continue without the failed template"), or blocked printing —
  keeps the dialog and every choice, reopening it if it was
  dismissed mid-load; a retry after a prepared-but-blocked batch
  is a verified reprint, so usage is not counted twice. Only when
  the browser print window closes does the dialog close, the
  selection clear, and **Didn't print? Print again** appear — the
  app never claims the batch printed (afterprint also fires on
  Cancel). Print-again reprint verification scopes credit notes
  to orders that actually have refunds, so mixed batches reprint.
- Keyboard/screen-reader/phone: Polaris modal focus trap + Escape,
  labelled template checkboxes (document type + Custom announced),
  validation announced and focused on submit, live document count,
  Enter does not print from checkboxes/switches/preset name
  (Enter there saves the preset), native More-options disclosure,
  and touch-sized template rows that wrap on small screens.

## Known limits

- Browser print (HTML + print CSS) always works. Generated PDF needs
  the background worker + shared S3 storage provisioned (see Phase 1
  below); while the worker is down, PDF buttons/claims are hidden and
  new PDF jobs are refused with a clear reason instead of queueing
  forever, and invoice emails send without a PDF attachment.
- Orders shows 50 at a time (Load more adds 50, selection kept)
  using the light query; selection/print batches support up to 500
  orders (full details fetched by ID at print time). read_orders
  only reaches the last 60 days — the list says "Showing orders from
  the last 60 days" at the end; no read_all_orders permission is
  requested. Paper sizes: A4,
  A5, Letter, Legal, 4x6 thermal label, 3x5 label, 80mm receipt, 76mm
  receipt roll, 58mm thermal (compact stacked layout on small/roll
  formats).
- COD detection is heuristic (gateway names, tags, outstanding amount).

## Phase 4 (public pages, support email, light queue query)

- Public landing `/` replaces the Shopify template placeholder with
  real copy for existing features only. Pricing renders from
  `visiblePlansFor(null)` in `app/config/plans.ts`; Free, Basic
  ($6.99) and Pro ($14.99) are all offered. Copy states the actual behaviour: print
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
  terminal failure, uninstall, customer redact), issued
  invoice/credit-note snapshots (exact issued data incl. customer
  details; scrubbed on customers/redact, deleted on shop/redact),
  generated PDF/ZIP files (retention-deleted; deleted for redacted
  orders), Shopify session data, and Print-station localStorage.
  Other order/customer details are fetched from Shopify at
  print/export/email time and not persisted beyond those records.
  Final name, support address and legal review are still pending
  before launch.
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
| `TAWK_PROPERTY_ID` | optional | Enables Tawk.to support chat bubble (bottom-right, in-app); widget hidden until set. From tawk.to → Administration → Channels → Chat Widget embed code (`embed.tawk.to/<ID>/<WIDGET>`) |
| `TAWK_WIDGET_ID` | optional | Tawk widget id from the same embed code; defaults to `default` |
| `BILLING_TEST` | staging | Test charges unless `false` (set `false` only at public launch) |
| `RESEND_API_KEY` | optional | Enables auto-email invoices; without it jobs queue pending |
| `EMAIL_FROM` | required in production for email | From address on a Resend-verified domain you own. In production, leaving it unset or on the Resend test sender (`onboarding@resend.dev`) turns email clearly OFF — it never silently fails to reach customers |
| `RESEND_WEBHOOK_SECRET` | optional | Signing secret for the Resend bounce webhook |
| `OPERATOR_PASSWORD_HASH` / `OPERATOR_SESSION_SECRET` | optional | Operator area login (scrypt hash) + session signing; area disabled until both set |
| `ERROR_WEBHOOK_URL` | optional | https webhook for scrubbed error alerts (no customer data) |
| `S3_BUCKET` / `S3_ENDPOINT` / `S3_REGION` / `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` | PDF worker | Shared S3/R2 storage for generated files; identical on web + worker or PDF stays off |
| `DOCUMENT_STORAGE_DIR` | dev only | Local generated-file fallback (ephemeral on Render) |
| `DOCUMENT_LINK_SECRET` | optional | Signs download links; falls back to `SHOPIFY_API_SECRET`, production refuses to start with neither |
| `CHROMIUM_PATH` | worker | Chromium binary for PDF rendering (Dockerfile sets `/usr/bin/chromium`) |
| `CHROMIUM_ALLOW_NO_SANDBOX` | last resort | `true` only if the host cannot run Chromium's sandbox (see DEPLOY.md) |
| `DEV_PLAN_OVERRIDE_SHOPS` | dev only | Comma-separated shop domains the plan override may apply to; without it the override never applies |
| `CRON_SECRET` | optional | Bearer secret for `GET /cron/email-retry`; endpoint disabled until set |
| `DEV_PLAN_OVERRIDE` | dev only | `basic`/`pro` (legacy `starter`/`growth`) forces a plan for testing; ignored when `BILLING_TEST=false`, never persisted |
| `SHOP_CUSTOM_DOMAIN` | optional | Extra custom shop domain passed to the Shopify app config |
| `HOST` / `PORT` | host-provided | Bind address/port for `react-router-serve` (Render injects `PORT`) |

`render.yaml` declares every setting above by name (secrets as
`sync: false`, values entered in the Render dashboard, never
committed). Local `.env` is managed by Shopify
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
- `customers/data_request` — compiles everything held for the
  customer into an export the store owner can download (30-day
  expiry); failures return 500 so Shopify retries.
- `app_subscriptions/update` — ends a cancelled plan immediately
  (also self-registered on app load).
- `customers/redact` — deletes the customer's invoice-email jobs,
  related auto-print/print-history entries and generated files for
  the listed orders, and scrubs customer data from issued
  invoice/credit-note snapshots (amounts/items kept).
- `shop/redact` — deletes the shop record (cascades to settings,
  history, queues, presets, invoice numbers, documents and
  snapshots) and sessions.

Verify the compliance-topic subscriptions are present in the Dev
Dashboard app configuration before launch. The six automation order
topics and `app_subscriptions/update` are self-registered by the app
on load; compliance/uninstall/scopes topics come from the app
version configuration.

## Phase 1: PDFs and background jobs (code only, no paid services yet)
- pg-boss Postgres queue (no Redis); worker process `npm run worker` (separate service in production, not yet provisioned — paid plan needs approval).
- Chromium PDFs from existing templates (puppeteer-core + `CHROMIUM_PATH`), page numbers, repeated table headers, A4/A5/Letter/4x6/80mm+, system Noto fonts (Docker fonts-noto-core) (₹/Hindi/Tamil/European).
- Orders → More: Download PDF / One combined PDF / Separate PDFs in ZIP. Always queued; >20 documents shows background progress on Documents page.
- Documents page: search/status/download (1-hour signed links)/retry/resend invoice email; print history linked inside.
- Storage interface: S3-compatible (`S3_BUCKET/S3_ENDPOINT/S3_REGION/S3_ACCESS_KEY_ID/S3_SECRET_ACCESS_KEY`, e.g. R2) or local `DOCUMENT_STORAGE_DIR` dev fallback (ephemeral on Render).
- Retention: Settings days (default 30), daily cleanup in worker. Remote template images: HTTPS only, private IPs blocked, 2MB/5s limits, no network in Chromium.

## Documents Phase 2: receipt/proforma/delivery, pick list, snapshots (2026-12-23)

- New document types through the existing template system: receipt
  (paid/partial/COD/due from Shopify received/outstanding amounts),
  proforma invoice (payment request, bank details, never an invoice
  number — drafts included) and delivery note (no prices, signature
  lines, per-fulfilment with print-by-fulfilment). All five built-in
  designs, Settings show/default visibility (shops configured before
  these types see only their current design for each new type),
  print-dialog grouping/counting, custom-template library + starters
  and `{{ document_type }}` / `{{ order.amount_paid }}` /
  `{{ order.original_invoice_number }}` variables. Receipts/delivery
  notes reference an already-issued invoice number only; printing
  one never allocates a number.
- Pick lists (per-order + consolidated) show the product image,
  product barcode (Code128; SKU fallback), and fulfilment location
  when Shopify assigns one, sorted by SKU/name/location (Templates
  setting). Same SKU at two locations stays two consolidated lines.
  Image/barcode/location come from the full by-ID GraphQL query only
  (`image`, `variant { barcode image }`,
  `fulfillmentOrders { assignedLocation }`); the light queue query
  is unchanged. Needs the already-requested `read_products` /
  `read_fulfillments` scopes; missing image/barcode/location renders
  a placeholder/dash, never a broken document.
- Issued invoice/credit-note snapshots (`DocumentSnapshot`, migration
  `20261223233000_documents_phase2_snapshots`, idempotent): printing,
  ZIP export, PDF generation or invoice email issues the document
  and stores its exact order/refund, template, settings and branding
  under a canonical `Document` row (`kind=issued`). One credit note
  per shop+refund is a DB unique constraint; invoices are canonical
  per order+template. History reprints (and PDF retry / email resend)
  render the linked snapshot, so later order/template edits —
  including a now-broken custom template — never change a reprint.
  Issuing again after an edit is a correction: a new snapshot
  version under the same document (Documents page lists issued
  documents + version; history shows `issued vN`). Unchanged
  re-issues reuse the latest version. Generated-file retention never
  deletes issued rows/snapshots.
- Checks in the build VM: smoke/lint/build/typecheck pass.
  `prisma generate` is still network-blocked there (ECONNRESET), so
  the local Prisma client is stale; new delegates are accessed via
  narrow local interfaces (same runtime client) and typecheck is
  zero. The migration + snapshot DB paths still need a live run
  (Render/CI generate the client and `prisma migrate deploy` runs on
  deploy) — not yet live-verified.

## Phase 4 GST (India) — built 2026-12-23, not pushed/live-verified

Settings → **GST (India)** (off by default; non-GST shops render
exactly as before): legal name, address, GSTIN (format + mod-36
check-digit validated), supplier state, separate invoice and
credit-note series, signature image (https URL), default tax rate +
HSN/SAC, shipping rate/HSN-SAC, customer-GSTIN order attribute name,
reverse-charge default, and the optional Rule 46(s) e-invoice
declaration. **This app does not file GST returns or create
government e-invoices (IRN)** — the disclaimer is shown in Settings
and on every GST document.

- **Tax rules** (`TaxRule`, migration
  `20261223234500_phase4_gst`, idempotent): product (ID/SKU),
  collection (ID) or tag rules with HSN/SAC + rate. A rule applies
  only when the merchant confirms its HSN/SAC; unconfirmed rules are
  never applied (the document flags Needs review instead) and the
  app never guesses an HSN. Precedence: product > collection > tag >
  shop default. Full order query now also fetches product
  id/tags/collections, variant id, order custom attributes and
  address province/country codes (light queue query unchanged).
- **Customer GSTIN**: from the merchant-selected order custom
  attribute, or manual per-order entry in Settings → GST
  (`OrderGstOverride`, shop-scoped; deleted on customers/redact).
  Format + checksum validated; state code read from the GSTIN.
  Place of supply defaults to the shipping state; a merchant
  correction requires a recorded reason shown on the document.
- **Tax maths** (`app/lib/gst.ts`, pure): integer paise + basis-point
  rates, no float totals. CGST+SGST same state, CGST+UTGST in UTs
  without a legislature, IGST inter-state; taxable value after
  discount; shipping taxed; tax-inclusive prices backed out exactly.
  Calculated tax is compared with Shopify's order/refund tax — a
  difference over ₹1 marks the document **Needs review** with both
  figures shown.
- **Documents**: GST invoice/credit note show supplier/recipient
  GSTIN (B2B/B2C), place of supply, reverse charge, per-line
  HSN/SAC + taxable value + rate + tax split, HSN/SAC summary,
  amount in words (Indian numbering), signature and disclaimer.
  Custom templates get `{{ gst.* }}` variables; a custom template
  without them gets the GST block appended so particulars never
  silently vanish. Issued snapshots carry the GST settings, rules,
  override and numbers as issued; reprints never allocate numbers.
- **Numbering** (`NumberSeries` + `NumberAssignment`): one
  consecutive series per shop + document type + financial year
  (Apr–Mar, IST), allocated transactionally (atomic series
  increment + assignment in one transaction). Numbers are
  letters/numbers/hyphens only, ≤16 characters; invoice and credit
  series are separate. Already-issued legacy numbers (including
  `CN-<refund id>` credit notes) never change, Settings warns when
  the legacy prefix is too long/invalid for GST, and legacy
  numbering keeps working for non-GST shops.
- **Samples + references**: `docs/gst-samples/` — same-state,
  other-state, UT, B2B, B2C, discount, shipping, mixed-rate and
  refund documents with expected figures, plus CBIC Rule 46 /
  Rule 53(1A) references checked 2026-12-23 and accountant caveats.
  Regenerate: `node --experimental-strip-types scripts/generate-gst-samples.mjs`.
- Checks in the build VM: smoke (incl. GSTIN checksum, CGST/SGST/
  UTGST/IGST splits, mixed rates, discount/shipping, FY/format/
  16-char numbering, amount in words, mismatch Needs review,
  unconfirmed HSN not applied), lint, typecheck and build — see
  `docs/PROGRESS.md`. Migration deploy, transactional allocation
  under concurrency, GraphQL GST fields and the Settings UI still
  need a live run on the dev store.

## Phase 5 (automations + email) — built 2026-12-23; live webhook/email delivery still to verify on the dev store

- **Automations** menu (Print station is a tab inside it; `/app/station`
  still works): rules are "When this happens, if these conditions
  match, do this". Events: order created/paid/fulfilled/partly
  fulfilled/cancelled, refund created. Conditions: payment
  (COD/prepaid/paid/unpaid), country, tag, order value range,
  shipping method contains, location ID. Actions: create document
  PDF, email document, send to Print station.
- 4 ready-made rules seeded **off** (paid→email invoice,
  created→print packing slip, refund→create credit note,
  COD→print packing slip). Legacy Settings auto-print/auto-email
  toggles migrate to rules; editing either screen keeps the other
  in step, behaviour unchanged.
- Idempotent: duplicate webhook deliveries create one run, one
  document, one email, one print job (unique run/action keys;
  AutoPrintJob unique per shop+order+event). Runs show last run,
  success/failure counts, message and Retry (same keys, no
  duplicates). **Test with an order** reports what would happen —
  never emails a customer, never uses an invoice number, and checks
  every condition (payment, country, tag, value, shipping, location)
  — a non-matching order says exactly which conditions failed.
- Webhooks self-register on app load for all six topics
  (ORDERS_CREATE/PAID/FULFILLED/PARTIALLY_FULFILLED/CANCELLED,
  REFUNDS_CREATE); HMAC verified by `authenticate.webhook`.
  No new Shopify permissions (existing order scopes).
- Email: editable subject/message with `{{ order.name }}`-style
  placeholders, manual send, delivery status + bounces
  (Resend webhook `/webhooks/email/bounce`, needs
  `RESEND_WEBHOOK_SECRET`), provider behind
  `lib/email-provider.server.ts` (Resend only). PDF attachment is
  a setting, **off by default until the PDF worker is provisioned**
  (while the worker is down, emails send immediately without an
  attachment — they never wait). Cron (`/cron/email-retry`) retries
  both legacy invoice jobs and EmailMessages and recovers messages
  stuck in "sending". Duplicate
  warning shown: check Shopify notifications before enabling
  email rules.
- Tables: `Automation`, `AutomationRun`, `EmailMessage`
  (migration `20261224010000_phase5_automations`, idempotent).
  Recipient email cleared after send/bounce/terminal failure;
  customers/redact deletes messages+runs for the orders.


## Phase 6 — Languages, codes, reports
Document labels in English, Hindi, Tamil, French, German and Spanish
(Settings → Language & codes; fixed language or customer language with
fallback; merchant label edits per language; translations need native
review). Product/SKU barcodes on item rows; QR for order, tracking or
custom text ({order}), size in mm and header/footer position, with
too-small-to-scan warnings. Reports in Documents (last 30 days, real
recorded numbers only): documents by type/date, failures, emails by
status, most-used templates, automation success, CSV export.
