ALTER TYPE "GenerationKind" ADD VALUE 'DOUYIN_SCRIPT';

CREATE TYPE "DouyinVideoState" AS ENUM ('SCRIPT_PENDING', 'SCRIPT_FAILED', 'DRAFT', 'RENDER_PENDING', 'RENDERING', 'RENDER_FAILED', 'READY');

CREATE TABLE "DouyinVideo" (
  "id" UUID NOT NULL,
  "revisionId" UUID NOT NULL,
  "scriptJobId" UUID NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "state" "DouyinVideoState" NOT NULL DEFAULT 'SCRIPT_PENDING',
  "title" TEXT NOT NULL DEFAULT '',
  "scenes" JSONB NOT NULL DEFAULT '[]',
  "renderId" UUID,
  "artifactId" UUID,
  "error" TEXT,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "DouyinVideo_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "DouyinVideo_revisionId_fkey" FOREIGN KEY ("revisionId") REFERENCES "Revision"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "DouyinVideo_scriptJobId_fkey" FOREIGN KEY ("scriptJobId") REFERENCES "GenerationJob"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "DouyinVideo_revisionId_key" ON "DouyinVideo"("revisionId");
CREATE UNIQUE INDEX "DouyinVideo_scriptJobId_key" ON "DouyinVideo"("scriptJobId");
CREATE INDEX "DouyinVideo_state_updatedAt_idx" ON "DouyinVideo"("state", "updatedAt");
