#!/usr/bin/env bash
# Migration tests against a throwaway Postgres (CI service container).
#
#   A  Empty database -> `prisma migrate deploy` -> rerun (idempotent)
#      -> `prisma migrate diff --from-migrations --to-schema-datamodel
#         --exit-code` (schema drift check, see known-drift note).
#   B  Upgrade: origin/main's prisma/ (extracted with `git archive`,
#      only its schema + migration SQL are used — no code from
#      origin/main is executed) -> migrate deploy on a fresh DB ->
#      seed sample shops/orders/print jobs/invoice numbers/
#      automations/email jobs -> migrate deploy current migrations ->
#      assert seeded rows, invoice numbers and usage are preserved
#      -> rerun migrate deploy (idempotent).
#
# Seeding is schema-tolerant: rows are inserted through a helper
# that only uses columns the OLD schema actually has, and tables
# the old schema lacks are skipped (then asserted empty/absent
# after upgrade, except OrderUsage which backfills from print
# history). That keeps this test valid as origin/main moves.
#
# Required env (set by .github/workflows/ci.yml):
#   CI_ADMIN_DATABASE_URL  admin DB URL (can CREATE/DROP DATABASE)
#   CI_DATABASE_URL_BASE   same server/credentials, no database path
set -euo pipefail
cd "$(dirname "$0")/.."

ADMIN_URL="${CI_ADMIN_DATABASE_URL:?CI_ADMIN_DATABASE_URL is not set}"
BASE_URL="${CI_DATABASE_URL_BASE:?CI_DATABASE_URL_BASE is not set}"
DB_A="prinvera_mig_a"
DB_B="prinvera_mig_b"
DB_SHADOW="prinvera_mig_shadow"
# NOTE: no "?schema=public" here — that is a Prisma-only URL
# parameter and psql/libpq rejects unknown URI query parameters
# ("invalid URI query parameter: schema", exit 2). These URLs are
# shared by prisma and psql; both default to the public schema.
URL_A="${BASE_URL}/${DB_A}"
URL_B="${BASE_URL}/${DB_B}"
URL_SHADOW="${BASE_URL}/${DB_SHADOW}"

command -v psql >/dev/null 2>&1 || { echo "psql client is required"; exit 1; }

psql_admin() { psql "$ADMIN_URL" -v ON_ERROR_STOP=1 -q "$@"; }
psql_db() { psql "$1" -v ON_ERROR_STOP=1 -q "${@:2}"; }
# Scalar query helper: prints the single value, trimmed.
scalar() { psql "$1" -v ON_ERROR_STOP=1 -q -t -A -c "$2" | tr -d '[:space:]'; }

failures=0
assert_eq() { # actual expected label
  if [ "$1" = "$2" ]; then
    echo "  ok: $3 ($1)"
  else
    echo "  FAIL: $3 — expected [$2], got [$1]"
    failures=$((failures + 1))
  fi
}

echo "== Recreating throwaway databases ${DB_A} / ${DB_B} / ${DB_SHADOW}"
for db in "$DB_A" "$DB_B" "$DB_SHADOW"; do
  psql_admin -c "DROP DATABASE IF EXISTS \"${db}\" WITH (FORCE)"
  psql_admin -c "CREATE DATABASE \"${db}\""
done

echo "== A: empty database -> migrate deploy"
DATABASE_URL="$URL_A" npx prisma migrate deploy
echo "== A: rerun migrate deploy (must be a no-op)"
DATABASE_URL="$URL_A" npx prisma migrate deploy
assert_eq "$(scalar "$URL_A" 'SELECT count(*) FROM "Shop"')" "0" "A: Shop table exists, empty"
assert_eq "$(scalar "$URL_A" "SELECT count(*) FROM \"_prisma_migrations\" WHERE finished_at IS NOT NULL")" \
  "$(ls prisma/migrations | grep -c '^[0-9]')" "A: every migration applied"

