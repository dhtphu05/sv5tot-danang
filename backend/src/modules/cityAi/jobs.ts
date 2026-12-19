import { createHash } from 'node:crypto';
import type { RevisionTx } from '../applicationRevisions/revisionTypes';
import { lastManualAttempt } from './queue';
import { pauseReason, retentionMs } from './monitor';
import type { AiDossier, AiFile, AiResult } from './types';

type JobResult = { key: string; status: string; result: AiResult | null; attempts?: number; updatedAt?: Date };

// Version the analysis contract, not the dossier. An unrelated edit must not
// trigger another paid OCR call for an unchanged file and its declaration.
export function cityAiKey(dossier: AiDossier, file: AiFile) {
  return createHash('sha256').update(JSON.stringify([
    'city-ai-v2', dossier.seasonId, dossier.unitId, dossier.track, dossier.applicationId,
    file.criterionCode, file.requirementId, file.declarationId, file.evidenceId, file.fingerprint,
  ])).digest('hex');
}

export async function enqueueFiles(tx: RevisionTx, dossier: AiDossier): Promise<number> {
  if (!dossier.files.length) return 0;
  const { seasonId, unitId, track, applicationId } = dossier;
  const { count } = await tx.cityAiJob.createMany({
    data: dossier.files.map(file => ({ seasonId, unitId, track, applicationId, evidenceId: file.evidenceId, key: cityAiKey(dossier, file) })),
    skipDuplicates: true,
  });
  return count;
}

export function presentResults(dossier: AiDossier, rows: JobResult[]) {
  const byKey = new Map(rows.map(row => [row.key, row]));
  const expiresBefore = Date.now() - retentionMs;
  let retryable = 0;
  const items = dossier.files.map(file => {
    const { criterionCode, evidenceId, fileName, requirementId, declarationId } = file;
    const row = byKey.get(cityAiKey(dossier, file));
    const expired = row?.status === 'READY' && row.updatedAt && row.updatedAt.getTime() < expiresBefore;
    const status = expired || row?.status === 'FAILED' ? 'FAILED' :
      row?.status === 'READY' && row.result ? 'READY' : 'PENDING';
    if (row?.status === 'FAILED' && (row.attempts ?? 0) < lastManualAttempt) retryable++;
    return { criterionCode, evidenceId, fileName, requirementId, declarationId, status,
      result: status === 'READY' ? row?.result : undefined };
  });
  const ready = items.filter(item => item.status === 'READY').length;
  const failed = items.filter(item => item.status === 'FAILED').length;
  return {
    enabled: true, track: dossier.track, applicationId: dossier.applicationId, submittedRevision: dossier.submittedRevision,
    total: items.length, ready, failed, retryable, pending: items.length - ready - failed, items,
  };
}

export async function readJobs(tx: RevisionTx, dossier: AiDossier, retry: boolean) {
  const key = { in: dossier.files.map(file => cityAiKey(dossier, file)) };
  if (retry && key.in.length) {
    // Keep any provider cooldown in effect across all workers, even on manual retry.
    const failed = { key, status: 'FAILED', attempts: { lt: lastManualAttempt } };
    await tx.cityAiJob.updateMany({
      where: { ...failed, availableAt: { gt: new Date() } },
      data: { status: 'DEFERRED', attempts: lastManualAttempt - 1 },
    });
    await tx.cityAiJob.updateMany({
      where: failed, data: { status: 'QUEUED', attempts: lastManualAttempt - 1 },
    });
  }
  const view = presentResults(dossier, await tx.cityAiJob.findMany({
    where: { key }, select: { key: true, status: true, result: true, attempts: true, updatedAt: true },
  }));
  return view.pending ? { ...view, pauseReason: await pauseReason(tx) } : view;
}
