# Progress — order-printing-app

Updated: 2026-12-24 (Phase 7 plans+launch built, not pushed by subagent).

Product promise: "New order in, correct document out, with as little
work as possible." India first (COD, GST), works for any country.
Compete on: automatic printing/documents, easy templates without
code, correct GST invoices/credit notes, real PDFs, clear
history/retries/errors. Shopify admin free printing is the baseline.

## Current phase

**Phase 5 — Automations + email (built, see section at end).**
Rules When/If/Do, 4 ready rules off, legacy Settings migrated,
idempotent runs, Print station tab inside Automations, editable
email + manual send + bounces. Next: push (Ajith approval),
deploy, live-test rules/webhooks on the dev store. Phase 4 GST
accountant approval still open.

Done so far in Phase 0:
- Dead code removed (unused exports + skeleton CSS only; no tables
  dropped, `TemplatePreset` is still used by the Templates page and
  `ExportButton` is still used by Orders — both kept).
- README/DEPLOY stale claims fixed (CI status, "Orders queue" name,
  `DEV_PLAN_OVERRIDE` staging note).
- This file created.

Still open in Phase 0:
- Confirm the latest pushed commit is Live on Render.
- Get `.github/workflows/ci.yml` onto GitHub (push needs workflow
  permission — Ajith approval/manual add) and first CI run green:
  `npm ci` -> `prisma generate` -> lint -> typecheck (zero) ->
  smoke -> build.
- Live flow checklist with 20 dev-store orders: print 1 and 20,
  several templates in one print, cancelled print, blocked print,
  reload during automatic printing, duplicate webhook,
  uninstall/reinstall. (50/250-order prints not yet live-tested;
  dev store had 4 orders.)
- Ajith confirms the 20 orders -> Phase 0 done.

## What exists (verified against code 2026-12-23)

React Router 7 + TypeScript + Polaris web components + App Bridge,
Prisma/PostgreSQL (Neon), Docker on Render free tier. Menu: Home /
Orders / Templates / Print history / Print station / Plans /
Settings (single `s-app-nav`, no in-app sidebar). Orders opens on
All (All / To print / COD to print / Printed), search, 50 + Load
more, Printed badge, top-bar selection, print dialog choosing
templates shown in Settings. Documents: invoice, packing slip,
pick list (per-order + combined), credit note; 5 built-in designs,
custom HTML/Liquid-style editor (nested if/for parser, no JS),
named template library, per-document scoped CSS, 9 paper sizes,
Code128 barcode + QR, custom invoice numbering (stable per order,
drafts never numbered), ZIP export of HTML files (no real PDFs
yet), print history + reprints on every plan (history-verified).
Auto-print: `orders/create` webhook -> `AutoPrintJob` -> Print
station, atomic claim with station token, `awaiting_confirmation`
Yes/No after the dialog (afterprint is not proof), optional silent
printing for Chrome `--kiosk-printing`, retries with Retry button.
Auto-email invoices via Resend (optional; off without key, retry
backoff, idempotency header, customer email cleared after send).
Draft orders page exists but `read_draft_orders` scope is not yet
released (banner shown). Billing: Free $0 (50 orders/mo hard stop,
auto-print included, branding) / Basic $6.99 unlimited; Pro $14.99
hidden legacy tier (handle + `growth` mapping kept). Landing page
and draft `/privacy` exist; support email from `SUPPORT_EMAIL` env.

## Decisions (settled — explain and wait before changing)

- Keep React Router; no Express/Tailwind/separate frontend. Polaris
  web components + Shopify admin styling.
- GraphQL Admin API only; orders read live, no customer/order/
  product cache tables. Keep PostgreSQL + Prisma; no Supabase.
- Background jobs (Phase 1): PostgreSQL queue (e.g. pg-boss), no
  Redis until measured load requires it.
- PDF (Phase 1): existing HTML templates via headless Chromium in a
  separate worker, never in a web request. Private S3-compatible
  storage behind one small interface.
- One rendering path for preview/print/PDF/email. Templates never
  run JS/server code; propose a sandboxed Liquid library before
  replacing the current parser.
