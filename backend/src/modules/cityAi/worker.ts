import { setTimeout as delay } from 'node:timers/promises';
import type { PrismaClient } from '@prisma/client';
import { logger } from '../../shared/logging/logger';
import type { SchoolForwardingTrack } from '../schoolReviews/schoolForwardingBatch.types';
import { analyzeCityAiFile } from './analyze';
import { cityAiScope, isCityAiEnabled } from './config';
import { cityAiKey, enqueueFiles } from './jobs';
import { claimJob, concurrency, deferProvider, settleJob, type Claim } from './queue';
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
      schoolReviewUnit: { isActive: true }, schoolReviewUnitId: scope.unitIds.length ? { in: scope.unitIds } : undefined,
    },
    select: { track: true, selectedApplicationIds: true }, orderBy: { submittedAt: 'desc' },
  });
  let queued = 0;
  for (const { track, selectedApplicationIds } of batches) {
    if (!Array.isArray(selectedApplicationIds)) continue;
    for (const id of new Set(selectedApplicationIds)) {
      if (signal?.aborted) return queued;
      if (typeof id !== 'string' || !id) continue;
      try {
        const dossier = await db.$transaction(tx => loadCityAiDossier(tx, track, id), snapshot);
        if (dossier && isCityAiEnabled(dossier.seasonId, dossier.unitId)) {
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
  try {
    const input = await db.$transaction(async tx => {
      const dossier = await loadCityAiDossier(tx, job.track, job.applicationId, { evidenceId: job.evidenceId });
      if (!dossier || !isCityAiEnabled(dossier.seasonId, dossier.unitId)) return null;
      const file = dossier.files.find(item => cityAiKey(dossier, item) === job.key);
      return file ? openCityAiFile(tx, dossier, file) : null;
    }, snapshot);
    if (!input) {
      await db.cityAiJob.deleteMany({ where: { key: job.key, leaseId: job.leaseId } });
      return;
    }
    const result = await analyze(input);
    await settleJob(db, job, result);
  } catch (error) {
    if (error instanceof Error && error.message === 'CITY_AI_PROVIDER_UNAVAILABLE') {
      logger.warn('City AI provider unavailable. Pausing new analyses for five minutes.');
      await deferProvider(db, job);
      return;
    }
    logger.warn('City AI file analysis failed', { track: job.track, attempt: job.attempts });
    await settleJob(db, job, null);
  }
}

async function repeat(signal: AbortSignal, task: () => Promise<number>) {
  while (!signal.aborted) {
    const wait = await task().catch(() => {
      logger.warn('City AI worker will retry after a database error');
      return 30_000;
    });
    if (wait && !signal.aborted) {
      await delay(wait, undefined, { signal }).catch(error => { if (!signal.aborted) throw error; });
    }
  }
}

export async function runCityAiWorker(db: PrismaClient, signal: AbortSignal, analyze = analyzeCityAiFile) {
  // Check recent transfers often. Reconcile all in-scope files on startup
  // and periodically to catch corrections without reloading every dossier each minute.
  let previousScan = 0;
  let lastFullScan = 0;
  const scan = () => repeat(signal, async () => {
    const started = Date.now();
    const full = started - lastFullScan >= 30 * 60_000;
    const queued = await discoverJobs(db, signal, full ? undefined : new Date(previousScan - 60_000));
    previousScan = started;
    if (full) lastFullScan = started;
    if (full || queued) logger.info('City AI discovery complete', { queued, full });
    return 60_000;
  });
  const consume = () => repeat(signal, async () => {
    const job = await claimJob(db);
    if (!job) return 10_000;
    await processJob(db, job, analyze);
    return 0;
  });
  await Promise.all([scan(), ...Array.from({ length: concurrency }, consume)]);
}
