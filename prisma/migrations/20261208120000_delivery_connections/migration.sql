-- Delivery companies: a brand's keys, rates and offices (lib/delivery). Additions only.
ALTER TYPE "OperationalEventSource" ADD VALUE 'DELIVERY';

CREATE TYPE "DeliveryConnectionStatus" AS ENUM ('UNTESTED', 'OK', 'FAILING', 'AUTH_FAILED');

CREATE TABLE "DeliveryConnection" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "credentials" TEXT NOT NULL,
    "hints" JSONB NOT NULL DEFAULT '{}',
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "status" "DeliveryConnectionStatus" NOT NULL DEFAULT 'UNTESTED',
    "lastError" TEXT,
    "lastCheckedAt" TIMESTAMP(3),
    "rates" JSONB,
    "ratesUpdatedAt" TIMESTAMP(3),
    "offices" JSONB,
    "officesUpdatedAt" TIMESTAMP(3),
    "alertedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DeliveryConnection_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "DeliveryConnection_workspaceId_provider_key" ON "DeliveryConnection"("workspaceId", "provider");
CREATE INDEX "DeliveryConnection_workspaceId_idx" ON "DeliveryConnection"("workspaceId");

-- The brand's keys go with the brand.
ALTER TABLE "DeliveryConnection" ADD CONSTRAINT "DeliveryConnection_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
