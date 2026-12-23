# Cloud staging deploy — Render (free) + Neon Postgres (free)

Goal: the app runs in the cloud 24×7, so no local `npm run dev` on the slow
Windows machine. Code pushed to GitHub `main` auto-deploys to Render.
Total cost: ₹0 on free tiers (caveats at the bottom).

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
| `SCOPES` | `read_orders,read_products,read_locations,read_fulfillments` | already set by blueprint |
| `DATABASE_URL` | Neon connection string from Step 1 | Neon dashboard |
| `SHOPIFY_API_KEY` | Client ID of "Order Printing Dev" | Dev Dashboard → Apps → Order Printing Dev → Settings → Client credentials |
| `SHOPIFY_API_SECRET` | Client secret of "Order Printing Dev" | same place — click reveal; paste only into Render |
| `SHOPIFY_APP_URL` | leave blank for the very first deploy | set in Step 4 |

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
   - Scopes stay `read_orders,read_products,read_locations,read_fulfillments`.
   - Release the version. (Shopify may ask for passkey verification —
     complete it in your browser.)
   - Alternative: from your machine once, update `shopify.app.toml`
     `application_url` + `redirect_urls` to the Render URL and run
     `npm run deploy` — same result, but the dashboard way needs no
     local server.

## Step 5 — Verify on the dev store

1. Open https://admin.shopify.com/store/order-printing-dev → Apps →
   **Order Printing Dev**. If it asks to install/update, accept.
2. First load may take ~30–60s (free tier waking up). Then:
   - Home loads (Free plan usage, checklist).
   - **Orders queue** lists #1001 (paid ₹999), #1002 (unpaid ₹3,997),
     #1003 (paid ₹1,499).
   - Select all → Print (A4) → collated pick list + slips + invoices;
     #1002 shows the COD collect amount.
   - Print history shows the job; single-document reprint works.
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
- **Orders queue protected-data error**: already enabled in Dev
  Dashboard (Level 1 + name/email/phone/address); if it reappears,
  re-check Settings → Access requests on the app.
- **Blank frame in admin**: free tier asleep — wait 60s, refresh.