- Every new paid service listed with current monthly price and
  approved by Ajith before use. No upfront investment where
  possible; surface unavoidable costs first.
- Honesty: no button/plan feature that does not work, no "coming
  soon" in paid plans, never claim printed because a window opened,
  never claim tested when not.
- Safety: scope every query/file to the shop from the session;
  verify webhooks; idempotent event handling; validate input;
  escape order data; minimal customer data; new permission only in
  the phase that uses it; never edit old migrations; never delete
  merchant data without asking.
- Money: decimal-safe arithmetic, Shopify totals are truth, rows
  must add up or warn visibly, always the order's own currency.
- Target menu (later phases): Home / Orders / Documents /
  Templates / Automations / Plans / Settings. Print history moves
  into Documents; Help in Settings.
- Merchant outreach/interviews cancelled 2026-12-21 — do not revive
  without re-authorisation.
- Delivery via private GitHub repo + Render auto-deploy; no zips;
  secrets never in chat.

## Known problems / blockers

- Typecheck is not zero in the build VM: 7 errors, all stale Prisma
  client (`templateId`/`templateName`/`items` in history/print)
  because `prisma generate` engine download is network-blocked
  there (ECONNRESET). Render/CI generate the client; zero must be
  proven by the first green CI run.
- `npm ci` full run is network-blocked in the VM
  (`--ignore-scripts` passed, 828 packages); Dockerfile uses
  `npm ci` and Render deploys have proven it there.
- `npm audit --omit=dev` is policy-blocked in the VM; only major
  dependency updates remain (Prisma 7, React Router 8, React 19,
  Vite 8, TS 7) — not taken. Run audit on a normal network/CI.
- Real billing untested: identity verification -> public
  distribution pending (Ajith), `DEV_PLAN_OVERRIDE` still set on
  Render staging — remove after the real billing test, before
  launch. `BILLING_TEST=false` only at launch.
- `read_draft_orders`: needs new Dev Dashboard app version + Render
  `SCOPES` sync + re-approval. 16 data-protection questions still
  unanswered for public submission.
- Render free tier sleeps (~15 min idle, 30-60s wake) and cannot
  run a worker + Chromium. Phase 1 needs a paid worker service
  (~$7/mo starting, Chromium likely a larger instance) + storage —
  exact current prices to Ajith for approval before building.
- Browser printing cannot confirm paper printed; silent mode cannot
  detect a paper jam. Real printer/kiosk behaviour untested.
- 250-order browser print may be slow/memory-heavy; Phase 1
  background PDF is the real fix.

## Checks (2026-12-23, Phase 0 cleanup)

- `npm run lint` — pass (exit 0)
- `npm run test:smoke` — pass (exit 0, all assertion sections)
- `npm run build` — pass (exit 0)
- `npm run typecheck` — 7 stale-Prisma-client errors (see above);
  no new errors from Phase 0 changes
- `npx prisma generate` — fails in VM (ECONNRESET, network-blocked)
- `npm ci` — not re-run in VM (network-blocked; proven on Render)

## Next task

Phase 0 live verification: confirm latest deploy Live, create 20
test orders on `order-printing-dev.myshopify.com`, run the flow
checklist above, get CI on GitHub and green. Then stop and wait
for Ajith's Phase 0 confirmation before planning Phase 1 (real
PDFs + background jobs, with paid-service prices for approval).

## Phase 1 (2026-12-23, code only — no paid services)
Built: pg-boss queue, worker entry, Chromium PDF renderer, Document model+migration, Documents page, signed downloads, storage interface (S3/local), retention cleanup, Orders PDF buttons, system Noto fonts via Docker, SSRF guards. NOT provisioned: paid Render worker (needs ~2GB/$25 approval), R2 bucket, live PDF test (no Chromium/DB in VM; prisma generate still network-blocked, typecheck stale-client errors). Next: approve worker cost or test locally with Chromium+Postgres, then 500-order background test.

## Documents Phase 2 (2026-12-23, code only — not pushed, not live)

