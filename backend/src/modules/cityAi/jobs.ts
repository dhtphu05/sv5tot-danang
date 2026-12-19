import { createHash } from 'node:crypto';
import type { RevisionTx } from '../applicationRevisions/revisionTypes';
import type { AiDossier, AiFile, AiResult } from './types';

type JobResult = { key: string; status: string; result: AiResult | null };

// Version the analysis contract, not the dossier. An unrelated edit must not
// trigger another paid OCR call for an unchanged file and its declaration.
export function cityAiKey(dossier: AiDossier, file: AiFile) {
  return createHash('sha256').update(JSON.stringify([
    'city-ai-v1', dossier.seasonId, dossier.unitId, dossier.track, dossier.applicationId,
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
  const items = dossier.files.map(file => {
    const { criterionCode, evidenceId, fileName, requirementId, declarationId } = file;
    const row = byKey.get(cityAiKey(dossier, file));
    const status = row?.status === 'READY' && row.result ? 'READY' : row?.status === 'FAILED' ? 'FAILED' : 'PENDING';
    return { criterionCode, evidenceId, fileName, requirementId, declarationId, status,
      result: status === 'READY' ? row?.result : undefined };
  });
  const ready = items.filter(item => item.status === 'READY').length;
  const failed = items.filter(item => item.status === 'FAILED').length;
  return {
    enabled: true, track: dossier.track, applicationId: dossier.applicationId, submittedRevision: dossier.submittedRevision,
    total: items.length, ready, failed, pending: items.length - ready - failed, items,
  };
}

export async function readJobs(tx: RevisionTx, dossier: AiDossier, retry: boolean) {
  const key = { in: dossier.files.map(file => cityAiKey(dossier, file)) };
  if (retry) {
    await tx.cityAiJob.updateMany({
      where: { key, status: 'FAILED' },
      data: { status: 'QUEUED', attempts: 0, availableAt: new Date() },
    });
  }
  return presentResults(dossier, await tx.cityAiJob.findMany({
    where: { key }, select: { key: true, status: true, result: true },
  }));
}
