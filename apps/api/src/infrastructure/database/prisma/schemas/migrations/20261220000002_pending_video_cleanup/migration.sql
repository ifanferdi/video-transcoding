CREATE TABLE "pending_video_cleanup" (
  "sourceKey" VARCHAR(500) PRIMARY KEY,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "nextCheckAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "checks" INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX "pending_video_cleanup_nextCheckAt_idx" ON "pending_video_cleanup"("nextCheckAt");
