-- The media section of a product (docs/plan-shop-page.md, phase 1). Adds only: a new table.
-- The files themselves are on the server's disk (MEDIA_DIR), not in the database.
CREATE TABLE "ProductMedia" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "variantId" TEXT,
    "kind" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "path" TEXT,
    "url" TEXT,
    "mimeType" TEXT,
    "size" INTEGER,
    "crc32" INTEGER,
    "fileName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProductMedia_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ProductMedia_path_key" ON "ProductMedia"("path");
CREATE INDEX "ProductMedia_workspaceId_productId_idx" ON "ProductMedia"("workspaceId", "productId");
CREATE INDEX "ProductMedia_variantId_idx" ON "ProductMedia"("variantId");

ALTER TABLE "ProductMedia" ADD CONSTRAINT "ProductMedia_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "ProductMedia" ADD CONSTRAINT "ProductMedia_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ProductVariant"("id") ON DELETE SET NULL ON UPDATE CASCADE;