Built in small commits on top of Documents Phase 1 (PDFs):
1. Receipt / proforma / delivery note through the existing template
   system: 5 built-in designs each, Settings show/default visibility
   (shops configured before these types see only their current design
   for each new type; applying a theme does not show all designs),
   print-dialog grouping/counting, custom-template library + starters,
   batch collation (packing, delivery, invoice, receipt, proforma,
   credit), delivery note per fulfilment, proforma on Drafts.
   Numbering: drafts/proformas never get or consume an invoice
   number; receipt/delivery only reference an already-issued number;
   invoice/credit note allocate (credit note links to the original
   invoice, numbered `CN-<refund id>`).
2. Pick list product image, product barcode (Code128, SKU fallback),
   fulfilment location when assigned, sort by SKU/name/location
   (Templates setting; same SKU at two locations = two consolidated
   lines). Full by-ID GraphQL only (`image`, `variant { barcode
   image }`, `fulfillmentOrders { assignedLocation }`); light queue
   query unchanged. Uses already-requested read_products /
   read_fulfillments scopes.
3. Issued invoice/credit-note snapshots: `DocumentSnapshot` model +
   idempotent migration `20261223233000_documents_phase2_snapshots`;
   canonical issued `Document` rows (`kind=issued`, `issuedKey`,
   version); one credit note per shop+refund via DB unique
   constraint (only issued credit notes set `refundId`). Print / ZIP
   export / PDF / invoice email issue snapshots; history reprints,
   PDF retry and email resend render the exact snapshot (later
   order/template edits, incl. a broken custom template, cannot
   change a reprint; deleted orders reprint from snapshot).
   Corrections = issuing again after an edit creates a new snapshot
   version under the same document; unchanged re-issues reuse the
   latest version. Documents page lists issued documents/versions;
   history shows `issued vN`. customers/redact scrubs snapshot
   customer data and deletes generated files for listed orders;
   shop/redact cascades via Shop/Document. Generated-file retention
   never deletes issued rows/snapshots. No billing/plan/claim changes.
4. README/privacy/landing/this file updated (snapshots store customer
   data as issued — privacy draft says so).

Checks (2026-12-23, build VM): `npm run test:smoke` pass (incl.
partial/shipping-only refund, discount, tax-inclusive, edited-order
snapshot, scrub, override, 40-item multi-page assertions),
`npm run lint` pass, `npm run build` pass, `npm run typecheck`
pass (zero). `npx prisma generate` still fails in the VM
(ECONNRESET, engine download network-blocked) and the local Prisma
client is stale; new delegates are accessed through narrow local
interfaces (same runtime client), which is why typecheck is zero
despite the stale client. NOT live-verified: migration deploy,
snapshot DB paths, pick-list image/barcode/location GraphQL fields,
and reprint-from-snapshot on the dev store. Next: push (Ajith
approval), confirm Render deploy + migration, then live-check
receipt/proforma/delivery print, pick list with a real product
image/barcode/location, credit note against an invoice, edit order
+ template then reprint from history (must be unchanged), print
again (corrected v2), and customers/redact scrubbing.

## Phase 4 GST (2026-12-23, code only — not pushed, not live)

Built in small commits extending existing GSTIN/numbering/snapshot/
documents (no rewrite):
1. GST core (`app/lib/gst.ts`, pure): GST state table (UTGST vs SGST
   UTs), GSTIN format + mod-36 checksum + state code, integer-paise
   money / basis-point rates, CGST+SGST / CGST+UTGST / IGST splits,
   discount allocation to subtotal, shipping tax, tax-inclusive
   back-out, HSN summary, amount in words (Indian numbering), FY
   (Apr-Mar, IST) + series format (letters/numbers/hyphen, ≤16).
   Settings types in `templateSettingsJson` (legal name/address/
   GSTIN/state, invoice + credit series, signature https URL,
   default rate/HSN, shipping rate/HSN, customer-GSTIN attribute,
   reverse charge, Rule 46(s) declaration toggle); Templates form
   preserves GST settings. Full order query adds product
   id/tags/collections, variant id, custom attributes, province/
   country codes; light queue query unchanged.
