-- Existing text/image rows, credentials and historical generation records remain intact.
ALTER TYPE "AiCapability" ADD VALUE 'video';
ALTER TABLE "AiModel" ADD COLUMN "configured" BOOLEAN NOT NULL DEFAULT TRUE;
