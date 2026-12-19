-- Legacy migration used text IDs. Refuse conversion rather than destroying or
-- silently remapping existing UUIDs; migrate those records separately first.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "videos" WHERE "id" !~ '^[0-9]+$' OR length("id") > 10 OR CASE WHEN "id" ~ '^[0-9]{1,10}$' THEN "id"::numeric > 2147483647 ELSE false END) THEN
    RAISE EXCEPTION 'videos.id contains non-integer identifiers; migrate them before applying this migration';
  END IF;
END $$;
ALTER TABLE "videos" ALTER COLUMN "id" TYPE INTEGER USING "id"::integer;
CREATE SEQUENCE "videos_id_seq" OWNED BY "videos"."id";
ALTER TABLE "videos" ALTER COLUMN "id" SET DEFAULT nextval('"videos_id_seq"');
SELECT setval('"videos_id_seq"', COALESCE((SELECT MAX("id") FROM "videos"), 0) + 1, false);
ALTER TABLE "videos"
  ADD COLUMN "thumbnailKey" VARCHAR(500),
  ADD COLUMN "duration" INTEGER,
  ADD COLUMN "maxQuality" VARCHAR(20),
  ADD COLUMN "thumbnailTimestamp" INTEGER DEFAULT 10;