echo "== A: migrate diff (migrations vs schema datamodel)"
# Known, deliberate drift in hand-written migrations that Prisma's
# datamodel cannot express / does not model:
#   * expression unique index InvoiceNumberAssignment_shopId_formatted_key
#   * Automation_enabled_enabledAt_idx (extra plain index)
#   * DB-level CURRENT_TIMESTAMP defaults on @updatedAt columns
#   * Shop.emailMessage DB default is the older one-line text; the
#     schema @default (applied by the Prisma client) is newer
# Statements matching ONLY those are reported as warnings; any
# other drift fails. Remove entries here when the drift is fixed.
diff_out="$(mktemp)"
set +e
DATABASE_URL="$URL_A" npx prisma migrate diff \
  --from-migrations prisma/migrations \
  --to-schema-datamodel prisma/schema.prisma \
  --shadow-database-url "$URL_SHADOW" \
  --exit-code >"$diff_out" 2>&1
diff_code=$?
set -e
cat "$diff_out"
if [ "$diff_code" -eq 0 ]; then
  echo "  ok: no schema drift"
elif [ "$diff_code" -eq 2 ]; then
  unexpected="$(node -e '
    const fs = require("fs");
    const sql = fs.readFileSync(process.argv[1], "utf8");
    const known = [
      /DROP INDEX "InvoiceNumberAssignment_shopId_formatted_key"/,
      /DROP INDEX "Automation_enabled_enabledAt_idx"/,
      /ALTER TABLE "[A-Za-z]+" ALTER COLUMN "updatedAt" DROP DEFAULT/,
      /ALTER TABLE "Shop" ALTER COLUMN "emailMessage" SET DEFAULT/,
    ];
    const statements = sql
      .split(";")
      .map((s) => s.replace(/--.*$/gm, "").trim())
      .filter(Boolean)
      .filter((s) => !known.some((re) => re.test(s)));
    process.stdout.write(statements.join(";\n"));
  ' "$diff_out")"
  if [ -z "$unexpected" ]; then
    echo "::warning::migrate diff shows only known hand-written-migration drift (see script header)"
  else
    echo "FAIL: unexpected schema drift:"
    echo "$unexpected"
    failures=$((failures + 1))
  fi
else
  echo "FAIL: prisma migrate diff errored (exit ${diff_code})"
  failures=$((failures + 1))
fi
rm -f "$diff_out"

echo "== B: upgrade from origin/main migrations"
git fetch --no-tags origin main:refs/remotes/origin/main || \
  echo "  (git fetch failed; using existing origin/main ref if present)"
if ! git rev-parse --verify -q origin/main >/dev/null; then
  echo "FAIL: origin/main ref not available (checkout needs fetch-depth: 0)"
  exit 1
fi
echo "  origin/main = $(git rev-parse --short origin/main), HEAD = $(git rev-parse --short HEAD)"
if [ "$(git rev-parse origin/main)" = "$(git rev-parse HEAD)" ]; then
  echo "::warning::origin/main == HEAD: upgrade test degenerates to same-version redeploy"
fi
OLD_DIR="$(mktemp -d)"
trap 'rm -rf "$OLD_DIR"' EXIT
# Only prisma/ (schema + migration SQL) is extracted; nothing from
# origin/main is executed as code.
git archive origin/main prisma | tar -x -C "$OLD_DIR"
test -f "$OLD_DIR/prisma/schema.prisma"
test -d "$OLD_DIR/prisma/migrations"

DATABASE_URL="$URL_B" npx prisma migrate deploy --schema "$OLD_DIR/prisma/schema.prisma"

# Which optional tables did the old schema have? (Seed + assertions
# adapt; core tables Shop/PrintJob/Session must exist in any main.)
declare -A HAD=()
for table in InvoiceNumberAssignment NumberSeries NumberAssignment \
             AutoPrintJob InvoiceEmailJob Automation AutomationRun \
             EmailMessage Document OrderUsage; do
  HAD[$table]="$(scalar "$URL_B" "SELECT CASE WHEN to_regclass('\"${table}\"') IS NULL THEN 0 ELSE 1 END")"
  echo "  old schema has ${table}: ${HAD[$table]}"
done

