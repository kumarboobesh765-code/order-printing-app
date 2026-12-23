-- Idempotent: live DB already has Shop.autoPrintEnabled (hotfix migration
-- 20261223000000_add_shop_auto_print_enabled applied 2026-12-23).
-- Phase 2: billing sync fields, auto-print settings + queue, invoice email queue.
-- Hand-written Postgres (Prisma engine blocked in build VM), cross-checked
-- column-by-column against prisma/schema.prisma.

ALTER TABLE "Shop" ADD COLUMN IF NOT EXISTS "billingSubscriptionId" TEXT;
ALTER TABLE "Shop" ADD COLUMN IF NOT EXISTS "billingStatus" TEXT;
ALTER TABLE "Shop" ADD COLUMN IF NOT EXISTS "autoPrintEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Shop" ADD COLUMN IF NOT EXISTS "autoPrintDocuments" TEXT NOT NULL DEFAULT 'packing_slip,invoice';
ALTER TABLE "Shop" ADD COLUMN IF NOT EXISTS "autoPrintPaperSize" TEXT NOT NULL DEFAULT 'a4';
ALTER TABLE "Shop" ADD COLUMN IF NOT EXISTS "autoPrintPayment" TEXT NOT NULL DEFAULT 'any';

CREATE TABLE IF NOT EXISTS "AutoPrintJob" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "orderName" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "documentTypes" TEXT NOT NULL DEFAULT 'packing_slip,invoice',
    "paperSize" TEXT NOT NULL DEFAULT 'a4',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "printedAt" TIMESTAMP(3),

    CONSTRAINT "AutoPrintJob_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "InvoiceEmailJob" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "orderName" TEXT NOT NULL,
    "recipientEmail" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "sentAt" TIMESTAMP(3),

    CONSTRAINT "InvoiceEmailJob_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "AutoPrintJob_shopId_orderId_key" ON "AutoPrintJob"("shopId", "orderId");
CREATE INDEX IF NOT EXISTS "AutoPrintJob_shopId_status_createdAt_idx" ON "AutoPrintJob"("shopId", "status", "createdAt");
CREATE UNIQUE INDEX IF NOT EXISTS "InvoiceEmailJob_shopId_orderId_key" ON "InvoiceEmailJob"("shopId", "orderId");
CREATE INDEX IF NOT EXISTS "InvoiceEmailJob_shopId_status_createdAt_idx" ON "InvoiceEmailJob"("shopId", "status", "createdAt");

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AutoPrintJob_shopId_fkey') THEN
    ALTER TABLE "AutoPrintJob" ADD CONSTRAINT "AutoPrintJob_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'InvoiceEmailJob_shopId_fkey') THEN
    ALTER TABLE "InvoiceEmailJob" ADD CONSTRAINT "InvoiceEmailJob_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
