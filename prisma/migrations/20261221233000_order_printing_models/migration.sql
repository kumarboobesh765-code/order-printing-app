-- CreateTable
CREATE TABLE "Shop" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shopDomain" TEXT NOT NULL,
    "planHandle" TEXT NOT NULL DEFAULT 'free',
    "templateSettingsJson" TEXT,
    "defaultDocuments" TEXT NOT NULL DEFAULT 'packing_slip,invoice',
    "defaultPaperSize" TEXT NOT NULL DEFAULT 'a4',
    "defaultSort" TEXT NOT NULL DEFAULT 'age',
    "pickListMode" TEXT NOT NULL DEFAULT 'consolidated',
    "printByFulfilment" BOOLEAN NOT NULL DEFAULT false,
    "autoEmailInvoice" BOOLEAN NOT NULL DEFAULT false,
    "installedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "uninstalledAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "PrintJob" (
    "id" TEXT NOT NULL PRIMARY KEY,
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
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PrintJob_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "PrintJobItem" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "printJobId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "orderName" TEXT NOT NULL,
    "documentType" TEXT NOT NULL,
    "fulfilmentId" TEXT,
    "position" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PrintJobItem_printJobId_fkey" FOREIGN KEY ("printJobId") REFERENCES "PrintJob" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "TemplatePreset" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shopId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "documentType" TEXT NOT NULL,
    "settingsJson" TEXT NOT NULL,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "TemplatePreset_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "SavedPreset" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shopId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "documentTypes" TEXT NOT NULL,
    "paperSize" TEXT NOT NULL DEFAULT 'a4',
    "sortBy" TEXT NOT NULL DEFAULT 'age',
    "pickListMode" TEXT NOT NULL DEFAULT 'consolidated',
    "byFulfilment" BOOLEAN NOT NULL DEFAULT false,
    "filtersJson" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "SavedPreset_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop" ("id") ON DELETE CASCADE ON UPDATE CASCADE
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
