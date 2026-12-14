ALTER TYPE "AiCapability" ADD VALUE 'speech';
ALTER TABLE "AiModel" ADD COLUMN "voice" TEXT NOT NULL DEFAULT '';
ALTER TABLE "DouyinVideo" ADD COLUMN "speechModelVersion" INTEGER;
