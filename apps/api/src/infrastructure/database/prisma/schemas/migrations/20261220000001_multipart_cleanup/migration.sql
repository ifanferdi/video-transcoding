CREATE TABLE "multipart_cleanup" (
  "key" VARCHAR(500) PRIMARY KEY,
  "videoId" INTEGER,
  "uploadId" TEXT,
  "aborted" BOOLEAN NOT NULL DEFAULT FALSE,
  "expiresAt" TIMESTAMPTZ NOT NULL
);
CREATE INDEX "multipart_cleanup_expiresAt_idx" ON "multipart_cleanup"("expiresAt");
