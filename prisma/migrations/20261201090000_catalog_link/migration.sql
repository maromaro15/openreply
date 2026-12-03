-- Catalog link: one public form link per brand, and what its products need.
-- Additive only: a new value on this branch's ProductSource, nullable columns
-- on this branch's ProductVariant and ProductImage, a new table with its
-- indexes, and a foreign key between this branch's tables.

-- AlterEnum
ALTER TYPE "ProductSource" ADD VALUE 'CATALOG_LINK';

-- AlterTable
ALTER TABLE "ProductVariant" ADD COLUMN     "hex" TEXT;

-- AlterTable
ALTER TABLE "ProductImage" ADD COLUMN     "variantId" TEXT;

-- CreateTable
CREATE TABLE "CatalogLink" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "tokenEncrypted" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "codePrefix" TEXT NOT NULL,
    "createdByUserId" TEXT,
    "lastUsedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CatalogLink_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CatalogLink_workspaceId_key" ON "CatalogLink"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "CatalogLink_tokenHash_key" ON "CatalogLink"("tokenHash");

-- CreateIndex
CREATE INDEX "ProductImage_variantId_idx" ON "ProductImage"("variantId");

-- AddForeignKey
ALTER TABLE "ProductImage" ADD CONSTRAINT "ProductImage_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE SET NULL ON UPDATE CASCADE;
