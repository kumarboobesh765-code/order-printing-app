# Launch checklist — Shopify App Store (Phase 7)

Status key: ✅ evidence in repo/live · ⏳ Ajith action · 🔎 verify
against current Shopify docs at submission (requirements change).

## Plans (approved 2026-12-24)
- ✅ Free 50 orders/mo, basic documents, auto-print, small branding
  (`app/config/plans.ts`, hard stop, never auto-charge).
- ✅ Basic $6.99/mo unlimited, logo, no branding, PDF + bulk download.
- ✅ Pro $14.99/mo GST, visual editor, automations, auto-email, reports.
- ✅ 14-day trial on paid plans; downgrade keeps issued-document
  access (Documents download/reprint ungated; gates block new work).
- ⏳ Real billing test after identity verification → Public
  distribution; then remove `DEV_PLAN_OVERRIDE`, set
  `BILLING_TEST=false`.

## App Store requirements (verify each at submission 🔎)
- ⏳ Identity verification + Public distribution (Dev Dashboard).
- ⏳ Protected customer data: 16 questions answered; Level 1/2
  fields match actual use (name/email/phone/address for documents).
- ✅ Privacy webhooks: customers/data_request, customers/redact,
  shop/redact, app/uninstalled routes exist (HMAC verified).
- 🔎 Confirm webhook subscriptions active in Dev Dashboard +
  orders/create etc. self-registered on app load.
- ⏳ Scopes minimal + `read_draft_orders` version released,
  Render `SCOPES` synced, re-approved on dev store.
- ✅ Embedded app, App Bridge, Polaris; single admin menu
  (Home/Orders/Documents/Templates/Automations/Plans/Settings).
- 🔎 Performance: light orders query, pagination, THROTTLED retry;
  measure embedded load on dev store before submission.
- 🔎 Accessibility: keyboard/SR on Orders selection, print dialog,
  editor buttons; phone layouts. Spot-check with keyboard only.
- ⏳ Final app name **Prinvera** (chosen 2026-12-25; prinvera.com/.app
  available at check, not bought; not legal trademark clearance.
  Packora rejected — close packaging/printing conflicts); icon 1200×1200;
  5 listing screenshots exist as polished mockups — retake from the
  live dev store at 1600×900 (no prices in images) before submission;
  demo video.
- ⏳ Privacy policy final review (draft at `/privacy`), support
  email set (`SUPPORT_EMAIL`), emergency contact in dashboard.
- ✅ Support page `/support`; Help in Settings.
- ⏳ Test credentials / reviewer instructions (below) with a
  development store that has sample orders.

## Operations
- ✅ Health endpoint `/health` (DB ping) for uptime checks;
  point a free uptime monitor at it after launch.
- ✅ Error monitoring hook: structured logs + optional
  `ERROR_WEBHOOK_URL` (scrubbed, no customer data).
- ✅ Operator area `/operator` (env password hash + session
  secret; shops/plans/usage/failed jobs/health, no customer data).
- ⏳ Paid always-on hosting + PDF worker (Render ~$25/mo 2GB
  worker checked 2026-12-23) + R2 storage — Ajith approval.
  Until then PDF buttons/claims are hidden, new PDF jobs are
  refused with a clear reason (never queued forever), invoice
  emails send without an attachment, and browser printing works.
  Do not submit claiming PDF until the worker is live.
- ⏳ Database backups: enable Neon/Render backups; do one tested
  restore into a scratch database and record date/result here.
- ⏳ CI workflow on GitHub (workflow permission) green:
  npm ci → prisma generate → lint → typecheck → smoke → build.
- ⏳ `npm audit --omit=dev` on a normal network; fix or record.

## Listing copy (claim only what works)
App name: **Prinvera**. Tagline: “New order in,
correct document out — auto-print packing slips, invoices and
pick lists with as little work as possible.”
- Bulk print up to 500 orders in parcel order; COD amount to
  collect on documents; print by fulfilment.
- Auto-print station with print confirmation (cancelled dialogs
  are never marked printed) + optional silent kiosk printing.
- Invoice, packing slip, pick list, receipt, proforma, delivery
  note, credit note; 5 designs, code editor, visual editor (Pro).
- GST tax invoices with CGST/SGST/IGST, HSN summary, FY numbering
  (Pro). Does not file GST returns or create e-invoices.
- Automation rules + automatic invoice email (Pro), reports (Pro).
- PDF generation + bulk download (Basic+; needs worker at launch).
Pricing table exactly as Plans page. Free plan hard-stops — no
surprise charges.

## Screenshots plan (1600×900, dev store, no prices)
1. Orders (All tab, Printed badges, Select all).
2. Print dialog choosing templates.
3. Print station queue + “Did these print?” confirmation.
4. Visual template editor with preview.
5. GST invoice document sample.
6. Automations rules list.
7. Documents page with issued invoices + reports.

## Demo video script (~90s)
1. New COD order arrives → station queues it → print dialog →
   confirm printed. 2. Bulk select 20 orders → print dialog →
   packing slip + invoice. 3. Reprint one invoice from history.
4. Visual editor: change colour, hide SKU, publish.
5. GST invoice close-up (tax breakup, HSN summary).
6. Plans page: Free/Basic/Pro, hard-stop note.

## Reviewer instructions
- Development store with 20 sample orders (paid + COD).
- Orders → select → Print (cancel dialog to see “Print again”).
- Automations → Print station tab shows queued auto-print jobs;
  ready rules start off. Templates → visual editor preset opens
  locally; Save draft/Publish persists (Pro; dev override may be
  active on staging — note it for the reviewer).
- Settings → GST (off by default), Language & codes.
- Billing is test mode until launch approval; Free hard-stops at
  50 printed orders/month and never auto-charges.
