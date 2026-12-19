import { Prisma, type PrismaClient } from '@prisma/client';
import type { RevisionTx } from '../applicationRevisions/revisionTypes';
import { cityAiScope, reservationMicros, type CityAiScope } from './config';
import { lastManualAttempt } from './queue';

export const retentionMs = 30 * 86_400_000;
export const maxIdleMs = 10 * 60_000;

export function idleDelay(idleRounds: number) {
  return Math.min(30_000 * 2 ** Math.min(idleRounds, 5), maxIdleMs);
}

export async function heartbeat(db: PrismaClient, scope: CityAiScope) {
  await db.$executeRaw`INSERT INTO "CityAiWorkerState" ("scopeId") VALUES (${scope.scopeId})
    ON CONFLICT ("scopeId") DO UPDATE SET "lastSeenAt" = NOW()`;
}

// Retain a key without content so a full scan cannot silently send an expired file again.
export async function expireResults(db: PrismaClient) {
  const { count } = await db.cityAiJob.updateMany({
    where: { status: 'READY', updatedAt: { lt: new Date(Date.now() - retentionMs) } },
    data: { status: 'FAILED', result: Prisma.DbNull, attempts: lastManualAttempt },
  });
  return count;
}

export async function pauseReason(tx: RevisionTx) {
  const scope = cityAiScope();
  if (!scope) return 'WORKER';
  const [state] = await tx.$queryRaw`SELECT CASE
    WHEN EXISTS (SELECT 1 FROM "CityAiDailyUsage"
      WHERE day = (NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AND
      (reservations >= ${scope.maxCalls} OR "costMicros" + ${reservationMicros} > ${scope.budgetMicros})) THEN 'BUDGET'
    WHEN EXISTS (SELECT 1 FROM "CityAiJob"
      WHERE "seasonId" = ${scope.seasonId} AND status IN ('DEFERRED','FAILED') AND "availableAt" > NOW()) THEN 'PROVIDER'
    WHEN NOT EXISTS (SELECT 1 FROM "CityAiWorkerState" WHERE "scopeId" = ${scope.scopeId}
      AND "lastSeenAt" > NOW() - INTERVAL '15 minutes') THEN 'WORKER'
    END AS reason`;
  return state.reason ?? undefined;
}
