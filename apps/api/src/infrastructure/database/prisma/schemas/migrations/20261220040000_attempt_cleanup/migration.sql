CREATE TABLE "attempt_cleanup_intents" (
  "prefix" VARCHAR(500) PRIMARY KEY,
  "videoId" INTEGER NOT NULL,
  "dispatchId" INTEGER NOT NULL,
  "revision" INTEGER NOT NULL,
  "attempt" INTEGER NOT NULL,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
