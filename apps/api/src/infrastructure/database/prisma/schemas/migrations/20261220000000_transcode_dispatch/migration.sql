CREATE TABLE "transcode_dispatches" (
  "id" SERIAL PRIMARY KEY,
  "videoId" INTEGER NOT NULL UNIQUE REFERENCES "videos"("id") ON DELETE CASCADE,
  "deliveredAt" TIMESTAMPTZ
);
