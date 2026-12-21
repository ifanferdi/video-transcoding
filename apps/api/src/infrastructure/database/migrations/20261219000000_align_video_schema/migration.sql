-- A pre-existing schema may already use integer ids (for example, db push).
-- Legacy non-numeric identifiers require an explicit data migration.
DO $$
DECLARE id_type text;
BEGIN
  SELECT data_type INTO id_type FROM information_schema.columns
  WHERE table_schema = current_schema() AND table_name = 'videos' AND column_name = 'id';
  IF id_type IN ('text', 'character varying') THEN
    IF EXISTS (SELECT 1 FROM "videos" WHERE "id" !~ '^[0-9]+$' OR length("id") > 10 OR CASE WHEN "id" ~ '^[0-9]{1,10}$' THEN "id"::numeric > 2147483647 ELSE false END) THEN
      RAISE EXCEPTION 'videos.id contains non-integer identifiers; migrate them before applying this migration';
    END IF;
    ALTER TABLE "videos" ALTER COLUMN "id" DROP DEFAULT;
    ALTER TABLE "videos" ALTER COLUMN "id" TYPE INTEGER USING "id"::integer;
  ELSIF id_type <> 'integer' THEN
    RAISE EXCEPTION 'Unexpected videos.id type: %', id_type;
  END IF;
END $$;

-- Preserve an existing serial/identity default; only create one if missing.
DO $$
BEGIN
  IF (SELECT column_default IS NULL AND is_identity = 'NO' FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = 'videos' AND column_name = 'id') THEN
    CREATE SEQUENCE IF NOT EXISTS "videos_id_seq" OWNED BY "videos"."id";
    ALTER TABLE "videos" ALTER COLUMN "id" SET DEFAULT nextval('"videos_id_seq"');
    PERFORM setval('"videos_id_seq"', COALESCE((SELECT MAX("id") FROM "videos"), 0) + 1, false);
  END IF;
END $$;
ALTER TABLE "videos"
  ADD COLUMN IF NOT EXISTS "thumbnailKey" VARCHAR(500),
  ADD COLUMN IF NOT EXISTS "duration" INTEGER,
  ADD COLUMN IF NOT EXISTS "maxQuality" VARCHAR(20),
  ADD COLUMN IF NOT EXISTS "thumbnailTimestamp" INTEGER DEFAULT 10;
