-- The shop's branches, a kind of the knowledge base: the bot answers "where are you?" with the nearest one.
ALTER TYPE "KnowledgeEntryKind" ADD VALUE 'BRANCH';

ALTER TABLE "KnowledgeEntry" ADD COLUMN "wilaya" INTEGER;
ALTER TABLE "KnowledgeEntry" ADD COLUMN "city" TEXT;
ALTER TABLE "KnowledgeEntry" ADD COLUMN "mapsUrl" TEXT;
ALTER TABLE "KnowledgeEntry" ADD COLUMN "videoUrl" TEXT;
ALTER TABLE "KnowledgeEntry" ADD COLUMN "latitude" DOUBLE PRECISION;
ALTER TABLE "KnowledgeEntry" ADD COLUMN "longitude" DOUBLE PRECISION;
