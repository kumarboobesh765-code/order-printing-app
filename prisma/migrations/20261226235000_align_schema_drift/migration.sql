-- Align DB with schema.prisma (migrate diff drift):
-- * updatedAt columns get DB DEFAULT CURRENT_TIMESTAMP, matching
--   @default(now()) @updatedAt in the schema (raw inserts included).
-- * Shop.emailMessage DB default updated to the schema @default text.
-- * Automation(enabled, enabledAt) index already created by
--   20261226231000; now also declared in schema, ensured here.
ALTER TABLE "Shop" ALTER COLUMN "updatedAt" SET DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "TemplatePreset" ALTER COLUMN "updatedAt" SET DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "SavedPreset" ALTER COLUMN "updatedAt" SET DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "AutoPrintJob" ALTER COLUMN "updatedAt" SET DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "InvoiceEmailJob" ALTER COLUMN "updatedAt" SET DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "Document" ALTER COLUMN "updatedAt" SET DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "TaxRule" ALTER COLUMN "updatedAt" SET DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "NumberSeries" ALTER COLUMN "updatedAt" SET DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "OrderGstOverride" ALTER COLUMN "updatedAt" SET DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "Automation" ALTER COLUMN "updatedAt" SET DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "AutomationRun" ALTER COLUMN "updatedAt" SET DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "EmailMessage" ALTER COLUMN "updatedAt" SET DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "CustomerDataExport" ALTER COLUMN "updatedAt" SET DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "ShopRedactionJob" ALTER COLUMN "updatedAt" SET DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "WebhookEvent" ALTER COLUMN "updatedAt" SET DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "PdfWorkerHeartbeat" ALTER COLUMN "updatedAt" SET DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "Shop" ALTER COLUMN "emailMessage" SET DEFAULT 'Hi {{ customer.name }},

Thank you for your order {{ order.name }}. Your document is attached as a PDF.

{{ shop.name }}';
CREATE INDEX IF NOT EXISTS "Automation_enabled_enabledAt_idx" ON "Automation"("enabled", "enabledAt");
