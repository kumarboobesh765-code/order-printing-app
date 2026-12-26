# Cloud staging deploy — Render (free) + Neon Postgres (free)

Goal: the app runs in the cloud 24×7, so no local `npm run dev` on the slow
Windows machine. Code pushed to GitHub `main` auto-deploys to Render.
Total cost: ₹0 on free tiers (caveats at the bottom).

This covers the full build: bulk/collated printing, Free/Basic/Pro
plans (all visible), auto-print station with print confirmation + optional
silent printing, reprints on every plan, public landing (`/`) and
draft privacy page (`/privacy`). Before pushing to `main`, the checks
(lint, typecheck, smoke, build — CI in `.github/workflows/ci.yml`
once the workflow is on GitHub, otherwise locally) must be green —
Render auto-deploys whatever lands on `main`.

You (Ajith) do the account signups and paste the secrets yourself —
never paste `SHOPIFY_API_SECRET` or the database password into chat.

---

## Step 1 — Neon Postgres (free database, ~3 min)

1. Go to https://neon.tech → **Sign up** (use "Continue with GitHub").
2. **Create project**: name `order-printing-app`, Postgres version default,
   region: pick **AWS Asia Pacific (Singapore)** or the closest to India.
3. On the project dashboard, copy the **connection string**. It looks like:
   `postgresql://user:password@ep-xxxx.ap-southeast-1.aws.neon.tech/neondb?sslmode=require`
   Keep it handy for Step 3. Make sure it ends with `?sslmode=require`
   (add it if missing).

## Step 2 — Render web service from this repo (~5 min)

1. Go to https://render.com → **Get Started** → sign up with **GitHub**
   (account `kumarboobesh765-code`). Authorise Render to access the
   private repo `order-printing-app` when asked.
2. Dashboard → **New +** → **Blueprint**.
3. Select the repository **`kumarboobesh765-code/order-printing-app`**.
   Render reads `render.yaml` from the repo root and shows one free web
   service named `order-printing-app` (Docker runtime).
4. Click **Apply / Create**. Render will ask for the env vars marked
   `sync: false` — fill them in Step 3 before/while the first deploy runs.

## Step 3 — Environment variables (in Render dashboard)

Service → **Environment** → add/verify:

| Key | Value | Where to get it |
|---|---|---|
| `NODE_ENV` | `production` | already set by blueprint |
| `SCOPES` | `read_orders,read_products,read_locations,read_fulfillments` | already set by blueprint (draft-orders scope: see Step 4 note) |
| `DATABASE_URL` | Neon connection string from Step 1 | Neon dashboard |
| `SHOPIFY_API_KEY` | Client ID of "Order Printing Dev" | Dev Dashboard → Apps → Order Printing Dev → Settings → Client credentials |
| `SHOPIFY_API_SECRET` | Client secret of "Order Printing Dev" | same place — click reveal; paste only into Render |
| `SHOPIFY_APP_URL` | leave blank for the very first deploy | set in Step 4 |
| `BILLING_TEST` | `true` | already set by blueprint; set `false` only at public launch |
| `SUPPORT_EMAIL` | real support inbox | shown on landing/`/privacy`/Settings; no placeholder is shown when unset — set it before launch |
| `TAWK_PROPERTY_ID` | optional | Tawk.to support chat: create free account at tawk.to, add a property, copy IDs from Administration → Channels → Chat Widget embed code (`embed.tawk.to/<PROPERTY>/<WIDGET>`). Bubble appears bottom-right inside the app, labelled with shop domain/name; hidden until set |
| `TAWK_WIDGET_ID` | optional | widget id from same embed code; leave unset for the default widget |
| `RESEND_API_KEY` | optional | enables document emails; without it jobs queue pending |
| `RESEND_WEBHOOK_SECRET` | optional | Resend bounce webhook signing secret (`/webhooks/email/bounce`) |
| `EMAIL_FROM` | required in production for email | From address on a Resend-verified domain you own; unset or the Resend test sender (`onboarding@resend.dev`) turns production email clearly OFF |
| `OPERATOR_PASSWORD_HASH` | optional | scrypt hash for `/operator` login (see `app/lib/operator.server.ts` for the generate command); area disabled until set |
| `OPERATOR_SESSION_SECRET` | optional | long random string signing operator sessions |
| `ERROR_WEBHOOK_URL` | optional | https webhook for scrubbed error alerts (no customer data) |
| `CRON_SECRET` | optional | Bearer secret for `GET /cron/email-retry`; endpoint disabled until set | Each run retries legacy invoice emails AND Phase 5 EmailMessages (incl. stuck-"sending" recovery), resumes webhook events, reconciles missed orders, times out stale PDF jobs, and does retention/redaction cleanup |
| `DOCUMENT_LINK_SECRET` | optional | Signs download links (else `SHOPIFY_API_SECRET`; production refuses to start with neither) |
| `DOCUMENT_STORAGE_DIR` | dev only | Local generated-file fallback (ephemeral) |
| `CHROMIUM_PATH` / `CHROMIUM_ALLOW_NO_SANDBOX` | worker | Chromium binary / documented sandbox last resort (see worker section) |
| `SHOP_CUSTOM_DOMAIN` | optional | Extra custom shop domain for the Shopify app config |
| `S3_BUCKET` / `S3_ENDPOINT` / `S3_REGION` / `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` | PDF worker | Shared storage, identical on web + worker |

