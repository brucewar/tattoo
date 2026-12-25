ALTER TABLE "TopicCreation" ADD COLUMN "illustrationPolicy" TEXT NOT NULL DEFAULT 'COVER_ONLY';
CREATE UNIQUE INDEX "GenerationJob_topicId_kind_topicBlockIndex_key" ON "GenerationJob"("topicId", "kind", "topicBlockIndex");
