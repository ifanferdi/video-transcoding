CREATE TABLE "multipart_cleanup" (
  "key" VARCHAR(500) PRIMARY KEY,
  "videoId" INTEGER,
  "uploadId" TEXT,
  "expiresAt" TIMESTAMPTZ NOT NULL
);
CREATE INDEX "multipart_cleanup_expiresAt_idx" ON "multipart_cleanup"("expiresAt");
