-- Phase 3 task 3: an invoice number stays with its order after
-- cancellation and is never issued to another order.
-- - cancelledAt stamps retention on both assignment tables.
-- - GST formatted numbers become unique per shop + document type
--   across ALL financial years (was per-FY): a series reset must
--   skip numbers already issued, allocation does that in code.
-- - Legacy formatted numbers (prefix + zero-padded sequence) get a
--   matching expression unique index.
-- NOTE: if historical data already contains the same formatted
-- number issued to two orders (possible across FY resets before
-- this), creating these indexes fails and the deploy stops — those
-- numbers are already on issued documents and need a human
-- decision; silently keeping duplicates would hide the problem.
-- Idempotent; safe to re-run.
-- Undo: DROP INDEX "NumberAssignment_shopId_documentType_formattedNumber_key";
--       DROP INDEX "InvoiceNumberAssignment_shopId_formatted_key";
--       ALTER TABLE "InvoiceNumberAssignment" DROP COLUMN "cancelledAt";
--       ALTER TABLE "NumberAssignment" DROP COLUMN "cancelledAt";
ALTER TABLE "InvoiceNumberAssignment"
  ADD COLUMN IF NOT EXISTS "cancelledAt" TIMESTAMP(3);
ALTER TABLE "NumberAssignment"
  ADD COLUMN IF NOT EXISTS "cancelledAt" TIMESTAMP(3);
DROP INDEX IF EXISTS "NumberAssignment_shopId_documentType_financialYear_formattedNumber_key";
CREATE UNIQUE INDEX IF NOT EXISTS "NumberAssignment_shopId_documentType_formattedNumber_key"
  ON "NumberAssignment"("shopId", "documentType", "formattedNumber");
CREATE UNIQUE INDEX IF NOT EXISTS "InvoiceNumberAssignment_shopId_formatted_key"
  ON "InvoiceNumberAssignment"(
    "shopId",
    ("prefix" || CASE
      WHEN length("number"::text) >= 4 THEN "number"::text
      ELSE lpad("number"::text, 4, '0')
    END)
  );
