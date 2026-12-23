-- Initial PostgreSQL schema for cloud staging (Render + Neon).
-- Hand-written from prisma/schema.prisma because the Prisma engine download
-- is blocked in the build VM; equivalent to `prisma migrate diff --from-empty`.
-- Replaces the earlier SQLite migrations (dev-only data, nothing to migrate).

-- CreateTable
CREATE TABLE "Session" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "isOnline" BOOLEAN NOT NULL DEFAULT false,
    "scope" TEXT,
    "expires" TIMESTAMP(3),
    "accessToken" TEXT NOT NULL,
    "userId" BIGINT,
    "firstName" TEXT,
    "lastName" TEXT,
    "email" TEXT,
    "accountOwner" BOOLEAN NOT NULL DEFAULT false,
    "locale" TEXT,
    "collaborator" BOOLEAN DEFAULT false,
    "emailVerified" BOOLEAN DEFAULT false,
    "refreshToken" TEXT,
    "refreshTokenExpires" TIMESTAMP(3),

    CONSTRAINT "Session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Shop" (
    "id" TEXT NOT NULL,
    "shopDomain" TEXT NOT NULL,
    "planHandle" TEXT NOT NULL DEFAULT 'free',
    "templateSettingsJson" TEXT,
    "defaultDocuments" TEXT NOT NULL DEFAULT 'packing_slip,invoice',
    "defaultPaperSize" TEXT NOT NULL DEFAULT 'a4',
    "defaultSort" TEXT NOT NULL DEFAULT 'age',
    "pickListMode" TEXT NOT NULL DEFAULT 'consolidated',
    "printByFulfilment" BOOLEAN NOT NULL DEFAULT false,
    "autoEmailInvoice" BOOLEAN NOT NULL DEFAULT false,
    "installedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "uninstalledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Shop_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PrintJob" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "documentTypes" TEXT NOT NULL,
    "orderIdsJson" TEXT NOT NULL,
    "orderCount" INTEGER NOT NULL,
    "paperSize" TEXT NOT NULL DEFAULT 'a4',
    "sortBy" TEXT NOT NULL DEFAULT 'age',
    "pickListMode" TEXT NOT NULL DEFAULT 'consolidated',
    "byFulfilment" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'printed',
    "isReprint" BOOLEAN NOT NULL DEFAULT false,
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PrintJob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PrintJobItem" (
    "id" TEXT NOT NULL,
    "printJobId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "orderName" TEXT NOT NULL,
    "documentType" TEXT NOT NULL,
    "fulfilmentId" TEXT,
    "position" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PrintJobItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TemplatePreset" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "documentType" TEXT NOT NULL,
    "settingsJson" TEXT NOT NULL,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TemplatePreset_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SavedPreset" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "documentTypes" TEXT NOT NULL,
    "paperSize" TEXT NOT NULL DEFAULT 'a4',
    "sortBy" TEXT NOT NULL DEFAULT 'age',
    "pickListMode" TEXT NOT NULL DEFAULT 'consolidated',
    "byFulfilment" BOOLEAN NOT NULL DEFAULT false,
    "filtersJson" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SavedPreset_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Shop_shopDomain_key" ON "Shop"("shopDomain");

-- CreateIndex
CREATE INDEX "PrintJob_shopId_createdAt_idx" ON "PrintJob"("shopId", "createdAt");

-- CreateIndex
CREATE INDEX "PrintJobItem_printJobId_idx" ON "PrintJobItem"("printJobId");

-- CreateIndex
CREATE INDEX "PrintJobItem_orderId_idx" ON "PrintJobItem"("orderId");

-- CreateIndex
CREATE INDEX "TemplatePreset_shopId_documentType_idx" ON "TemplatePreset"("shopId", "documentType");

-- CreateIndex
CREATE INDEX "SavedPreset_shopId_idx" ON "SavedPreset"("shopId");

-- AddForeignKey
ALTER TABLE "PrintJob" ADD CONSTRAINT "PrintJob_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PrintJobItem" ADD CONSTRAINT "PrintJobItem_printJobId_fkey" FOREIGN KEY ("printJobId") REFERENCES "PrintJob"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TemplatePreset" ADD CONSTRAINT "TemplatePreset_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SavedPreset" ADD CONSTRAINT "SavedPreset_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;
