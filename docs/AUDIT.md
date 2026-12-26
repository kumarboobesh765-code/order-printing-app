# Prinvera Audit — 2026-12-26

Read-only audit. No code/settings/data changed, nothing committed. Only this file created. Docs/comments were not trusted; code was traced and checks run. Live Shopify/Render env values, Dev Dashboard, printer, email delivery and billing were not fully verified — marked Not verified where so. No secrets or customer details printed.

## 1. Verdict: Not ready

Basic/Pro sell PDF generation, but the PDF worker is not provisioned, so paid PDF jobs queue forever. There are also confirmed template XSS, incomplete privacy/data-request handling, test-billing/plan-override launch risk, and cancelled manual prints recorded as printed.

## 2. Checks run

Node v24.22.1, npm 10.9.4.

| Command | Result | Evidence |
|---|---|---|
| `npm ci` | FAIL in this environment | `@prisma/engines` postinstall download `ECONNRESET` (twice). Restored with `npm ci --ignore-scripts`: added 897 packages. Not a lockfile error; re-run on normal network/CI. |
| `npx prisma generate` | FAIL plain / PASS cached engines | Same engine-download reset. With matching cached engines: Generated Prisma Client v6.19.3, exit 0. Schema valid. |
| `npm run lint` | PASS | Exit 0, no warnings. |
| `npm run typecheck` | PASS | Exit 0, no diagnostics. |
| `npm run test:smoke` | PASS | `smoke-documents: all assertions passed`; visual editor assertions passed. |
| `npm run build` | PASS | Client + SSR built; non-fatal React Router future-flag and chunking warnings. |
| `npm audit --omit=dev` | Not verified | Registry proxy `403 policy_denied`. No vulnerability verdict. Re-run outside proxy. |
| Live `/health`, `/privacy`, `/support` | PASS (HTTP) | 2026-12-26: health `ok/db ok`; privacy 200; support 200. Content quality is separate below. |

Git: latest local `c3a49dd` "Final polish…", working tree clean before audit, no git remote configured. GitHub main HEAD `39f11d5` is a different snapshot commit; local history divergent, content appears synced. Unpushed cannot be computed locally. `.github/workflows/ci.yml` exists/tracked locally but verified absent on GitHub — CI has never run there. Unused candidates: `shopify.web.toml.liquid`, template `LICENSE.md`, `@aws-sdk/s3-request-presigner` dependency, `prettier` devDependency. Repo public/private: Not verified from local clone (no remote); check GitHub Settings → General → Danger Zone / visibility badge.

## 3. Status counts

Primary status per 16 feature groups below: WORKS 2, CODE ONLY 1, PARTLY DONE 12, BROKEN 1, MISSING 0. MY ACTION overlays 6 groups (install/permissions, drafts, PDF, GST, email, operator/support) and is not added to the 16. WORKS is used only where run/smoke/live HTTP evidence exists; code traces alone are CODE ONLY/PARTLY.

## 4. Feature table

