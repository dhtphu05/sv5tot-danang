import { randomUUID } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import type { SchoolForwardingTrack } from '../schoolReviews/schoolForwardingBatch.types';
import { cityAiScope, maxInputTokens, maxOutputTokens, priceMicros, reservationMicros } from './config';
import type { AiResult } from './types';

export type Claim = {
  key: string;
  track: SchoolForwardingTrack;
  applicationId: string;
  evidenceId: string;
  leaseId: string;
  attempts: number;
  day: string;
};

const maxAttempts = 3;
export const lastManualAttempt = maxAttempts + 1;
export const concurrency = 2;
export type Usage = { input: number; output: number };

export async function claimJob(db: PrismaClient): Promise<Claim | null> {
  const scope = cityAiScope();
  if (!scope) return null;
  const filter = Prisma.sql`"seasonId" = ${scope.seasonId} AND "unitId" IN (${Prisma.join(scope.unitIds)})
    ${scope.applicationIds.length ? Prisma.sql`AND "applicationId" IN (${Prisma.join(scope.applicationIds)})` : Prisma.empty}`;
  return db.$transaction(async tx => {
    // Serialize only slot assignment across processes. Never hold a DB lock during OCR.
    const [lock] = await tx.$queryRaw<Array<{ acquired: boolean }>>`
      SELECT pg_try_advisory_xact_lock(82019, 91) AS acquired`;
    if (!lock.acquired) return null;
    await tx.$executeRaw`UPDATE "CityAiJob" SET "leaseId" = NULL, "leaseUntil" = NULL, "updatedAt" = NOW(),
        "status" = CASE WHEN attempts >= ${maxAttempts} THEN 'FAILED' ELSE 'QUEUED' END
      WHERE ${filter} AND status = 'RUNNING' AND "leaseUntil" <= NOW()`;
    // One ledger across tracks, scopes and restarts. A crash or unknown provider
    // usage keeps the full reservation. No candidate means no budget writes.
    const [job] = await tx.$queryRaw<Claim[]>`
      WITH candidate AS (
        SELECT key FROM "CityAiJob"
        WHERE ${filter} AND status IN ('QUEUED','DEFERRED') AND "availableAt" <= NOW()
          AND NOT EXISTS (SELECT 1 FROM "CityAiJob" WHERE "seasonId" = ${scope.seasonId}
            AND status IN ('DEFERRED','FAILED') AND "availableAt" > NOW())
          AND (SELECT COUNT(*) FROM "CityAiJob" WHERE status = 'RUNNING' AND "leaseUntil" > NOW()) < ${concurrency}
        ORDER BY "availableAt", key LIMIT 1 FOR UPDATE SKIP LOCKED
      ), reserved AS (
        INSERT INTO "CityAiDailyUsage" ("day", reservations, "costMicros")
        SELECT (NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date, 1, ${reservationMicros} FROM candidate
        ON CONFLICT ("day") DO UPDATE SET
          reservations = "CityAiDailyUsage".reservations + 1,
          "costMicros" = "CityAiDailyUsage"."costMicros" + EXCLUDED."costMicros"
        WHERE "CityAiDailyUsage".reservations < ${scope.maxCalls}
          AND "CityAiDailyUsage"."costMicros" + EXCLUDED."costMicros" <= ${scope.budgetMicros}
        RETURNING "day"::text
      )
      UPDATE "CityAiJob" j SET status = 'RUNNING', attempts = attempts + 1, "updatedAt" = NOW(),
        "leaseUntil" = NOW() + INTERVAL '3 minutes', "leaseId" = ${randomUUID()}::uuid
      FROM candidate c, reserved r WHERE j.key = c.key
      RETURNING j.key, j.track, j."applicationId", j."evidenceId", j."leaseId", j.attempts, r.day`;
    return job ?? null;
  });
}

export async function settleJob(db: PrismaClient, job: Claim, result: AiResult | null,
  usage?: Usage, failure?: 'provider' | 'invalid' | 'unavailable' | 'stale') {
  const retry = !result && job.attempts < maxAttempts && failure !== 'invalid';
  // Even an exhausted file must pause other jobs when the provider goes down.
  const outage = failure === 'provider';
  const wait = outage ? 300_000 : job.attempts === 1 ? 30_000 : 120_000;
  return db.$transaction(async tx => {
    const where = { key: job.key, leaseId: job.leaseId, status: 'RUNNING' };
    const { count } = failure === 'stale' ? await tx.cityAiJob.deleteMany({ where }) : await tx.cityAiJob.updateMany({
      where,
      data: {
        status: result ? 'READY' : !retry ? 'FAILED' : outage ? 'DEFERRED' : 'QUEUED',
        result: result ?? undefined, leaseId: null, leaseUntil: null,
        attempts: failure === 'invalid' ? lastManualAttempt : undefined,
        availableAt: retry || outage ? new Date(Date.now() + wait) : undefined,
      },
    });
    if (count !== 1) return false;
    // Release both limits only if we know no request left the worker. The lease
    // check above prevents a late completion from refunding the next holder.
    if (failure === 'invalid' || failure === 'unavailable' || failure === 'stale') {
      await tx.$executeRaw`UPDATE "CityAiDailyUsage"
        SET reservations = reservations - 1, "costMicros" = "costMicros" - ${reservationMicros}
        WHERE "day" = ${job.day}::date`;
    } else if (usage && Number.isInteger(usage.input) && Number.isInteger(usage.output) &&
        usage.input > 0 && usage.input <= maxInputTokens && usage.output > 0 && usage.output <= maxOutputTokens) {
      await tx.$executeRaw`UPDATE "CityAiDailyUsage"
        SET measured = measured + 1, "inputTokens" = "inputTokens" + ${usage.input},
            "outputTokens" = "outputTokens" + ${usage.output},
            "costMicros" = "costMicros" - ${reservationMicros - priceMicros(usage.input, usage.output)}
        WHERE "day" = ${job.day}::date`;
    }
    return true;
  });
}
