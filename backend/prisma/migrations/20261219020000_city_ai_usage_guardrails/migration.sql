-- Worker-only data. No edits to dossiers, judgments, evidence or existing jobs.
-- Rollback: stop the worker and disable CITY_AI_ENABLED. Retain the usage ledger
-- so a restart cannot silently reset the current day's budget.
CREATE TABLE "CityAiDailyUsage" (
    "day" DATE PRIMARY KEY,
    "reservations" INTEGER NOT NULL DEFAULT 0,
    "measured" INTEGER NOT NULL DEFAULT 0,
    "inputTokens" BIGINT NOT NULL DEFAULT 0,
    "outputTokens" BIGINT NOT NULL DEFAULT 0,
    "costMicros" BIGINT NOT NULL DEFAULT 0 CHECK ("costMicros" >= 0)
);

CREATE TABLE "CityAiWorkerState" (
    "scopeId" TEXT PRIMARY KEY,
    "lastSeenAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
