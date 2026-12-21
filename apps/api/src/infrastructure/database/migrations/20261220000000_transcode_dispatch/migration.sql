CREATE TABLE "transcode_dispatches" (
  "id" SERIAL PRIMARY KEY,
  "videoId" INTEGER NOT NULL UNIQUE REFERENCES "videos"("id") ON DELETE CASCADE,
  "revision" INTEGER NOT NULL DEFAULT 1,
  "deliveredAt" TIMESTAMPTZ
);
