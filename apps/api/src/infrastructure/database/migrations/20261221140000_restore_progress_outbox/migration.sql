-- Keep existing undelivered progress events when upgrading.
CREATE TABLE IF NOT EXISTS "terminal_progress_outbox" (
  "id" SERIAL PRIMARY KEY,
  "videoId" INTEGER NOT NULL,
  "dispatchId" INTEGER NOT NULL,
  "revision" INTEGER NOT NULL,
  "attempt" INTEGER NOT NULL DEFAULT 0,
  "percent" INTEGER NOT NULL,
  "status" TEXT NOT NULL,
  "videoUpdatedAt" TIMESTAMPTZ NOT NULL,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deliveredAt" TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS "terminal_progress_outbox_deliveredAt_id_idx"
  ON "terminal_progress_outbox" ("deliveredAt", "id");
CREATE INDEX IF NOT EXISTS "terminal_progress_outbox_videoId_id_idx"
  ON "terminal_progress_outbox" ("videoId", "id");