| # | Feature | Status | Evidence | Missing / Not verified |
|---|---|---|---|---|
|1|Install/login/uninstall/reinstall/permissions|PARTLY DONE / MY ACTION|`app/shopify.server.ts:12-20`; `app/routes/auth.$.tsx:6-10`; uninstall `webhooks.app.uninstalled.tsx:13-32`; scopes `render.yaml:15-20`|Public distribution, identity, protected customer data, real reinstall Not verified. Data-request stub (below). `read_draft_orders` not in Render SCOPES.|
|2|Orders tabs/search/filters/select/load more/250+/drafts|PARTLY DONE|`app/lib/orders-page.ts:7-47`; `app/routes/app.orders.tsx:56-119,243-379`; pagination `app/lib/orders.server.ts:760-815`|250/500 physical print Not verified. Drafts CODE ONLY until scope released + re-approval (`app/routes/app.drafts.tsx:21-35`). Server silently slices >500.|
|3|Print dialog/templates/custom/cancel/reprint|PARTLY DONE|`app/components/orders/print-dialog.tsx:136-483`; server revalidation `app/routes/app.print.tsx:132-152`; reprint `app.print.tsx:206-320`|Cancelled manual print still recorded printed/usage/number/snapshot before dialog result `app.print.tsx:389-446` — BROKEN sub-path.|
|4|Print station auto/confirm/silent/blocked/two/reload/retry/no dup|PARTLY DONE|`app/components/print-station.tsx:187-373`; atomic claim `app/lib/autoprint.server.ts:123-262`; unique job key in `prisma/schema.prisma`|Real printer/kiosk/jam/two physical stations Not verified. Silent mode cannot detect jam/wrong printer. Cross-device reprint recognition localStorage-based.|
|5|Documents: invoice/packing/pick/receipt/proforma/delivery/credit|WORKS (pure rendering smoke)|Renderers `app/lib/documents.ts:1000-1794`; smoke PASS|Live print of each type/paper Not verified in this audit.|
|6|Totals discount/shipping/tax-included/refunds/COD/edited/foreign|WORKS (pure logic smoke), with limits|Reconcile `app/lib/documents.ts:431-482,863-901`; smoke PASS|Float arithmetic, hard-coded 2 decimals, duties/tips lumped as Adjustment, zero-decimal currencies not special-cased. Edited-order live test Not verified.|
|7|Templates built-in/library/visual/code/draft/publish/version/undo|PARTLY DONE|Designs/library `app/routes/app.templates.tsx:83-337`; parser `app/lib/custom-template.ts:31-96,419-515`; visual `app/components/visual-template-editor.tsx:72-305`|Confirmed stored XSS (below). One JSON blob, no optimistic locking — concurrent saves can overwrite.|
|8|PDF single/combined/ZIP/page breaks/fonts/papers/retry/download/retention|BROKEN|Queue `app/routes/app.pdf.tsx:13-53`; worker `worker/index.ts:9-22`; worker commented `render.yaml:52-58`; storage fallback `app/lib/storage.server.ts:50-55`|No worker = jobs queued forever, not failed. Retry loses batch params `app/routes/app.documents.tsx:110-121`. Retention only in worker. HTML ZIP works in code; PDF ZIP does not today.|
|9|GST CGST/SGST/UTGST/IGST/HSN/GSTIN/place/16-char/FY/gaps/credit|CODE ONLY / MY ACTION|`app/lib/gst.ts:118-164,422-815`; numbering `app/lib/numbering.server.ts:54-140`|Accountant sign-off + live GST print/PDF/email Not verified. Not filing/IRN/e-invoice.|
|10|Automations events/conditions/actions/test/retry/webhook x5|PARTLY DONE|`app/lib/automations.server.ts:69-300`; webhooks `app/lib/webhooks.server.ts:73-127`|Test bypasses conditions and lacks country/location. Stale `running` run never recovers; redelivery does nothing. Live duplicate-webhook test Not verified.|
|11|Email manual/auto/PDF attach/bounce/retry/no dup|PARTLY DONE / MY ACTION|`app/lib/email-messages.server.ts:57-250`; bounce `app/routes/webhooks.email.bounce.tsx:9-31`|Resend sender/domain/bounce secret Not verified; default sender `onboarding@resend.dev`. Cron retries legacy jobs only, not EmailMessage. PDF attach waits for worker.|
|12|Languages/barcodes/QR/reports/CSV|PARTLY DONE|`app/lib/i18n.ts:1-58`; codes `app/lib/documents.ts:110-147`; reports `app/lib/reports.ts:1-62`|Only labels translated; headings remain English. Native review + printed scan Not verified. Report data returned to gated plans.|
|13|Plans Free/Basic/Pro server gates/trial/upgrade/downgrade/cancel|PARTLY DONE|`app/config/plans.ts:26-80`; billing `app/lib/billing.server.ts:113-166`|Manual/resend email ungated; downgraded GST/visual keep working; stale plan fail-open, no subscription webhook; Free-50 race. Real trial/charge/cancel Not verified (no real charges made).|
|14|Settings save/load/effect|PARTLY DONE|`app/routes/app.settings.tsx:64-353`|Weak validation on some fields; auto-email toggle settable on Free; concurrent JSON overwrite risk. Every option live save/reload Not verified.|
|15|Operator/health/chat/support/privacy|PARTLY DONE / MY ACTION|Health live PASS; operator `app/routes/operator.tsx:37-108`; Tawk `app/components/tawk-chat.tsx:45-98`; privacy `app/routes/privacy.tsx:13,44-237`|Operator env Not verified, absent from render.yaml. Chat bubble live visibility Not verified in this audit. Privacy is draft.|
|16|Phone/keyboard/loading/empty/error|PARTLY DONE|Orders mobile/keyboard `app/components/orders/order-list.tsx:25-110`; dialog `print-dialog.tsx:40-185`; states `app.orders.tsx:664-707`|Visual editor/settings/automations no dedicated phone layout. Full keyboard/SR/incognito (no localStorage) Not verified; orders localStorage read unguarded.|

