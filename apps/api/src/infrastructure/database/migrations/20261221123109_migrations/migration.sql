-- CreateEnum
CREATE TYPE "VideoStatus" AS ENUM ('uploading', 'queued', 'processing', 'ready', 'failed');

-- CreateTable
CREATE TABLE "videos" (
    "id" SERIAL NOT NULL,
    "title" VARCHAR(255) NOT NULL,
    "status" "VideoStatus" NOT NULL DEFAULT 'uploading',
    "sourceKey" VARCHAR(500) NOT NULL,
    "hlsKey" VARCHAR(500),
    "thumbnailKey" VARCHAR(500),
    "fileSize" BIGINT,
    "duration" INTEGER,
    "maxQuality" VARCHAR(20),
    "thumbnailTimestamp" INTEGER DEFAULT 10,
    "error" TEXT,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "videos_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transcode_dispatches" (
    "id" SERIAL NOT NULL,
    "videoId" INTEGER NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "attempt" INTEGER NOT NULL DEFAULT 0,
    "completedRevision" INTEGER,
    "completedAttempt" INTEGER,
    "leaseUntil" TIMESTAMPTZ,
    "deliveredAt" TIMESTAMPTZ,

    CONSTRAINT "transcode_dispatches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "multipart_cleanup" (
    "key" VARCHAR(500) NOT NULL,
    "videoId" INTEGER,
    "uploadId" TEXT,
    "aborted" BOOLEAN NOT NULL DEFAULT false,
    "expiresAt" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "multipart_cleanup_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "pending_video_cleanup" (
    "sourceKey" VARCHAR(500) NOT NULL,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "nextCheckAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "checks" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "pending_video_cleanup_pkey" PRIMARY KEY ("sourceKey")
);

-- CreateIndex
CREATE INDEX "videos_status_index" ON "videos"("status");

-- CreateIndex
CREATE INDEX "videos_created_at_index" ON "videos"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "transcode_dispatches_videoId_key" ON "transcode_dispatches"("videoId");

-- CreateIndex
CREATE INDEX "multipart_cleanup_expiresAt_idx" ON "multipart_cleanup"("expiresAt");

-- CreateIndex
CREATE INDEX "multipart_cleanup_videoId_uploadId_idx" ON "multipart_cleanup"("videoId", "uploadId");

-- CreateIndex
CREATE INDEX "pending_video_cleanup_nextCheckAt_idx" ON "pending_video_cleanup"("nextCheckAt");

-- AddForeignKey
ALTER TABLE "transcode_dispatches" ADD CONSTRAINT "transcode_dispatches_videoId_fkey" FOREIGN KEY ("videoId") REFERENCES "videos"("id") ON DELETE CASCADE ON UPDATE CASCADE;