echo "== B: seeding sample data into old-schema database"
psql_db "$URL_B" <<'SQL'
-- Insert helper: uses only columns that exist in this (old) schema,
-- so one seed script works across origin/main versions. Values are
-- text literals; Postgres casts them to each column type.
CREATE OR REPLACE FUNCTION pg_temp.seed_row(tbl text, data jsonb)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE cols text; vals text;
BEGIN
  IF to_regclass(format('%I', tbl)) IS NULL THEN RETURN; END IF;
  SELECT string_agg(format('%I', c.column_name), ', '),
         string_agg(format('%L', data ->> c.column_name), ', ')
    INTO cols, vals
    FROM information_schema.columns c
   WHERE c.table_schema = 'public' AND c.table_name = tbl
     AND data ? c.column_name;
  IF cols IS NULL THEN RETURN; END IF;
  EXECUTE format('INSERT INTO %I (%s) VALUES (%s)', tbl, cols, vals);
END $$;

SELECT pg_temp.seed_row('Shop', '{"id":"mig-shop-1","shopDomain":"mig-one.myshopify.com","planHandle":"pro","createdAt":"2026-12-01T09:00:00Z","updatedAt":"2026-12-01T09:00:00Z"}');
SELECT pg_temp.seed_row('Shop', '{"id":"mig-shop-2","shopDomain":"mig-two.myshopify.com","planHandle":"free","createdAt":"2026-12-01T09:00:00Z","updatedAt":"2026-12-01T09:00:00Z"}');
SELECT pg_temp.seed_row('Session', '{"id":"mig-session-1","shop":"mig-one.myshopify.com","state":"mig","accessToken":"ci-dummy"}');

-- Print history: one real batch (orders 1001+1002, Dec 2026) and
-- one reprint of 1001 (must not double-count usage backfill).
SELECT pg_temp.seed_row('PrintJob', '{"id":"mig-print-1","shopId":"mig-shop-1","documentTypes":"invoice,packing_slip","orderIdsJson":"[\"gid://shopify/Order/1001\",\"gid://shopify/Order/1002\"]","orderCount":"2","status":"printed","isReprint":"false","createdAt":"2026-12-10T10:00:00Z"}');
SELECT pg_temp.seed_row('PrintJobItem', '{"id":"mig-item-1","printJobId":"mig-print-1","orderId":"gid://shopify/Order/1001","orderName":"#1001","documentType":"invoice","position":"0","createdAt":"2026-12-10T10:00:00Z"}');
SELECT pg_temp.seed_row('PrintJobItem', '{"id":"mig-item-2","printJobId":"mig-print-1","orderId":"gid://shopify/Order/1002","orderName":"#1002","documentType":"invoice","position":"1","createdAt":"2026-12-10T10:00:00Z"}');
SELECT pg_temp.seed_row('PrintJob', '{"id":"mig-print-2","shopId":"mig-shop-1","documentTypes":"invoice","orderIdsJson":"[\"gid://shopify/Order/1001\"]","orderCount":"1","status":"reprint","isReprint":"true","createdAt":"2026-12-11T10:00:00Z"}');
SELECT pg_temp.seed_row('PrintJobItem', '{"id":"mig-item-3","printJobId":"mig-print-2","orderId":"gid://shopify/Order/1001","orderName":"#1001","documentType":"invoice","position":"0","createdAt":"2026-12-11T10:00:00Z"}');

-- Invoice numbers: legacy INV-0101 (live) + INV-0102 (cancelled
-- order; number must stay reserved), GST series at next=55 with
-- GST-0054 already issued.
SELECT pg_temp.seed_row('InvoiceNumberAssignment', '{"id":"mig-inv-1","shopId":"mig-shop-1","orderId":"gid://shopify/Order/1001","number":"101","prefix":"INV-","createdAt":"2026-12-10T10:00:00Z"}');
SELECT pg_temp.seed_row('InvoiceNumberAssignment', '{"id":"mig-inv-2","shopId":"mig-shop-1","orderId":"gid://shopify/Order/1002","number":"102","prefix":"INV-","cancelledAt":"2026-12-12T10:00:00Z","createdAt":"2026-12-10T10:00:00Z"}');
SELECT pg_temp.seed_row('NumberSeries', '{"id":"mig-series-1","shopId":"mig-shop-1","documentType":"invoice","financialYear":"2026-27","prefix":"GST-","nextNumber":"55","createdAt":"2026-12-01T09:00:00Z","updatedAt":"2026-12-10T10:00:00Z"}');
SELECT pg_temp.seed_row('NumberAssignment', '{"id":"mig-num-1","shopId":"mig-shop-1","documentType":"invoice","financialYear":"2026-27","orderId":"gid://shopify/Order/1001","refundId":"","number":"54","formattedNumber":"GST-0054","prefix":"GST-","createdAt":"2026-12-10T10:00:00Z"}');

