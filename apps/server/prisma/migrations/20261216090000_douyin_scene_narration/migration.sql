CREATE TYPE "DouyinNarrationState" AS ENUM ('QUEUED', 'RUNNING', 'READY', 'FAILED');

CREATE TABLE "DouyinNarration" (
  "id" UUID PRIMARY KEY,
  "videoId" UUID NOT NULL REFERENCES "DouyinVideo"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "key" TEXT NOT NULL,
  "text" TEXT NOT NULL,
  "modelVersion" INTEGER,
  "state" "DouyinNarrationState" NOT NULL DEFAULT 'QUEUED',
  "attemptId" UUID NOT NULL,
  "captions" JSONB,
  "error" TEXT,
  "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE UNIQUE INDEX "DouyinNarration_attemptId_key" ON "DouyinNarration"("attemptId");
CREATE UNIQUE INDEX "DouyinNarration_videoId_key_key" ON "DouyinNarration"("videoId", "key");
CREATE INDEX "DouyinNarration_state_updatedAt_idx" ON "DouyinNarration"("state", "updatedAt");

CREATE TABLE "DouyinNarrationRequest" (
  "requestKey" UUID PRIMARY KEY,
  "narrationId" UUID NOT NULL REFERENCES "DouyinNarration"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "DouyinNarrationRequest_narrationId_idx" ON "DouyinNarrationRequest"("narrationId");
