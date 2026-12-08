-- A campaign's post can show several models: one row per product.
-- Adds only. "FacebookCampaign"."productId" stays, kept as the first one,
-- so the code before this release can come back (docs/plan-calculator.md, section 13).
-- No row is copied: a campaign without rows here reads its "productId" (lib/facebook/campaigns.ts).
CREATE TABLE "FacebookCampaignProduct" (
    "campaignId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "FacebookCampaignProduct_pkey" PRIMARY KEY ("campaignId","productId")
);

CREATE INDEX "FacebookCampaignProduct_productId_idx" ON "FacebookCampaignProduct"("productId");

ALTER TABLE "FacebookCampaignProduct" ADD CONSTRAINT "FacebookCampaignProduct_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "FacebookCampaign"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "FacebookCampaignProduct" ADD CONSTRAINT "FacebookCampaignProduct_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;
