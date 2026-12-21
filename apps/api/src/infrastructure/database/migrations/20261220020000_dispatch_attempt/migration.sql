ALTER TABLE "transcode_dispatches" ADD COLUMN "attempt" INTEGER NOT NULL DEFAULT 0, ADD COLUMN "leaseUntil" TIMESTAMPTZ;
ALTER TABLE "terminal_progress_outbox" ADD COLUMN "attempt" INTEGER NOT NULL DEFAULT 0;