## 5. Known concerns — answers

- **PDF worker commented out:** PDF download, combined/separate PDF ZIP, automation create-document, and email-with-PDF-attachment do not complete. Enqueue succeeds; merchant sees queued/generating indefinitely (Documents page), email waits for document. HTML ZIP export and browser print still work in code.
- **Local disk fallback:** Without all S3 vars, files go to process-local `.documents` (`storage.server.ts:16-55`). Separate web/worker cannot read each other's files; Render restart/redeploy loses them. Shared S3/R2 required.
- **Paying merchant PDF today:** No. Basic/Pro advertise PDF (`plans.ts:26-80`, listing copy) but live setup has no worker.
- **Render sleep/webhooks:** Free web spins down after ~15 min idle, ~1 min wake (Render official, read 2026-12-26). Shopify may retry, but handler does synchronous enrichment/automation/email; interrupted `running` runs have no stale recovery and redelivery is ignored. No missed-event reconciliation job found. Orders can be missed/delayed.
- **Webhooks active?** Code routes exist for privacy/uninstall/orders create/paid/fulfilled/partially-fulfilled/cancelled/refunds. Automation topics self-register on app load. Compliance/uninstall/scopes topics are only in `shopify.app.toml.example`, not self-registered. Active Dev Dashboard subscriptions: Not verified — check Dev Dashboard app version webhooks + send test webhooks.
- **BILLING_TEST / DEV_PLAN_OVERRIDE:** `render.yaml:33-34` sets BILLING_TEST=true; code defaults test on unless exactly `false` (`shopify.server.ts:62-63`); override forces Pro free unless BILLING_TEST=false (`billing.server.ts:21-64`). Current Render values Not verified. If staging env reaches launch, live stores get test charges/free Pro.
- **Packora:** No merchant-facing branding. Only historical/rejected-name notes (`app/config/branding.ts:1`, README/PROGRESS/listing assets).
- **GitHub public?** Not verified (no local remote). Check in GitHub UI.

## 6. Security and privacy

Cross-shop isolation is overall sound: merchant queries scope by authenticated shop → shop.id; order fetches use that shop's Admin client; reprint/PDF/station/compliance paths check ownership. Exceptions are low-risk oracles/fragile ID-only updates after scoped load, global idempotency keys, station claim tokens visible to same-shop staff.

Confirmed serious issues: template stored XSS (sanitizer `custom-template.ts:31-87` passed `<img src=x/onerror=...>` in local test; unsandboxed same-origin srcDoc iframes); PDF Chromium JS enabled + `--no-sandbox` + `file://` allowed (`pdf-render.server.ts:52-61`), SSRF DNS-rebinding TOCTOU and size-cap after full read; download-token secret falls back to a known dev value if env missing (`storage.server.ts:57`); operator throttle spoofable/no MFA/audit; cron non-constant-time, legacy only; bounce replay (no timestamp freshness); Tawk third-party script in embedded origin with customer data on page, no CSP found.

Stored data: full issued snapshots (name/email/addresses/phone/note/tags/attributes/GSTIN, bank/GST/signature/logo/custom HTML) with no retention limit; session tokens + staff identity; settings JSON; print/automation/email history (recipient cleared after send/terminal/bounce/uninstall/redact, but indefinite if unconfigured/waiting/stuck); generated files 30-day default but cleanup worker-only. Shop redact deletes DB rows but orphans storage objects. Customer redact has gaps (order IDs/numbering/issued rows, substring over-delete, swallowed errors). Data-request only logs a count — no export/delivery. Privacy page is draft and under-discloses phone/note/tags/attributes, subprocessors, retention, Tawk/Resend processing, local storage; overstates deletion/data-request/file-retention.

## 7. Problems, worst first

