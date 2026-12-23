-- Phase 4 GST: tax rules, FY number series + assignments, per-order
-- GST overrides. Idempotent; safe to re-run.
-- Undo: DROP TABLE "OrderGstOverride"; DROP TABLE "NumberAssignment";
--   DROP TABLE "NumberSeries"; DROP TABLE "TaxRule";
CREATE TABLE IF NOT EXISTS "TaxRule" (
  "id" TEXT NOT NULL, "shopId" TEXT NOT NULL, "matchType" TEXT NOT NULL,
  "matchValue" TEXT NOT NULL, "matchLabel" TEXT, "hsnSac" TEXT NOT NULL,
  "taxRate" TEXT NOT NULL DEFAULT '', "hsnConfirmed" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "TaxRule_pkey" PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "NumberSeries" (
  "id" TEXT NOT NULL, "shopId" TEXT NOT NULL, "documentType" TEXT NOT NULL,
  "financialYear" TEXT NOT NULL, "prefix" TEXT NOT NULL,
  "nextNumber" INTEGER NOT NULL DEFAULT 1,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "NumberSeries_pkey" PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "NumberAssignment" (
  "id" TEXT NOT NULL, "shopId" TEXT NOT NULL, "documentType" TEXT NOT NULL,
  "financialYear" TEXT NOT NULL, "orderId" TEXT NOT NULL,
  "refundId" TEXT NOT NULL DEFAULT '', "number" INTEGER NOT NULL,
  "formattedNumber" TEXT NOT NULL, "prefix" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "NumberAssignment_pkey" PRIMARY KEY ("id")
);
CREATE TABLE IF NOT EXISTS "OrderGstOverride" (
  "id" TEXT NOT NULL, "shopId" TEXT NOT NULL, "orderId" TEXT NOT NULL,
  "orderName" TEXT NOT NULL DEFAULT '', "customerGstin" TEXT NOT NULL DEFAULT '',
  "placeOfSupplyStateCode" TEXT NOT NULL DEFAULT '',
  "placeOfSupplyReason" TEXT NOT NULL DEFAULT '', "reverseCharge" BOOLEAN,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "OrderGstOverride_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "TaxRule_shopId_matchType_idx" ON "TaxRule"("shopId","matchType");
CREATE UNIQUE INDEX IF NOT EXISTS "NumberSeries_shopId_documentType_financialYear_key"
  ON "NumberSeries"("shopId","documentType","financialYear");
CREATE INDEX IF NOT EXISTS "NumberSeries_shopId_idx" ON "NumberSeries"("shopId");
CREATE UNIQUE INDEX IF NOT EXISTS "NumberAssignment_shopId_documentType_orderId_refundId_key"
  ON "NumberAssignment"("shopId","documentType","orderId","refundId");
CREATE UNIQUE INDEX IF NOT EXISTS "NumberAssignment_shopId_documentType_financialYear_formattedNumber_key"
  ON "NumberAssignment"("shopId","documentType","financialYear","formattedNumber");
CREATE UNIQUE INDEX IF NOT EXISTS "NumberAssignment_shopId_documentType_financialYear_number_key"
  ON "NumberAssignment"("shopId","documentType","financialYear","number");
CREATE INDEX IF NOT EXISTS "NumberAssignment_shopId_orderId_idx"
  ON "NumberAssignment"("shopId","orderId");
CREATE UNIQUE INDEX IF NOT EXISTS "OrderGstOverride_shopId_orderId_key"
  ON "OrderGstOverride"("shopId","orderId");
CREATE INDEX IF NOT EXISTS "OrderGstOverride_shopId_idx" ON "OrderGstOverride"("shopId");
DO $$ BEGIN
  ALTER TABLE "TaxRule" ADD CONSTRAINT "TaxRule_shopId_fkey"
    FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "NumberSeries" ADD CONSTRAINT "NumberSeries_shopId_fkey"
    FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "NumberAssignment" ADD CONSTRAINT "NumberAssignment_shopId_fkey"
    FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "OrderGstOverride" ADD CONSTRAINT "OrderGstOverride_shopId_fkey"
    FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
