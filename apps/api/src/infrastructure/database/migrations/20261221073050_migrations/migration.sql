/*
  Warnings:

  - You are about to drop the column `progress` on the `videos` table. All the data in the column will be lost.
  - You are about to drop the `attempt_cleanup_intents` table. If the table is not empty, all the data it contains will be lost.

*/
-- DropForeignKey
ALTER TABLE "transcode_dispatches" DROP CONSTRAINT "transcode_dispatches_videoId_fkey";

-- AlterTable
ALTER TABLE "videos" DROP COLUMN "progress";

-- DropTable
DROP TABLE "attempt_cleanup_intents";

-- AddForeignKey
ALTER TABLE "transcode_dispatches" ADD CONSTRAINT "transcode_dispatches_videoId_fkey" FOREIGN KEY ("videoId") REFERENCES "videos"("id") ON DELETE CASCADE ON UPDATE CASCADE;
