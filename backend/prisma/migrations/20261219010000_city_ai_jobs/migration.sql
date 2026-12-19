-- Advisory results are isolated from official reviews and evidence records.
CREATE TABLE "CityAiJob" (
    "key" TEXT PRIMARY KEY,
    "seasonId" TEXT NOT NULL,
    "unitId" TEXT NOT NULL,
    "track" "SchoolForwardingTrack" NOT NULL,
    "applicationId" TEXT NOT NULL,
    "evidenceId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'QUEUED' CHECK ("status" IN ('QUEUED','DEFERRED','RUNNING','READY','FAILED')),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "availableAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leaseId" UUID,
    "leaseUntil" TIMESTAMPTZ(3),
    "result" JSONB,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK (("status" = 'READY') = ("result" IS NOT NULL)),
    CHECK (("status" = 'RUNNING') = ("leaseId" IS NOT NULL AND "leaseUntil" IS NOT NULL))
);
CREATE INDEX "CityAiJob_seasonId_status_availableAt_idx" ON "CityAiJob"("seasonId", "status", "availableAt");
CREATE INDEX "CityAiJob_status_leaseUntil_idx" ON "CityAiJob"("status", "leaseUntil");