Dev-only: `DEV_PLAN_OVERRIDE=basic|pro` forces a plan for testing
ONLY for stores listed in `DEV_PLAN_OVERRIDE_SHOPS` (comma-separated
shop domains, e.g. `order-printing-dev.myshopify.com`) and only while
`BILLING_TEST` is not `false`. With no listed store it never applies,
so staging env cannot grant a paid plan to a real store. Remove both
before launch; the operator page shows launch warnings while either
test billing or the override remains set. Full env-var
table: README "Environment variables".

Save. The first deploy builds the Docker image, runs
`prisma migrate deploy` against Neon (creates all tables), then starts
the server. Watch **Logs** until you see the server listening line.
First build takes ~3–6 minutes.

## Step 4 — Point the app at its Render URL

1. Your service URL is shown at the top of the Render service page, e.g.
   `https://order-printing-app.onrender.com` (if the name was taken, yours
   will have a suffix — use the exact URL Render shows).
2. In Render → Environment, set
   `SHOPIFY_APP_URL` = that URL (no trailing slash). Save →
   Render redeploys automatically.
3. In the **Shopify Dev Dashboard** (dev.shopify.com) → Apps →
   **Order Printing Dev** → create a new **version** (or edit configuration):
   - **App URL**: `https://<your-render-url>`
   - **Redirect URLs**: `https://<your-render-url>/auth/callback`
   - Scopes stay `read_orders,read_products,read_locations,read_fulfillments`
     for now. Draft-order printing needs `read_draft_orders` (already in
     `shopify.app.toml.example`): when you release a version with it,
     add it to the Render `SCOPES` env in the same change and re-approve
     on the store — until then the Draft orders section shows a scope
     banner and everything else keeps working. Keep the Dev Dashboard
     version, `shopify.app.toml` and Render `SCOPES` in sync.
   - Release the version. (Shopify may ask for passkey verification —
     complete it in your browser.)
   - Webhooks: the six automation order topics (create/paid/fulfilled/
     partly-fulfilled/cancelled, refunds create) and
     `app_subscriptions/update` are self-registered by the app via
     Admin GraphQL on load (no action needed). The other subscriptions
     declared in `shopify.app.toml.example` — `app/uninstalled`,
     `app/scopes_update`, and the compliance topics
     `customers/data_request`, `customers/redact`, `shop/redact` —
     come from the app version configuration; verify they are present
     in the Dev Dashboard before launch.
   - Alternative: from your machine once, update `shopify.app.toml`
     `application_url` + `redirect_urls` to the Render URL and run
     `npm run deploy` — same result, but the dashboard way needs no
     local server.

## Step 5 — Verify on the dev store

1. Open https://admin.shopify.com/store/order-printing-dev → Apps →
   **Order Printing Dev**. If it asks to install/update, accept.
2. First load may take ~30–60s (free tier waking up). Then:
   - The single Shopify admin menu (`s-app-nav`) shows Home / Orders /
     Documents / Templates / Automations / Plans / Settings — no
     second in-app sidebar. Plans offers Free, Basic and Pro.
   - Home loads (Free plan usage, checklist).
   - **Orders** lists #1001 (paid ₹999), #1002 (unpaid ₹3,997),
     #1003 (paid ₹1,499), with COD/refund badges as applicable. The
     list uses a light GraphQL query; full details load at print time.
     Render Logs show `[graphql] PrintQueueOrders
     requestedQueryCost=…` per queue load.
   - Select all → Print (A4) → collated pick list + slips + invoices;
     #1002 shows the COD collect amount.
   - Print history shows the job; single-document reprint works on
     Free too and does not count against usage.
   - **Print station**: enable auto-print in Settings, leave the
     station page open, place a test order — the batch opens the print
     dialog there, then asks "Did these print?" (Yes = done, No =
     requeue). Silent printing stays off unless you enable it on that
     device after Chrome `--kiosk-printing` setup.
   - Public pages: `/` shows the landing page (Free/Basic/Pro pricing) and
     `/privacy` shows the draft privacy policy. If `SUPPORT_EMAIL` is
     set, both footers and Settings show it; if unset, no fake address
     appears (development builds show a setup warning instead).
