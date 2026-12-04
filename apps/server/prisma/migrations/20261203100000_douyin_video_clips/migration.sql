ALTER TABLE "DouyinVideo"
  ADD COLUMN "mode" TEXT NOT NULL DEFAULT 'local',
  ADD COLUMN "videoModelVersion" INTEGER,
  ADD COLUMN "renderCheckAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
CREATE TYPE "DouyinClipState" AS ENUM ('QUEUED','SUBMITTING','POLLING','DOWNLOADING','READY','FAILED','UNCERTAIN');
CREATE TABLE "DouyinClip" (
  "id" UUID PRIMARY KEY,
  "videoId" UUID NOT NULL REFERENCES "DouyinVideo"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "key" TEXT NOT NULL,
  "prompt" TEXT NOT NULL,
  "model" TEXT NOT NULL,
  "modelVersion" INTEGER NOT NULL,
  "state" "DouyinClipState" NOT NULL DEFAULT 'QUEUED',
  "taskId" TEXT,
  "attemptId" UUID NOT NULL,
  "attemptStartedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "error" TEXT,
  "retryCount" INTEGER NOT NULL DEFAULT 0,
  "nextPollAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE UNIQUE INDEX "DouyinClip_videoId_key_key" ON "DouyinClip"("videoId", "key");
CREATE UNIQUE INDEX "DouyinClip_attemptId_key" ON "DouyinClip"("attemptId");
CREATE INDEX "DouyinClip_state_nextPollAt_idx" ON "DouyinClip"("state","nextPollAt");
CREATE TABLE "DouyinClipRequest" (
  "requestKey" UUID PRIMARY KEY,
  "clipId" UUID NOT NULL REFERENCES "DouyinClip"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "DouyinClipRequest_clipId_idx" ON "DouyinClipRequest"("clipId");