| Severity | Problem | Merchant effect | File | Fix | Effort |
|---|---|---|---|---|---|
|Critical|PDF sold but worker absent; jobs queue forever|Paying merchants cannot download PDFs; review rejection|render.yaml:52-58; plans.ts|Provision worker+shared R2/S3 and live-test, or remove PDF claim everywhere|Medium|
|Critical|Template stored XSS + unsandboxed iframes|Staff script execution, customer data exfiltration|custom-template.ts:31-87; print-form.tsx:377-383|Allowlist sanitizer, iframe sandbox, external-resource policy|Medium|
|Critical|PDF Chromium file://, JS, --no-sandbox, SSRF gaps|Worker credential/data compromise|pdf-render.server.ts:29-61|Block file/data, disable JS, non-root sandbox, fix SSRF/stream cap|Medium|
|Critical|Data-request stub; shop-redact orphans files; snapshots indefinite|Privacy law/App Store failure, retained customer files|webhooks.customers.data_request.tsx; webhooks.shop.redact.tsx:12-13|Compile/deliver data in 30d; delete storage objects; retention limits|Large|
|Critical|Test billing + plan override in shipped config|No real charges, free Pro for all|render.yaml:33-34; billing.server.ts:21-64|Launch gate: BILLING_TEST=false, remove override, fail-closed secrets|Small|
|High|Cancelled manual print recorded printed/usage/number|Wrong Printed status, usage, invoice numbers|app.print.tsx:389-446|Confirmation flow like station; only count on Yes|Medium|
|High|Webhook sleep + stale running runs, no reconciliation|Missed auto-print/automation orders|automation-webhook.server.ts:11-24; automations.server.ts:205-320|Always-on web, stale-run recovery, periodic reconciliation|Medium|
|High|Stale-plan fail-open; plan-gate leaks; Free-50 race|Cancelled merchants keep Pro; Free exceeds limits|billing.server.ts:113-165; app.automations.tsx:190-206|Subscription webhook, recheck gates, atomic usage reservation|Medium|
|High|Local/ephemeral split storage; no retention without worker|Lost PDFs, undeleted files|storage.server.ts:16-55|Private R2/S3, lifecycle, delete-failure retry|Medium|
|High|Privacy draft; PCD Level 2 not proven|Submission blocked/rejected|privacy.tsx:13,49-54|Final policy, PCD request, access log, backups, incident policy|Medium|
|Medium|PDF retry loses batch parameters|Retry produces wrong/empty document|app.documents.tsx:110-121|Persist original payload, retry exact batch|Small|
|Medium|Email sender/cron/stuck-sending gaps|Invoices silently not delivered|email-provider.server.ts:24-49; cron.email-retry.tsx|Verified domain, EmailMessage cron+recovery, alerts|Medium|
|Medium|Draft scope not released; compliance webhooks Not verified|Draft feature banner; review risk|render.yaml:15-20; shopify.app.toml.example|Release version, sync SCOPES, verify subscriptions|Small|
|Medium|CI absent on GitHub; audit Not verified; divergent history|No safety net, unknown vulnerabilities|.github/workflows/ci.yml (local only)|Push workflow with permission, green CI, audit on normal network|Small|
|Low|Docs/listing stale and mockup screenshots|Reviewer/merchant confusion|README, PROGRESS, launch-checklist, listing-assets|Correct docs, retake live screenshots, screencast|Small|

## 8. Docs wrong vs code

- README menu/pricing paragraphs garbled/duplicated; "not generated PDF" contradicts PDF phase; says only orders/create self-registered (code: six topics); presents code-only features as built in places.
- PROGRESS current-phase/next-task still Phase 5/0 despite later phases/rename/Tawk; old menu/Pro-hidden/no-PDF text stale; "Final name — Packora" heading superseded by Prinvera.
- Launch checklist: PDFs do not "queue with clear failure reason" — they queue forever; listing claims 500-order/PDF/seven screenshots vs five mockups.
- Listing copy: "live-checked", "print to the right printer" (no printer routing in code), 500 orders unproven, PDF needs worker. Listing README correctly warns mockups + PDF not live — that warning governs.
- DEPLOY env list vs render.yaml: operator/error/bounce/storage vars not declared in blueprint.

## 9. Launch readiness (official, read 2026-12-26)

- App Store requirements: https://shopify.dev/docs/apps/launch/shopify-app-store/app-store-requirements — truthful listing, actual-UI screenshots, no pricing in images, necessary scopes only, TLS, expiring offline tokens, GraphQL-only, OAuth immediately incl. reinstall, screencast/test instructions, emergency contact, works without local storage/incognito, Shopify billing only, upgrade/downgrade without support/reinstall.
- Pass app review: https://shopify.dev/docs/apps/launch/app-store-review/pass-app-review — production-ready only; test billing then set test=false or users are not charged; PCD access before submission.
- Protected customer data: https://shopify.dev/docs/apps/launch/protected-customer-data — Prinvera uses name/email/phone/address = Level 2; minimum fields with reasons, retention periods, encryption, encrypted backups, access log, incident policy, limited staff access.
- Privacy law: https://shopify.dev/docs/apps/build/compliance/privacy-law-compliance — mandatory compliance webhooks in app config, HMAC, complete within 30 days; data_request send all personal data to store owner; shop/redact delete all merchant data within 30 days.
- Registration/revenue: https://shopify.dev/docs/apps/launch/distribution/revenue-share — one-time $19 per Partner account; 100% first $1M lifetime gross, 85% above; 2.9% processing fee + tax.
- Render pricing/sleep: https://render.com/pricing — Free web spins down ~15 min, no free worker; Starter web $7/mo; Standard worker $25/mo (2GB). Minimum credible: $7+$25=$32/mo.
- Cloudflare R2: https://developers.cloudflare.com/r2/pricing/ — free 10GB-month/1M writes/10M reads, egress free; storage $0.015/GB-month rising to $0.0185 (budget $0.0185). At current scale ≈ $0.

