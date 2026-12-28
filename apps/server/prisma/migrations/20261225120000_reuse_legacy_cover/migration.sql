-- A paused topic can resume saving an existing image without paying for a retry.
-- Keep every attempt intact, including the failed job and its original request key.
BEGIN;
LOCK TABLE "TopicCreation", "GenerationJob" IN SHARE ROW EXCLUSIVE MODE;

WITH reusable AS (
  SELECT DISTINCT ON (t.id) t.id AS topic, j.id AS job, j."requestKey" AS request
  FROM "TopicCreation" t
  JOIN "GenerationJob" failed ON failed.id = t."coverJobId" AND failed."topicId" = t.id
  JOIN "GenerationJob" j ON j."topicId" = t.id AND j."inputHash" = failed."inputHash"
  JOIN "Asset" a ON a.id::text = j.result #>> '{asset,id}'
  WHERE t.state = 'FAILED' AND t.stage = 'COVER' AND t."articleId" IS NULL
    AND failed.kind = 'COVER' AND failed.state = 'FAILED'
    AND j.kind = 'COVER' AND j.state = 'SUCCEEDED' AND j."supersededCover"
    AND j.result->>'type' = 'image' AND a.mime LIKE 'image/%'
    AND NOT EXISTS (
      SELECT 1 FROM "GenerationJob" active
      WHERE active."topicId" = t.id AND active.kind = 'COVER' AND NOT active."supersededCover"
        AND active.state IN ('QUEUED', 'RUNNING', 'SUCCEEDED')
    )
    AND NOT EXISTS (
      SELECT 1 FROM "TopicCreation" other WHERE other."coverRequestKey" = j."requestKey" AND other.id <> t.id
    )
  ORDER BY t.id, j."createdAt" DESC, j.id DESC
), restored AS (
  UPDATE "GenerationJob" j SET "supersededCover" = FALSE
  FROM reusable r WHERE j.id = r.job
  RETURNING j."topicId", j.id, j."requestKey"
)
UPDATE "TopicCreation" t
SET "coverJobId" = r.id, "coverRequestKey" = r."requestKey", stage = 'SAVE',
    error = '已找回同一主题、相同输入的成功封面，请恢复保存，无需再次生成'
FROM restored r WHERE t.id = r."topicId";

COMMIT;
