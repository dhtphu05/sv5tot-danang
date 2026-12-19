import { randomUUID } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import type { SchoolForwardingTrack } from '../schoolReviews/schoolForwardingBatch.types';
import { cityAiScope } from './config';
import type { AiResult } from './types';

export type Claim = {
  key: string;
  track: SchoolForwardingTrack;
  applicationId: string;
  evidenceId: string;
  leaseId: string;
  attempts: number;
};

const maxAttempts = 3;
export const concurrency = 2;

export async function claimJob(db: PrismaClient): Promise<Claim | null> {
  const scope = cityAiScope();
  if (!scope) return null;
  const units = scope.unitIds.length ? Prisma.sql`AND "unitId" IN (${Prisma.join(scope.unitIds)})` : Prisma.empty;
  return db.$transaction(async tx => {
    // Serialize only slot assignment across processes. Never hold a DB lock during OCR.
    const [lock] = await tx.$queryRaw<Array<{ acquired: boolean }>>`
      SELECT pg_try_advisory_xact_lock(82019, 91) AS acquired`;
    if (!lock.acquired) return null;
    await tx.$executeRaw`UPDATE "CityAiJob" SET "leaseId" = NULL, "leaseUntil" = NULL, "updatedAt" = NOW(),
        "status" = CASE WHEN attempts >= ${maxAttempts} THEN 'FAILED' ELSE 'QUEUED' END
      WHERE "seasonId" = ${scope.seasonId} ${units} AND status = 'RUNNING' AND "leaseUntil" <= NOW()`;
    const [job] = await tx.$queryRaw<Claim[]>`
      WITH candidate AS (
        SELECT key FROM "CityAiJob"
        WHERE "seasonId" = ${scope.seasonId} ${units} AND status IN ('QUEUED','DEFERRED') AND "availableAt" <= NOW()
          AND NOT EXISTS (SELECT 1 FROM "CityAiJob" WHERE "seasonId" = ${scope.seasonId}
            AND status = 'DEFERRED' AND "availableAt" > NOW())
          AND (SELECT COUNT(*) FROM "CityAiJob" WHERE status = 'RUNNING' AND "leaseUntil" > NOW()) < ${concurrency}
        ORDER BY "availableAt", key LIMIT 1 FOR UPDATE SKIP LOCKED
      )
      UPDATE "CityAiJob" j SET status = 'RUNNING', attempts = attempts + 1, "updatedAt" = NOW(),
        "leaseUntil" = NOW() + INTERVAL '3 minutes', "leaseId" = ${randomUUID()}::uuid
      FROM candidate c WHERE j.key = c.key
      RETURNING j.key, j.track, j."applicationId", j."evidenceId", j."leaseId", j.attempts`;
    return job ?? null;
  });
}

export async function settleJob(db: PrismaClient, job: Claim, result: AiResult | null) {
  const retry = !result && job.attempts < maxAttempts;
  const { count } = await db.cityAiJob.updateMany({
    where: { key: job.key, leaseId: job.leaseId, status: 'RUNNING' },
    data: {
      status: result ? 'READY' : retry ? 'QUEUED' : 'FAILED',
      result: result ?? undefined, leaseId: null, leaseUntil: null,
      availableAt: retry ? new Date(Date.now() + (job.attempts === 1 ? 30_000 : 120_000)) : undefined,
    },
  });
  return count === 1;
}

// A provider outage concerns the whole queue. Persist the pause across processes
// and restarts without counting it as a failed analysis of this file.
export async function deferProvider(db: PrismaClient, job: Claim) {
  await db.cityAiJob.updateMany({
    where: { key: job.key, leaseId: job.leaseId, status: 'RUNNING' },
    data: {
      status: 'DEFERRED', attempts: { decrement: 1 }, leaseId: null, leaseUntil: null,
      availableAt: new Date(Date.now() + 5 * 60_000),
    },
  });
}