Listing/Plans vs reality: PDF claim false today; 500-order and right-printer claims unproven/no routing; screenshots mockups; pricing/trial copy matches config ($0/$6.99/$14.99, 14-day trial) but billing untested live.

## 10. What AI must fix, in order

1. Sanitizer + iframe sandbox + external-resource policy; PDF Chromium hardening.
2. Data-request export/delivery; shop/customer redact storage deletion; snapshot/file retention.
3. Cancelled-print confirmation; webhook stale-run recovery + reconciliation.
4. Plan gates (manual/resend/retry/report/GST-render), subscription webhook/fail-closed sync, atomic Free usage.
5. PDF retry payload persistence; email cron/recovery; download-secret fail-closed; operator/cron/bounce hardening.
6. Docs/listing correction; CI on GitHub; dependency audit.

## 11. What only Ajith can do, in order, with cost

1. Verify GitHub repo private; verify Render env names present (do not share values): BILLING_TEST, DEV_PLAN_OVERRIDE, SUPPORT_EMAIL, EMAIL_FROM, RESEND_API_KEY, RESEND_WEBHOOK_SECRET, CRON_SECRET, OPERATOR_*, S3_*, TAWK_*. Cost $0.
2. Decide PDF: provision Render Standard worker $25/mo + Starter web $7/mo + R2 ≈$0, or remove PDF claim. Approve monthly cost before provisioning.
3. Shopify identity verification → public distribution (irreversible) → pay one-time $19 registration + payment method.
4. Release read_draft_orders version, sync SCOPES, re-approve; complete PCD Level 2 questions; verify compliance/automation webhook subscriptions in Dev Dashboard.
5. Set support email, verified Resend domain/sender, bounce webhook; final privacy/legal, trademark/domain decision (onemanworksHQ.com saved, not bought; registrar price at checkout).
6. GST accountant sign-off; native translation review; backups + tested restore; reviewer screencast/credentials; retake live screenshots.
7. At launch only: remove DEV_PLAN_OVERRIDE, set BILLING_TEST=false, real billing trial/upgrade/downgrade/cancel test on dev store.

## 12. Dev-store test list

App tests: install → open Home (setup/usage agree Plans/Documents); Orders tabs/search exact number/filters/select-all/load-more; print dialog multi-template same invoice number, usage +orders only; cancel print dialog → expect NOT printed/no usage (currently fails); reprint single doc → no usage; documents each type totals vs Shopify; templates visual draft/publish/version/undo + code template invalid → named error; GST same/other/UT state, invalid GSTIN, FY number; automations test + each event, same webhook 5x → one run; email manual/auto/bounce with test inbox only; languages Hindi/Tamil; barcode/QR scan from paper; reports CSV; Free 50 hard stop, Basic/Pro gates by direct URL; settings save/reload/effect; uninstall/reinstall; phone + keyboard + incognito.

Real-printer group: single/batch 50/250/500 print timing and collation; station auto-print, Yes/No confirmation, blocked popup Retry, reload mid-batch, two stations same order, silent kiosk mode, paper jam/wrong printer, thermal 58/80mm and 4x6 label alignment, cancelled dialog on paper.

## 13. Next 5 tasks only

1. Fix template XSS + iframe sandbox + PDF Chromium hardening.
2. Implement data-request + redact storage deletion + retention.
3. Fix cancelled-print recording and webhook stale-run recovery.
4. Close plan-gate/billing fail-open leaks; add subscription webhook.
5. Ajith decides PDF worker ($32/mo hosting) vs removing PDF claim; then provision or edit listing/plans.

STOP. No fixes made.

---

## 14. Fix status — Phases 0–5 (updated 2026-12-26, local commits only)

Nothing in this section is pushed, deployed or live-verified.
Commits sit on top of `bb1fc38` in the local clone; Ajith approval
is needed before push/deploy. Status key: **Done** = code + smoke
tests pass locally; **Partly** = code done, live/external part
still open; **Not done** = not implemented / blocked.