-- Queues + automations + email.
SELECT pg_temp.seed_row('AutoPrintJob', '{"id":"mig-apj-1","shopId":"mig-shop-1","orderId":"gid://shopify/Order/1001","orderName":"#1001","status":"queued","documentTypes":"packing_slip,invoice","paperSize":"a4","attempts":"0","eventKey":"legacy:order_created","createdAt":"2026-12-10T10:00:00Z","updatedAt":"2026-12-10T10:00:00Z"}');
SELECT pg_temp.seed_row('InvoiceEmailJob', '{"id":"mig-iej-1","shopId":"mig-shop-1","orderId":"gid://shopify/Order/1001","orderName":"#1001","recipientEmail":"mig-customer@example.com","status":"pending","attempts":"0","createdAt":"2026-12-10T10:00:00Z","updatedAt":"2026-12-10T10:00:00Z"}');
SELECT pg_temp.seed_row('Automation', '{"id":"mig-auto-1","shopId":"mig-shop-1","name":"Mig rule","enabled":"true","enabledAt":"2026-12-01T09:00:00Z","event":"order_created","conditionsJson":"{}","actionsJson":"[{\"type\":\"print_station\",\"documentTypes\":[\"packing_slip\"],\"paperSize\":\"a4\"}]","successCount":"1","failureCount":"0","createdAt":"2026-12-01T09:00:00Z","updatedAt":"2026-12-10T10:00:00Z"}');
SELECT pg_temp.seed_row('AutomationRun', '{"id":"mig-run-1","shopId":"mig-shop-1","automationId":"mig-auto-1","event":"order_created","orderId":"gid://shopify/Order/1001","orderName":"#1001","status":"success","attempts":"1","idempotencyKey":"mig:run:1","createdAt":"2026-12-10T10:00:00Z","updatedAt":"2026-12-10T10:00:00Z","finishedAt":"2026-12-10T10:00:05Z"}');
SELECT pg_temp.seed_row('EmailMessage', '{"id":"mig-email-1","shopId":"mig-shop-1","orderId":"gid://shopify/Order/1001","orderName":"#1001","automationRunId":"mig-run-1","documentType":"invoice","recipientEmail":"mig-customer@example.com","subject":"Invoice","status":"queued","provider":"resend","attempts":"0","idempotencyKey":"mig:email:1","createdAt":"2026-12-10T10:00:00Z","updatedAt":"2026-12-10T10:00:00Z"}');
SELECT pg_temp.seed_row('Document', '{"id":"mig-doc-1","shopId":"mig-shop-1","batchId":"mig-batch-1","type":"invoice","kind":"file","status":"ready","fileKey":"mig-shop-1/mig-batch-1/invoice.pdf","fileName":"invoice.pdf","contentType":"application/pdf","source":"manual","attempts":"1","orderId":"gid://shopify/Order/1001","orderName":"#1001","orderIdsJson":"[\"gid://shopify/Order/1001\"]","idempotencyKey":"mig:doc:1","createdAt":"2026-12-10T10:00:00Z","updatedAt":"2026-12-10T10:00:00Z"}');

-- Usage: only if the old schema already has the ledger. When it
-- does not, the upgrade migration must backfill 2 rows for
-- mig-shop-1 / 2026-12 (orders 1001+1002; reprint excluded).
SELECT pg_temp.seed_row('OrderUsage', '{"id":"mig-usage-1","shopId":"mig-shop-1","orderId":"gid://shopify/Order/1001","monthKey":"2026-12","source":"manual","createdAt":"2026-12-10T10:00:00Z"}');
SQL

echo "== B: migrate deploy current migrations over seeded old DB"
DATABASE_URL="$URL_B" npx prisma migrate deploy
echo "== B: rerun migrate deploy (must be a no-op)"
DATABASE_URL="$URL_B" npx prisma migrate deploy

