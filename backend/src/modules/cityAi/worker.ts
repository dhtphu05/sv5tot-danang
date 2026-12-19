import { setTimeout as delay } from 'node:timers/promises';
import type { PrismaClient } from '@prisma/client';
import { logger } from '../../shared/logging/logger';
import type { SchoolForwardingTrack } from '../schoolReviews/schoolForwardingBatch.types';
import { analyzeCityAiFile } from './analyze';
import { cityAiScope, isCityAiEnabled } from './config';
import { cityAiKey, enqueueFiles } from './jobs';
import { claimJob, concurrency, settleJob, type Claim, type Usage } from './queue';
import { expireResults, heartbeat, idleDelay } from './monitor';
import { loadCityAiDossier, openCityAiFile } from './sources';

type Batch = { track: SchoolForwardingTrack; selectedApplicationIds: unknown };
const snapshot = { isolationLevel: 'RepeatableRead' };

export async function discoverJobs(db: PrismaClient, signal?: AbortSignal, since?: Date) {
  const scope = cityAiScope();
  if (!scope) return 0;
  const batches: Batch[] = await db.schoolForwardingBatch.findMany({
    where: {
      updatedAt: since ? { gte: since } : undefined,
      seasonId: scope.seasonId, season: { isActive: true }, status: 'FORWARDED', submittedAt: { not: null },
      schoolReviewUnit: { isActive: true }, schoolReviewUnitId: { in: scope.unitIds },
    },
    select: { track: true, selectedApplicationIds: true }, orderBy: { submittedAt: 'desc' },
  });
  let queued = 0;
  for (const { track, selectedApplicationIds } of batches) {
    if (!Array.isArray(selectedApplicationIds)) continue;
    for (const id of new Set(selectedApplicationIds)) {
      if (signal?.aborted) return queued;
      if (typeof id !== 'string' || !id || (scope.applicationIds.length && !scope.applicationIds.includes(id))) continue;
      try {
        const dossier = await db.$transaction(tx => loadCityAiDossier(tx, track, id), snapshot);
        if (dossier && isCityAiEnabled(dossier.seasonId, dossier.unitId, dossier.applicationId)) {
          // An existing job may finish during discovery. Insert missing keys outside
          // the snapshot and verify membership again before opening a file.
          queued += await enqueueFiles(db, dossier);
        }
      } catch {
        logger.warn('City AI discovery skipped a dossier until next scan', { track });
      }
      if (signal) await delay(100);
    }
  }
  return queued;
}

export async function processJob(db: PrismaClient, job: Claim, analyze = analyzeCityAiFile) {
  let usage: Usage | undefined;
  let sourceOpened = false;
  try {
    const input = await db.$transaction(async tx => {
      const dossier = await loadCityAiDossier(tx, job.track, job.applicationId, { evidenceId: job.evidenceId });
      if (!dossier || !isCityAiEnabled(dossier.seasonId, dossier.unitId, dossier.applicationId)) return null;
      const file = dossier.files.find(item => cityAiKey(dossier, item) === job.key);
      return file ? openCityAiFile(tx, dossier, file) : null;
    }, snapshot);
    if (!input) {
      await settleJob(db, job, null, undefined, 'stale');
      return;
    }
    sourceOpened = true;
    const result = await analyze(input, { onUsage: (input, output) => { usage = { input, output }; } });
    await settleJob(db, job, result, usage);
  } catch (error) {
    const code = error instanceof Error ? error.message : '';
    const failure = code === 'CITY_AI_PROVIDER_UNAVAILABLE' ? 'provider' :
      code === 'CITY_AI_INVALID_PDF' ? 'invalid' :
      !sourceOpened || code === 'CITY_AI_FILE_UNAVAILABLE' ? 'unavailable' : undefined;
    logger.warn('City AI file analysis failed', { track: job.track, attempt: job.attempts, failure });
    await settleJob(db, job, null, usage, failure);
  }
}

export async function runCityAiWorker(db: PrismaClient, signal: AbortSignal, analyze = analyzeCityAiFile) {
  let previousScan = 0;
  let lastFullScan = 0;
  let idleRounds = 0;
  while (!signal.aborted) {
    const scope = cityAiScope();
    if (!scope) return;
    try {
      const now = Date.now();
      if (now - previousScan >= 60_000) {
        const full = now - lastFullScan >= 6 * 3_600_000;
        await heartbeat(db, scope);
        const expired = full ? await expireResults(db) : 0;
        const queued = await discoverJobs(db, signal, full ? undefined : new Date(previousScan - 60_000));
        previousScan = now;
        if (full) lastFullScan = now;
        if (full || queued) logger.info('City AI discovery complete', { queued, full, expired });
      }
      // Reserve each slot separately. A quiet worker sleeps instead of keeping
      // multiple database pollers alive. The API never starts this process.
      const jobs: Claim[] = [];
      for (let i = 0; i < concurrency && !signal.aborted; i++) {
        const job = await claimJob(db);
        if (!job) break;
        jobs.push(job);
      }
      if (jobs.length) {
        idleRounds = 0;
        const finished = await Promise.allSettled(jobs.map(job => processJob(db, job, analyze)));
        if (finished.some(item => item.status === 'rejected')) throw new Error('CITY_AI_SETTLE_FAILED');
        continue;
      }
    } catch {
      logger.warn('City AI worker will retry after a database error');
    }
    if (!signal.aborted) {
      await delay(idleDelay(idleRounds++), undefined, { signal }).catch(error => {
        if (!signal.aborted) throw error;
      });
    }
  }
}