### Phase 0 — setup / clone branch: BLOCKED (recorded)

| Task | Status | Note |
|---|---|---|
| Clone repo / create fix branch | **Not done — blocked** | Local clone has **no git remote configured** and its history diverges from GitHub `main` (audit §2: local `c3a49dd` vs GitHub snapshot `39f11d5`, content appears synced). No branch could be created from / pushed to GitHub from this environment, and push needs Ajith's approval (incl. workflow-file permission for CI). All Phase 1–5 work therefore landed as local commits on the existing local history. Ajith: confirm repo visibility (private), reconcile local vs GitHub history, then push. |

### Phase 1 — Security (`20e186e`…`875e988`)

| # | Task | Status |
|---|---|---|
|1|Parser-based allowlist HTML sanitizer for custom templates|Done|
|2|Sandbox every preview/print iframe, strict CSP print documents|Done|
|3|Harden PDF Chromium (JS off, no file://, SSRF pinning, stream cap, non-root)|Done (live worker run still needed)|
|4|Remove known download-secret fallback, fail prod startup|Done|
|5|Fake-header-proof operator throttle, cron + bounce hardening|Done|
|6|Tawk chat only on Help click, never on customer-data pages|Partly (live bubble visibility to confirm)|

### Phase 2 — Privacy (`3fec0e8`…`bd6cff8`)

| # | Task | Status |
|---|---|---|
|1|Compile customer data-request export for owner download|Done|
|2|Shop/redact deletes stored files before DB rows, failures recorded for retry|Done|
|3|Customers/redact exact order matching, errors return 500 for Shopify retry|Done|
|4|Issued copies kept while installed, export-before-uninstall warning + download|Done|
|5|Old-file cleanup from cron too, failures kept for retry|Done|
|6|/privacy matches stored data, retention and recipients|Partly (still marked draft; final legal review is Ajith's)|

### Phase 3 — Printing (`d360b38`…`1b25e08`, fix `f6b5069`)

| # | Task | Status |
|---|---|---|
|1|Manual prints await "Did it print?" confirmation (cancel ≠ printed)|Done|
|2|Usage once per order per month, reserved at prepare|Done|
|3|Invoice number stays with cancelled order, never reissued|Done|
|4|Transactional Free usage reservation under shop lock|Done|
|5|Webhook inbox, fast reply, stuck-run resume|Done|
|6|Cron reconciliation for missed order events (enabledAt boundary)|Done|

### Phase 4 — Plans + PDF (`390eaae`…`75bd916`)

| # | Task | Status |
|---|---|---|
|1|`app_subscriptions/update` webhook ends cancelled plan|Done|
|2|Billing-check failure keeps paid plan 48h, then pauses (never cancels)|Done|
|3|Server plan check on every paid action|Done|
|4|Dev override only for listed dev stores, operator launch warnings|Done|
|5|PDF worker heartbeat + shared-S3 gate, hide PDF claims when down|Partly (worker itself not provisioned — Ajith cost decision)|
|6|15-min PDF job timeout with clear Retry, exact saved payload|Done|
|7|Invoice emails send without attachment when PDF unavailable|Done|

### Phase 5 — Remaining + docs (`2211b0f`…`1bdb981`, this file last)

| # | Task | Status |
|---|---|---|
|1|Cron retries EmailMessage + stuck-"sending" recovery; production email clearly OFF on Resend test sender (`onboarding@resend.dev` / unset `EMAIL_FROM`)|Done|
|2|Decimal-safe money (BigInt minor units) at currency decimals INR/USD 2, JPY 0, KWD 3, with tests|Done|
|3|Optimistic concurrency for templates/settings — stale save refused with "Someone else changed… Reload"|Done|
|4|Automation "Test with order" checks every condition incl. country/location, mismatches named|Done|
|5|App works with browser storage blocked (safe storage + in-memory fallback, station id via URL)|Done|
|6|Selection over 500 rejected whole with clear message (print/export/PDF), no silent drop|Done|
|7|README/DEPLOY/PROGRESS/launch-checklist/listing corrected (incl. removing "print to the right printer" — no printer routing exists); `render.yaml` lists every required setting **name**, no values|Done (listing-assets live outside this git repo — edited on disk, not in a commit)|

### Test files

`npm run test:smoke` chains, in order:
`scripts/smoke-documents.mjs`, `scripts/smoke-security.mjs`
(Phase 1), `scripts/smoke-privacy.mjs` (Phase 2),
`scripts/smoke-printing.mjs` (Phase 3),
`scripts/smoke-visual-editor.tsx`,
`scripts/smoke-plans-pdf.mjs` (Phase 4),
`scripts/smoke-phase5.mjs` (Phase 5 tasks 1–6; task 7 is docs).
Each Phase 5 task was test-first: failing smoke assertion first,
then implementation, one commit per task.

### Command results (2026-12-26, Node v24.22.1, npm 10.9.4)

| Command | Result |
|---|---|
| `npm run lint` | PASS (exit 0) |
| `npm run test:smoke` | PASS (all suites incl. smoke-phase5 tasks 1–6) |
| `npm run build` | PASS |
| `npm run typecheck` | FAIL — 17 errors, all pre-existing stale-Prisma-client fallout (`@prisma/client` has no exported `PrismaClient`, cascading `never`/implicit-any). Same 17 on `bb1fc38` before Phase 5. Not a code regression; needs a successful `prisma generate`. |
| `npx prisma generate` | FAIL in this environment — Prisma engine download `ECONNRESET` (retried, same). Network/proxy issue, not schema. |
| `npm ci` | Not run destructively. `npm ci --dry-run --ignore-scripts` PASS. Full `npm ci` previously failed here on `@prisma/engines` postinstall download `ECONNRESET` (audit §2). Re-run full `npm ci` + `prisma generate` on a normal network / CI and confirm typecheck goes to zero. |
| `npm audit --omit=dev` | Not verified (registry proxy `403 policy_denied` in audit; unchanged). |

### Migrations added by Phases 2–4 (Phase 5 added none) + undo

All idempotent (`IF NOT EXISTS`), applied by `prisma migrate deploy`
on deploy. Undo = run the SQL, then remove the migration folder;
only do this on a scratch DB — production undo loses the data in
the dropped table/column.

| Migration | Adds | Undo |
|---|---|---|
|`20261226180000_privacy_customer_data_exports`|`CustomerDataExport`|`DROP TABLE "CustomerDataExport";`|
|`20261226190000_privacy_shop_redaction_jobs`|`ShopRedactionJob`|`DROP TABLE "ShopRedactionJob";`|
|`20261226200000_print_confirmation`|`PrintJob.confirmedAt` + new statuses|`ALTER TABLE "PrintJob" DROP COLUMN "confirmedAt";` (statuses are strings, no enum to undo)|
|`20261226210000_order_usage_ledger`|`OrderUsage` (+ backfill)|`DROP TABLE "OrderUsage";`|
|`20261226220000_invoice_number_retention`|`cancelledAt` on both assignment tables + GST number uniqueness|`ALTER TABLE … DROP COLUMN "cancelledAt";` + restore old unique index (see SQL header)|
|`20261226230000_webhook_event_inbox`|`WebhookEvent`|`DROP TABLE "WebhookEvent";`|
|`20261226231000_automation_enabled_at`|`Automation.enabledAt` (+ backfill)|`ALTER TABLE "Automation" DROP COLUMN "enabledAt";`|
|`20261226232000_billing_confirmation_grace`|`Shop.billingConfirmedAt`, `billingCheckFailedAt`|drop both columns|
|`20261226233000_pdf_worker_heartbeat`|`PdfWorkerHeartbeat`|`DROP TABLE "PdfWorkerHeartbeat";`|
|`20261226234000_pdf_job_payload`|`Document.payloadJson` (exact retry payload)|`ALTER TABLE "Document" DROP COLUMN "payloadJson";`|

Phase 5 needs **no migration** (concurrency uses a hash of the
stored JSON; money/storage/selection are pure code).

### Still needs live verification / Ajith actions

1. Push approval + reconcile local/GitHub history; confirm repo private; CI green (below).
2. Deploy, then the 30-minute dev-store test below on the real store + printer.
3. PDF decision: provision worker + shared R2/S3 (steps below, ~$25/mo worker + ~$7/mo always-on web, verify current prices) or remove PDF from listing/plans.
4. Shopify: identity verification → public distribution (irreversible) → $19 registration; PCD Level 2 answers; `read_draft_orders` version + SCOPES sync + re-approval; compliance webhook subscriptions visible in Dev Dashboard.
5. Email: verified Resend domain + `EMAIL_FROM` on it, bounce webhook secret; send a real test invoice to your own inbox.
6. Launch switches only at launch: remove `DEV_PLAN_OVERRIDE`(+`_SHOPS`), `BILLING_TEST=false`, real billing trial/upgrade/downgrade/cancel test.
7. GST accountant sign-off; translation native review; backups + one tested restore; live screenshots (5 mockups exist) + screencast; trademark/domain purchase decision; support email set; Tawk bubble visible live.

### 30-minute dev-store test list

1. (3m) Open app: Home loads, menu = Home/Orders/Documents/Templates/Automations/Plans/Settings, usage matches Plans.
2. (4m) Orders: tabs, exact search `#1001`, select 3 → Print dialog → print → **Cancel** dialog → "Did it print?" → No → History shows not printed, usage unchanged. Print again → Yes → Printed badge.
3. (3m) Select >500 via Load more (or trust smoke test) → clear rejection, nothing printed. Reprint one document from History (no usage).
4. (4m) Templates: apply a design, edit store name, Save. Open same page in a second tab, save there, then save in first tab → "Someone else changed… Reload", nothing overwritten. Reload → latest shows.
5. (3m) Settings: change paper size, Save; GST on with test GSTIN, save; language Hindi, save; reload each — values stick.
6. (4m) Automations: create rule country=US, Test with an IN order → mismatch named (country). Change to IN → "Would …", no email sent. Turn rule on, place test order → run appears once; resend webhook/test again → no duplicate.
7. (3m) Email: Automations shows email OFF reason if sender not set up; after Resend setup, manual-send invoice to your own inbox; check attachment behaviour (none while PDF worker down).
8. (3m) Print station tab open → new test order queues → prints → Yes. Reload station mid-awaiting → batch still there. Incognito window: app + Orders + station still work (storage blocked).
9. (3m) Documents: invoice/packing/pick/receipt totals match Shopify order; JPY/KWD test order if available shows 0/3 decimals. Plans page prices $0/$6.99/$14.99.

### Turning the PDF worker on (when Ajith approves the cost)

1. Create private R2 (or S3) bucket. Set identical `S3_BUCKET`,
   `S3_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY_ID`,
   `S3_SECRET_ACCESS_KEY` on **web and worker** (names in
   `render.yaml`; values only in the dashboard).
2. Uncomment the worker service in `render.yaml` (Render Standard
   2GB, ~$25/mo — verify current price first) with
   `dockerCommand: npm run worker` and the same env names as web
   (`DATABASE_URL`, `SHOPIFY_API_KEY`, `SHOPIFY_API_SECRET`,
   `SHOPIFY_APP_URL`, `SCOPES`, `NODE_ENV=production`, `S3_*`,
   `DOCUMENT_LINK_SECRET`, `CHROMIUM_PATH=/usr/bin/chromium`,
   `RESEND_API_KEY`, `EMAIL_FROM`). Only set
   `CHROMIUM_ALLOW_NO_SANDBOX=true` if Chromium refuses to launch
   for sandbox reasons (documented last resort, DEPLOY.md).
3. Deploy both. Worker heartbeats every minute; within ~3 minutes
   the operator page should show PDF available and PDF buttons/
   claims reappear (heartbeat + shared S3 + Chromium all required).
4. Live-test: single PDF, combined PDF, separate-PDF ZIP, retry a
   failed job, email with PDF attachment, download link expiry.
5. Only then submit/keep PDF claims in the listing.

### CI workflow — content and steps if push is refused

`.github/workflows/ci.yml` already exists in this repo: on push +
pull request, `contents: read`, Node 22 with npm cache, placeholder
`DATABASE_URL` (no DB contacted), then `npm ci` →
`npx prisma generate` → `npm run lint` → `npm run typecheck` →
`npm run test:smoke` → `npm run build`. It has never run on GitHub
because the workflow file is not on GitHub yet (audit §2).

If push is refused (workflow permission / divergent history):
1. Ajith approves the push and, if GitHub asks, grants the
   `workflow` scope to the pushing token/app — or adds
   `.github/workflows/ci.yml` manually in the GitHub UI
   (Add file → paste the exact file from this repo → commit).
2. Reconcile local vs GitHub history first (Phase 0 blocker):
   fetch, compare trees, merge/rebase so no work is lost; do not
   force-push over GitHub `main` without checking what is there.
3. Push; watch the first CI run. Expected first-run risks:
   `prisma generate` engine download (works on GitHub runners),
   typecheck going from 17 stale-client errors to zero once the
   client generates — if real errors remain, fix them before
   merging to `main` (Render auto-deploys `main`).
4. Until CI is green, run lint + smoke + build locally before
   every push (typecheck needs a working `prisma generate`).