2. Schema + idempotent migration `20261223234500_phase4_gst`:
   `TaxRule` (product/collection/tag, `hsnConfirmed` required to
   apply, never guess HSN), `NumberSeries` (shop+docType+FY unique),
   `NumberAssignment` (stable per order/refund, unique formatted
   number per FY), `OrderGstOverride` (manual customer GSTIN,
   place-of-supply correction + reason, reverse charge).
   Transactional allocation: atomic series increment + assignment
   in one transaction, conflict rolls back and reuses the winner.
   Legacy `InvoiceNumberAssignment` and issued `CN-<refund>` numbers
   never change; legacy numbering unchanged for non-GST shops;
   verified reprints allocate nothing.
3. Documents: GST invoice/credit note (legal header, B2B/B2C
   recipient GSTIN, place of supply, reverse charge, per-line
   HSN/SAC/taxable/rate/split, HSN summary, amount in words,
   signature, disclaimer, corresponding invoice number+date on
   credit notes). Calculated-vs-Shopify tax difference > ₹1 (or
   missing/unconfirmed HSN, invalid GSTIN, unknown place of supply)
   = visible **Needs review** with reasons; difference never hidden.
   Custom templates: `{{ gst.* }}` variables, GST block appended
   when a template does not use them. Snapshots pin GST
   settings/rules/override/numbers; redact scrubs customer GSTIN +
   correction reason and deletes overrides.
4. Settings → GST UI: settings form with validation + legacy-prefix
   warning + disclaimer, tax-rule add/delete (confirm checkbox),
   per-order correction by order number (reason required for
   place-of-supply). Privacy draft updated for the new storage.
5. Smoke tests + `docs/gst-samples/` (9 accountant cases:
   same-state, other-state, UT, B2B, B2C, discount, shipping,
   mixed-rate, refund; generator script included). CBIC Rule 46 and
   Rule 53(1A) checked 2026-12-23 on taxinformation.cbic.gov.in;
   caveats recorded there (no returns/IRN/e-way bill, HSN digits by
   turnover, export/SEZ + services place-of-supply, no UQC/cess).

Checks (2026-12-23, build VM): `npm run lint` pass,
`npm run typecheck` pass (zero), `npm run test:smoke` pass (incl.
Phase 4 GST assertions), `npm run build` pass. NOT live-verified: migration deploy,
concurrent allocation against Postgres, new GraphQL fields
(product tags/collections, custom attributes, provinceCode) on the
dev store, Settings GST forms, and a real GST print/PDF/email.
Manual test after deploy: enable GST with a valid GSTIN, set
default HSN, add+confirm a tag rule, print same-state and
other-state orders (check split + INV number), refund one (CN
number), reprint from history (same numbers), correct place of
supply with reason, and confirm a non-GST shop is unchanged.

## Phase 5 — Automations + email (built 2026-12-23, not pushed)

1. Schema/migration `20261224010000_phase5_automations`:
   Automation/AutomationRun/EmailMessage, Shop email
   subject/message/attach-PDF (default off until worker),
   AutoPrintJob eventKey unique shop+order+event.
2. Engine: 6 events, conditions payment/country/tag/value/
   shipping/location, actions create PDF/email/Print station;
   4 ready rules off; legacy auto-print/auto-email migrated and
   synced both ways; duplicate delivery = 1 run/doc/email/print;
   failed-run Retry reuses keys; Test creates nothing, emails
   nobody, uses no number.
3. Webhooks: 6 topics self-registered on load, HMAC routes;
   Resend bounce webhook (RESEND_WEBHOOK_SECRET).
4. UI: Automations menu replaces Print station (station tab
   embeds same component, /app/station kept), rule CRUD/toggle/
   test, recent runs + Retry, email settings/manual send/status.
   Menu now Home/Orders/Documents/Templates/Automations/Plans/
   Settings.
Checks: lint/typecheck zero/smoke/build pass in VM. NOT
live-verified: migration, webhook registration/delivery for new
topics, rule execution, email send/bounce, station tab in iframe.
Manual test: turn on paid→email (test first), create+pay order,
duplicate webhook resend, refund→credit note, COD print rule,
manual email, bounce webhook.


