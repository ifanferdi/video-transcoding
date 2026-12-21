ALTER TABLE "transcode_dispatches" ADD COLUMN "completedRevision" INTEGER, ADD COLUMN "completedAttempt" INTEGER;
UPDATE "transcode_dispatches" d SET "completedRevision" = d.revision, "completedAttempt" = d.attempt
FROM videos v WHERE v.id = d."videoId" AND v.status = 'ready' AND EXISTS (
  SELECT 1 FROM terminal_progress_outbox o WHERE o."videoId" = v.id AND o."dispatchId" = d.id
    AND o.revision = d.revision AND o.attempt = d.attempt AND o.status = 'ready'
    AND o."videoUpdatedAt" = v."updatedAt"
);
