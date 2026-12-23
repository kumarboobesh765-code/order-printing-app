-- Custom invoice numbering assignments (one stable number per order).
-- Idempotent (IF NOT EXISTS) like prior migrations.
CREATE TABLE IF NOT EXISTS "InvoiceNumberAssignment" (
  "id" TEXT NOT NULL,
  "shopId" TEXT NOT NULL,
  "orderId" TEXT NOT NULL,
  "number" INTEGER NOT NULL,
  "prefix" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "InvoiceNumberAssignment_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "InvoiceNumberAssignment_shopId_orderId_key"
  ON "InvoiceNumberAssignment"("shopId", "orderId");
CREATE UNIQUE INDEX IF NOT EXISTS "InvoiceNumberAssignment_shopId_number_key"
  ON "InvoiceNumberAssignment"("shopId", "number");
CREATE INDEX IF NOT EXISTS "InvoiceNumberAssignment_shopId_idx"
  ON "InvoiceNumberAssignment"("shopId");
DO $$ BEGIN
  ALTER TABLE "InvoiceNumberAssignment"
    ADD CONSTRAINT "InvoiceNumberAssignment_shopId_fkey"
    FOREIGN KEY ("shopId") REFERENCES "Shop"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