## Phase 6 — Languages, codes, reports
Document labels in English, Hindi, Tamil, French, German and Spanish
(Settings → Language & codes; fixed language or customer language with
fallback; merchant label edits per language; translations need native
review). Product/SKU barcodes on item rows; QR for order, tracking or
custom text ({order}), size in mm and header/footer position, with
too-small-to-scan warnings. Reports in Documents (last 30 days, real
recorded numbers only): documents by type/date, failures, emails by
status, most-used templates, automation success, CSV export.


## Phase 7 — Plans + launch (built 2026-12-24, not pushed)
Pricing approved: Free 50 / Basic $6.99 / Pro $14.99. Feature gates
in `app/config/plans.ts` (Free basic+auto-print+branding; Basic
unlimited/logo/no branding/PDF bulk; Pro GST/visual/automations/
auto-email/reports), Pro unhidden, server-enforced (PDF route, GST
settings, visual intents, automation toggle/save + engine, reports
CSV); legacy auto-print all plans; downgrade keeps issued-document
download/reprint. Operator area `/operator` (scrypt env hash +
HMAC session cookie, throttle; shops/plans/usage/failed jobs/
health, no customer data), `/health` DB ping, error monitoring
hook (structured log + optional scrubbed ERROR_WEBHOOK_URL),
`/support` page, `docs/launch-checklist.md` (evidence, listing,
screenshots/demo, reviewer instructions). No paid services added.
Open: identity verification/public distribution/billing test,
remove DEV_PLAN_OVERRIDE + BILLING_TEST=false at launch, worker +
always-on hosting approval, backups + tested restore, CI on GitHub,
audit, trademark/domain clearance for Prinvera + final
icon/screenshots, GST accountant approval,
translation review, real printer scan test.

## Final name — Packora (2026-12-24)
Ajith chose **Packora** (PrintStation/PackPrint/SlipStack rejected:
existing conflicts found in search). Applied via
`app/config/branding.ts` (landing, support, privacy, Plans, printed
documents, email sender default) + README/docs/listing assets.
Repo, dev store (`order-printing-dev.myshopify.com`) and dev app
("Order Printing Dev") names unchanged. Trademark/domain clearance
still pending — search found no exact Shopify/printing conflict,
which is not legal clearance.

## Rename — Prinvera (2026-12-25)
Ajith chose **Prinvera** after Packora was rejected: close existing
uses in packaging/printing/e-commerce (packora.com custom packaging,
Packora Prints India, Packora AI commerce studio, Packora packaging
software) made it too risky pre-submission. Prinvera deep check found
no exact printing/Shopify conflict; prinvera.com and prinvera.app
were available at check (not bought). This is screening, not legal
trademark clearance. Applied via `app/config/branding.ts` (landing,
support, privacy, Plans, printed documents, email sender default) +
README/docs/listing assets/screenshots. Repo, dev store
(`order-printing-dev.myshopify.com`) and dev app
("Order Printing Dev") names unchanged.

## QA fixes — search, latest real order, Plans wording (2026-12-25)
Numeric Orders search ("1020" / "#1020") is now an exact order-number
search (`name:#1020` + in-app exact-name guard); text search still
matches customer name/email. Root cause of visual editor "Latest
real order (none)": `fulfillmentOrders` was queried without `nodes`
(connection validation error, swallowed by Templates loader) and
needs a fulfilment-orders scope the app does not request — fixed the
shape and `fetchOrdersByIds` now logs and retries without pick-list
locations on scope denial, so printing/previews never empty out.
Plans: "preview plan" jargon replaced with plain test-plan wording;
test-mode note kept. Empty tabs showing no select-all is correct.

## Tawk.to support chat (2026-12-25)
Bottom-right Tawk.to chat bubble inside the embedded app, off unless
`TAWK_PROPERTY_ID` is set (`TAWK_WIDGET_ID` optional, default
`default`). Visitor identified by shop domain + shop name only via
`Tawk_API.setAttributes` — no customer PII/email/order data. Embed
failure (blocked/offline) is swallowed; app unaffected. Privacy page
discloses Tawk.to. Ajith still needs a free tawk.to account/property
and to set the env vars on Render (or VPS at launch) to switch it on.
