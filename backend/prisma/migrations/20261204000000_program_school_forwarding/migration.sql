BEGIN;

ALTER TYPE "CollectiveWorkflowStatus" ADD VALUE 'SCHOOL_REVIEW';

CREATE TYPE "SchoolForwardingTrack" AS ENUM ('INDIVIDUAL', 'COLLECTIVE', 'WHITE_BIRD');

ALTER TABLE "SchoolForwardingBatch"
    ADD COLUMN "track" "SchoolForwardingTrack" NOT NULL DEFAULT 'INDIVIDUAL';

CREATE UNIQUE INDEX "SchoolForwardingBatch_schoolReviewUnitId_seasonId_track_key"
    ON "SchoolForwardingBatch"("schoolReviewUnitId", "seasonId", "track");

DROP INDEX "SchoolForwardingBatch_schoolReviewUnitId_seasonId_key";

ALTER TABLE "AwardSeason"
    ADD COLUMN "schoolReviewStartAt" TIMESTAMP(3),
    ADD COLUMN "schoolReviewEndAt" TIMESTAMP(3);

-- The initial SQL migration used the original season names. Keep those values
-- and populate the current scheduling columns only on databases that still use them.
DO $$
BEGIN
    IF EXISTS (
        SELECT FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = 'AwardSeason' AND column_name = 'title'
    ) THEN
        ALTER TABLE "AwardSeason"
            ADD COLUMN IF NOT EXISTS "name" TEXT,
            ADD COLUMN IF NOT EXISTS "individualSubmissionStart" TIMESTAMP(3),
            ADD COLUMN IF NOT EXISTS "individualSubmissionEnd" TIMESTAMP(3),
            ADD COLUMN IF NOT EXISTS "schoolForwardingDeadline" TIMESTAMP(3),
            ADD COLUMN IF NOT EXISTS "collectiveSubmissionStart" TIMESTAMP(3),
            ADD COLUMN IF NOT EXISTS "collectiveSubmissionEnd" TIMESTAMP(3);

        UPDATE "AwardSeason" SET
            "name" = COALESCE("name", "title"),
            "individualSubmissionStart" = COALESCE("individualSubmissionStart", "startDate"),
            "individualSubmissionEnd" = COALESCE("individualSubmissionEnd", "schoolSubmissionDeadline"),
            "schoolForwardingDeadline" = COALESCE("schoolForwardingDeadline", "schoolReviewDeadline"),
            "collectiveSubmissionStart" = COALESCE("collectiveSubmissionStart", "startDate"),
            "collectiveSubmissionEnd" = COALESCE("collectiveSubmissionEnd", "schoolSubmissionDeadline");

        ALTER TABLE "AwardSeason"
            ALTER COLUMN "name" SET NOT NULL,
            ALTER COLUMN "individualSubmissionStart" SET NOT NULL,
            ALTER COLUMN "individualSubmissionEnd" SET NOT NULL,
            ALTER COLUMN "schoolForwardingDeadline" SET NOT NULL,
            ALTER COLUMN "collectiveSubmissionStart" SET NOT NULL,
            ALTER COLUMN "collectiveSubmissionEnd" SET NOT NULL,
            ALTER COLUMN "academicYear" DROP NOT NULL,
            ALTER COLUMN "title" DROP NOT NULL,
            ALTER COLUMN "startDate" DROP NOT NULL,
            ALTER COLUMN "endDate" DROP NOT NULL,
            ALTER COLUMN "schoolSubmissionDeadline" DROP NOT NULL,
            ALTER COLUMN "schoolReviewDeadline" DROP NOT NULL,
            ALTER COLUMN "cityReviewDeadline" DROP NOT NULL;
    END IF;
END $$;

ALTER TABLE "CollectiveApplication"
    ADD COLUMN "schoolReview" JSONB,
    ADD COLUMN "forwardingBatchId" TEXT,
    ADD CONSTRAINT "CollectiveApplication_forwardingBatchId_fkey"
        FOREIGN KEY ("forwardingBatchId") REFERENCES "SchoolForwardingBatch"("id")
        ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "CollectiveApplication_forwardingBatchId_idx"
    ON "CollectiveApplication"("forwardingBatchId");

CREATE TABLE "SchoolForwardingBatchDecisionFile" (
    "batchId" TEXT PRIMARY KEY,
    "content" BYTEA NOT NULL,
    CONSTRAINT "SchoolForwardingBatchDecisionFile_batchId_fkey"
        FOREIGN KEY ("batchId") REFERENCES "SchoolForwardingBatch"("id")
        ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE IF NOT EXISTS "portal_persistent_records" (
    "collection" TEXT NOT NULL,
    "record_key" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY ("collection", "record_key")
);

COMMIT;
