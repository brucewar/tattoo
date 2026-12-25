BEGIN;

-- Hold the DDL lock through reconciliation and index creation. Historical jobs keep
-- their topic, request, execution, result and state, but must never be claimed again.
ALTER TABLE "GenerationJob" ADD COLUMN "supersededCover" BOOLEAN NOT NULL DEFAULT FALSE;

-- Respect the parent's selected attempt even if it failed and now needs a retry.
-- Without a matching link, prefer a completed result to another paid request.
WITH ranked AS (
  SELECT j."id",
         ROW_NUMBER() OVER (
           PARTITION BY j."topicId"
           ORDER BY (j."id" = t."coverJobId") DESC NULLS LAST,
                    (j."requestKey" = t."coverRequestKey") DESC,
                    CASE j."state" WHEN 'SUCCEEDED' THEN 1 WHEN 'RUNNING' THEN 2
                                   WHEN 'QUEUED' THEN 3 ELSE 4 END,
                    j."createdAt" DESC, j."id" DESC
         ) AS position
  FROM "GenerationJob" j
  JOIN "TopicCreation" t ON t."id" = j."topicId"
  WHERE j."kind" = 'COVER'
)
UPDATE "GenerationJob" j SET "supersededCover" = TRUE
FROM ranked
WHERE j."id" = ranked."id" AND ranked.position > 1
  AND j."state" IN ('QUEUED', 'RUNNING', 'SUCCEEDED');

-- Block duplicate active/successful covers, including NULL topicBlockIndex rows.
CREATE UNIQUE INDEX "GenerationJob_topic_cover_key" ON "GenerationJob" ("topicId")
WHERE "topicId" IS NOT NULL AND "kind" = 'COVER' AND NOT "supersededCover"
  AND "state" IN ('QUEUED', 'RUNNING', 'SUCCEEDED');

COMMIT;