3. From now on: code pushed to GitHub `main` → Render auto-deploys →
   refresh the app in Shopify admin to test. No local server needed.

## Free-tier caveats (honest list)

- **Render free web service sleeps** after ~15 min without traffic.
  First request after sleep takes ~30–60s; Shopify admin may show a
  loading frame meanwhile — refresh once if it looks stuck.
  750 free instance-hours/month is plenty for staging.
- **Neon free**: 0.5 GB storage, compute auto-suspends when idle
  (wakes in ~1s), enough for staging and early production.
- Webhooks from Shopify will wake the service; a sleeping service can
  delay webhook handling by the wake-up time. Fine for staging; before
  public launch, move to a paid always-on instance (~$7/mo Render
  Starter or similar) — surface that cost before committing.
- The database is now Postgres everywhere. Local `npm run dev` also
  needs a `DATABASE_URL` (create a free Neon **branch** for local dev
  and put its connection string in `.env`), or just use cloud staging.

## Troubleshooting

- **Deploy fails at `prisma migrate deploy`**: check `DATABASE_URL`
  is the full Neon string with `?sslmode=require`, no quotes/spaces.
- **App loads but auth loops / "invalid redirect"**: `SHOPIFY_APP_URL`
  in Render and App URL + redirect URL in Dev Dashboard must match
  the Render URL exactly (https, no trailing slash).
- **Orders protected-data error**: already enabled in Dev
  Dashboard (Level 1 + name/email/phone/address); if it reappears,
  re-check Settings → Access requests on the app.
- **Draft orders banner**: `read_draft_orders` not released yet — see
  Step 4 scope note. Everything else keeps working.
- **"Shopify GraphQL throttled"**: the app already retries THROTTLED
  responses with a delay (see `[graphql] … THROTTLED` in Render Logs,
  with `requestedQueryCost` per query); if it still surfaces, wait a
  minute and reload.
- **No support email shown**: set `SUPPORT_EMAIL` in Render
  Environment and redeploy; there is deliberately no placeholder.
- **Blank frame in admin**: free tier asleep — wait 60s, refresh.

## Phase 1 worker/PDF env (code only)
Web enqueues via pg-boss; PDFs need the worker running with Chromium. Do not add the Render worker service until the paid plan is approved (see commented block in render.yaml). Env: `CHROMIUM_PATH` (Dockerfile sets /usr/bin/chromium), optional `S3_*` storage (else local ephemeral), `DOCUMENT_STORAGE_DIR`, `DOCUMENT_LINK_SECRET` (or `SHOPIFY_API_SECRET`; production refuses to start with neither — there is no default secret).

PDF Chromium hardening: JavaScript is disabled in the render page, request interception allows only `data:`/`about:` (no `file://`, no network from templates), remote images are fetched by Node over https with the connection pinned to a DNS-validated public IP (anti DNS-rebinding), no redirects, streaming 2MB cap, and the container runs as a non-root user with Chromium's sandbox ON. If the host cannot provide user namespaces or the setuid sandbox helper and Chromium refuses to launch, set `CHROMIUM_ALLOW_NO_SANDBOX=true` as a documented last resort — it retries with `--no-sandbox` (JS-off, interception, CSP and non-root still apply) and logs a warning on every launch. Prefer fixing host sandboxing over setting it. Migration `20261223230000_documents_phase1` is idempotent; undo instructions in its SQL header.

Phase 5 automations: webhook topics self-register on app load
(orders create/paid/fulfilled/partly-fulfilled/cancelled, refunds
create) — no Dev Dashboard step, no new permissions. Migration
`20261224010000_phase5_automations` idempotent. PDF-attached
emails send without a PDF attachment until it runs. The worker
heartbeats every minute into `PdfWorkerHeartbeat`; PDF buttons and
plan claims only appear with a recent heartbeat (≤3 min) AND shared
S3 (identical `S3_*` bucket/endpoint on web and worker) AND Chromium.
Otherwise the operator page explains exactly what is missing and new
PDF jobs are refused instead of queueing forever.


## Operations (Phase 7)

- Uptime: point a monitor at `GET /health` (200 = DB ok, 503 = down).
- Operator area: `/operator` (separate password login; shops/plans/
  usage/failed jobs/health, no customer details).
- Backups: enable Neon/Render backups and test one restore into a
  scratch DB before launch; record it in `docs/launch-checklist.md`.
- Launch checklist, listing copy, screenshots/demo plan and reviewer
  instructions: `docs/launch-checklist.md`.
