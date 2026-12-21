-- This table is managed by raw SQL and is not represented in the Prisma schema.
CREATE TABLE IF NOT EXISTS "attempt_cleanup_intents" (
  "prefix" VARCHAR(500) PRIMARY KEY,
  "videoId" INTEGER NOT NULL,
  "dispatchId" INTEGER NOT NULL,
  "revision" INTEGER NOT NULL,
  "attempt" INTEGER NOT NULL,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "nextCheckAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "checks" INTEGER NOT NULL DEFAULT 0
);

-- Existing terminal and queued dispatches must not remain in the expired lane.
UPDATE "transcode_dispatches" d
SET "leaseUntil" = NULL,
    "deliveredAt" = CASE WHEN v.status IN ('ready', 'failed') THEN COALESCE(d."deliveredAt", CURRENT_TIMESTAMP) ELSE d."deliveredAt" END
FROM "videos" v
WHERE v.id = d."videoId" AND v.status IN ('ready', 'failed', 'queued');

CREATE INDEX IF NOT EXISTS "transcode_dispatches_pending_id_idx"
  ON "transcode_dispatches" (id) WHERE "deliveredAt" IS NULL;
CREATE INDEX IF NOT EXISTS "transcode_dispatches_leaseUntil_id_idx"
  ON "transcode_dispatches" ("leaseUntil", id) WHERE "leaseUntil" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "videos_queued_id_idx"
  ON "videos" (id) WHERE status = 'queued';

-- Progress is now published directly to Redis on a best-effort basis.
DROP TABLE IF EXISTS "terminal_progress_outbox";
