BEGIN;

CREATE TYPE "SchoolCityExplanationStatus" AS ENUM ('REQUESTED', 'RESPONDED', 'RESOLVED');

CREATE TABLE "SchoolCityExplanation" (
    "id" TEXT NOT NULL,
    "track" "SchoolForwardingTrack" NOT NULL,
    "applicationId" TEXT NOT NULL,
    "seasonId" TEXT NOT NULL,
    "schoolReviewUnitId" TEXT NOT NULL,
    "forwardingBatchId" TEXT NOT NULL,
    "submittedRevision" INTEGER NOT NULL,
    "applicantLabel" TEXT,
    "criterionCode" TEXT NOT NULL,
    "requirementId" TEXT,
    "declarationId" TEXT,
    "evidenceKey" TEXT NOT NULL,
    "evidenceId" TEXT NOT NULL,
    "evidenceObjectId" TEXT,
    "fileName" TEXT NOT NULL,
    "contextLabel" TEXT,
    "question" TEXT NOT NULL,
    "status" "SchoolCityExplanationStatus" NOT NULL DEFAULT 'REQUESTED',
    "closesAt" TIMESTAMP(3) NOT NULL,
    "requestedByUserId" TEXT NOT NULL,
    "requestedByName" TEXT NOT NULL,
    "requestKey" UUID NOT NULL,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "responseText" TEXT,
    "responseKey" UUID,
    "respondedByUserId" TEXT,
    "respondedByName" TEXT,
    "respondedAt" TIMESTAMP(3),
    "resolutionNote" TEXT,
    "resolutionKey" UUID,
    "resolvedByUserId" TEXT,
    "resolvedByName" TEXT,
    "resolvedAt" TIMESTAMP(3),

    CONSTRAINT "SchoolCityExplanation_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "SchoolCityExplanation_submittedRevision_positive" CHECK ("submittedRevision" >= 1)
);

CREATE UNIQUE INDEX "SchoolCityExplanation_requestedByUserId_requestKey_key"
    ON "SchoolCityExplanation"("requestedByUserId", "requestKey");
CREATE UNIQUE INDEX "SchoolCityExplanation_active_evidence_key"
    ON "SchoolCityExplanation"("track", "applicationId", "forwardingBatchId", "submittedRevision", "evidenceKey")
    WHERE "status" IN ('REQUESTED', 'RESPONDED');
CREATE INDEX "SchoolCityExplanation_track_applicationId_status_idx"
    ON "SchoolCityExplanation"("track", "applicationId", "status");
CREATE INDEX "SchoolCityExplanation_queue_idx"
    ON "SchoolCityExplanation"("schoolReviewUnitId", "seasonId", "track", "requestedAt" DESC);

COMMIT;
