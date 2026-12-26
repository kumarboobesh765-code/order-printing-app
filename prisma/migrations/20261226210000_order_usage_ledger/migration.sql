-- Phase 3 task 2: OrderUsage ledger — usage once per order per
-- calendar month (UTC), reserved at prepare time. Backfilled from
-- existing non-reprint PrintJob items (distinct order per month;
-- awaiting/unconfirmed/not_printed jobs were counted at prepare
-- under the old rule too, so they backfill as counted). Repeat
-- prints of one order in a month collapse to one row, so a shop
-- mid-month may get slots back — that is the new rule applying.
-- Idempotent; safe to re-run.
-- Undo: DROP TABLE "OrderUsage";
CREATE TABLE IF NOT EXISTS "OrderUsage" (
  "id" TEXT NOT NULL,
  "shopId" TEXT NOT NULL,
  "orderId" TEXT NOT NULL,
  "monthKey" TEXT NOT NULL,
  "source" TEXT NOT NULL DEFAULT 'manual',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "OrderUsage_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "OrderUsage_shopId_orderId_monthKey_key"
  ON "OrderUsage"("shopId", "orderId", "monthKey");
CREATE INDEX IF NOT EXISTS "OrderUsage_shopId_monthKey_idx"
  ON "OrderUsage"("shopId", "monthKey");
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'OrderUsage_shopId_fkey'
  ) THEN
    ALTER TABLE "OrderUsage"
      ADD CONSTRAINT "OrderUsage_shopId_fkey"
      FOREIGN KEY ("shopId") REFERENCES "Shop"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
INSERT INTO "OrderUsage" ("id", "shopId", "orderId", "monthKey", "source", "createdAt")
SELECT
  'backfill_' || md5(j."shopId" || '|' || i."orderId" || '|' ||
    to_char(j."createdAt", 'YYYY-MM')),
  j."shopId",
  i."orderId",
  to_char(j."createdAt", 'YYYY-MM'),
  'backfill',
  MIN(j."createdAt")
FROM "PrintJob" j
JOIN "PrintJobItem" i ON i."printJobId" = j."id"
WHERE j."isReprint" = false AND i."orderId" <> ''
GROUP BY j."shopId", i."orderId", to_char(j."createdAt", 'YYYY-MM')
ON CONFLICT ("shopId", "orderId", "monthKey") DO NOTHING;
