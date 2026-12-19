CREATE TABLE "terminal_progress_outbox" (
  "id" SERIAL PRIMARY KEY,
  "videoId" INTEGER NOT NULL,
  "dispatchId" INTEGER NOT NULL,
  "revision" INTEGER NOT NULL,
  "percent" INTEGER NOT NULL,
  "status" TEXT NOT NULL,
  "videoUpdatedAt" TIMESTAMPTZ NOT NULL,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "deliveredAt" TIMESTAMPTZ
);
CREATE INDEX "terminal_progress_outbox_deliveredAt_id_idx" ON "terminal_progress_outbox" ("deliveredAt", "id");
