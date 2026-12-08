-- The media section becomes the one home of a product's pictures (docs/plan-shop-page.md, phase 1-b).
ALTER TABLE "ProductImage" ADD COLUMN "isSwatch" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "ProductMedia" ADD COLUMN "imageId" TEXT;

CREATE UNIQUE INDEX "ProductMedia_imageId_key" ON "ProductMedia"("imageId");

ALTER TABLE "ProductMedia" ADD CONSTRAINT "ProductMedia_imageId_fkey" FOREIGN KEY ("imageId") REFERENCES "ProductImage"("id") ON DELETE CASCADE ON UPDATE CASCADE;
