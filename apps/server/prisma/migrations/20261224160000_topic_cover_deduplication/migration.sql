-- Covers have no block index. Keep failed and uncertain attempts for explicit retries.
CREATE UNIQUE INDEX "GenerationJob_topic_cover_key" ON "GenerationJob" ("topicId")
WHERE "topicId" IS NOT NULL AND "kind" = 'COVER' AND "state" IN ('QUEUED', 'RUNNING', 'SUCCEEDED');
