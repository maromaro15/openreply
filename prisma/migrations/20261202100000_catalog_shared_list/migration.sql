-- The catalog link's shared list: every card of the form kept on the server,
-- and the 6-digit code that opens the list. Additive only: one nullable column
-- on this branch's CatalogLink and one new table with its indexes.

-- AlterTable
ALTER TABLE "CatalogLink" ADD COLUMN     "pinHash" TEXT;

-- CreateTable
CREATE TABLE "CatalogCard" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "data" JSONB NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "productId" TEXT,
    "sentVersion" INTEGER,
    "photoIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CatalogCard_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CatalogCard_workspaceId_clientId_key" ON "CatalogCard"("workspaceId", "clientId");

-- CreateIndex
CREATE INDEX "CatalogCard_workspaceId_productId_idx" ON "CatalogCard"("workspaceId", "productId");