echo "== B: assertions (rows / numbers / usage preserved)"
assert_eq "$(scalar "$URL_B" 'SELECT count(*) FROM "Shop"')" "2" "B: shops preserved"
assert_eq "$(scalar "$URL_B" "SELECT \"planHandle\" FROM \"Shop\" WHERE id='mig-shop-1'")" "pro" "B: shop plan preserved"
assert_eq "$(scalar "$URL_B" 'SELECT count(*) FROM "Session"')" "1" "B: session preserved"
assert_eq "$(scalar "$URL_B" 'SELECT count(*) FROM "PrintJob"')" "2" "B: print jobs preserved"
assert_eq "$(scalar "$URL_B" 'SELECT count(*) FROM "PrintJobItem"')" "3" "B: print job items preserved"

# Optional-table row counts: seeded count when the old schema had
# the table, otherwise 0 (new empty table) — OrderUsage excepted.
assert_eq "$(scalar "$URL_B" 'SELECT count(*) FROM "InvoiceNumberAssignment"')" \
  "$(( HAD[InvoiceNumberAssignment] * 2 ))" "B: legacy invoice numbers preserved"
if [ "${HAD[InvoiceNumberAssignment]}" = "1" ]; then
  assert_eq "$(scalar "$URL_B" "SELECT \"prefix\" || \"number\" FROM \"InvoiceNumberAssignment\" WHERE id='mig-inv-1'")" \
    "INV-101" "B: INV-101 unchanged"
  assert_eq "$(scalar "$URL_B" "SELECT \"prefix\" || \"number\" FROM \"InvoiceNumberAssignment\" WHERE id='mig-inv-2'")" \
    "INV-102" "B: cancelled INV-102 still reserved"
fi
assert_eq "$(scalar "$URL_B" 'SELECT count(*) FROM "NumberAssignment"')" \
  "${HAD[NumberAssignment]}" "B: GST number assignments preserved"
if [ "${HAD[NumberAssignment]}" = "1" ]; then
  assert_eq "$(scalar "$URL_B" "SELECT \"formattedNumber\" FROM \"NumberAssignment\" WHERE id='mig-num-1'")" \
    "GST-0054" "B: GST-0054 unchanged"
  assert_eq "$(scalar "$URL_B" "SELECT \"nextNumber\" FROM \"NumberSeries\" WHERE id='mig-series-1'")" \
    "55" "B: GST series nextNumber unchanged"
fi
assert_eq "$(scalar "$URL_B" 'SELECT count(*) FROM "AutoPrintJob"')" \
  "${HAD[AutoPrintJob]}" "B: auto-print jobs preserved"
assert_eq "$(scalar "$URL_B" 'SELECT count(*) FROM "InvoiceEmailJob"')" \
  "${HAD[InvoiceEmailJob]}" "B: invoice email jobs preserved"
assert_eq "$(scalar "$URL_B" 'SELECT count(*) FROM "Automation"')" \
  "${HAD[Automation]}" "B: automations preserved"
if [ "${HAD[Automation]}" = "1" ]; then
  assert_eq "$(scalar "$URL_B" "SELECT CASE WHEN \"enabledAt\" IS NULL THEN 0 ELSE 1 END FROM \"Automation\" WHERE id='mig-auto-1'")" \
    "1" "B: enabled rule has enabledAt (seeded or backfilled)"
fi
assert_eq "$(scalar "$URL_B" 'SELECT count(*) FROM "AutomationRun"')" \
  "${HAD[AutomationRun]}" "B: automation runs preserved"
assert_eq "$(scalar "$URL_B" 'SELECT count(*) FROM "EmailMessage"')" \
  "${HAD[EmailMessage]}" "B: email messages preserved"
assert_eq "$(scalar "$URL_B" 'SELECT count(*) FROM "Document"')" \
  "${HAD[Document]}" "B: documents preserved"
if [ "${HAD[OrderUsage]}" = "1" ]; then
  expected_usage=1
else
  expected_usage=2 # backfilled: distinct non-reprint orders in 2026-12
fi
assert_eq "$(scalar "$URL_B" "SELECT count(*) FROM \"OrderUsage\" WHERE \"shopId\"='mig-shop-1' AND \"monthKey\"='2026-12'")" \
  "$expected_usage" "B: usage correct (preserved or backfilled)"

if [ "$failures" -gt 0 ]; then
  echo "Migration tests FAILED: ${failures} assertion(s)"
  exit 1
fi
echo "Migration tests passed."
