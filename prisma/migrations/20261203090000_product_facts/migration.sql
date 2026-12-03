-- A product's facts, one column each, next to the description lines the catalog
-- link writes for them today (lib/catalog/facts.ts). Additive only: 18 columns
-- on Product, every one optional or with a default. Nothing reads them yet, so
-- the code before this migration runs on it unchanged.

-- AlterTable
ALTER TABLE "Product" ADD COLUMN     "availability" TEXT,
ADD COLUMN     "heat" TEXT,
ADD COLUMN     "lengthUnit" TEXT,
ADD COLUMN     "lengthValue" TEXT,
ADD COLUMN     "look" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "material" TEXT,
ADD COLUMN     "priceUnit" TEXT,
ADD COLUMN     "qtyPerUnit" TEXT,
ADD COLUMN     "sellBy" TEXT,
ADD COLUMN     "singleColour" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "thicknessUnit" TEXT,
ADD COLUMN     "thicknessValue" TEXT,
ADD COLUMN     "warranty" TEXT,
ADD COLUMN     "water" TEXT,
ADD COLUMN     "wholesaleMin" TEXT,
ADD COLUMN     "wholesalePrice" TEXT,
ADD COLUMN     "widthUnit" TEXT,
ADD COLUMN     "widthValue" TEXT;
