import { ApiError } from '../../shared/errors/apiError';
import type { RevisionApplication, RevisionTrack, RevisionTx } from '../applicationRevisions/revisionTypes';
import type { UnitAmendmentTarget } from './unitAmendmentTypes';

type HistoryKey = { track: RevisionTrack; id: string };

interface HistoryEvidence {
  id: string;
  name: string;
}

export function listPreviousEvidence(application: RevisionApplication | null): HistoryEvidence[] {
  const files = new Map<string, HistoryEvidence>();
  const attachmentKeys = new Set(['evidenceFiles', 'evidence', 'evidenceLinks']);
  function visit(value: unknown): void {
    if (Array.isArray(value)) {
      value.forEach(visit);
      return;
    }
    if (!value || typeof value !== 'object') return;
    for (const [key, item] of Object.entries(value)) {
      if (attachmentKeys.has(key) && Array.isArray(item)) {
        for (const file of item) {
          const id = file?.evidenceObjectId ?? file?.id;
          const name = file?.fileName ?? file?.name;
          if (typeof id === 'string' && typeof name === 'string') files.set(id, { id, name });
        }
      } else {
        visit(item);
      }
    }
  }
  visit(application);
  return [...files.values()];
}

export async function listUnitAmendmentHistoryRows(tx: RevisionTx, key: HistoryKey, before: number) {
  const rows = await tx.$queryRawUnsafe(
    `SELECT version, published_at, previous_application,
            unit_amendment->>'actorName' AS actor_name, unit_amendment->>'unitName' AS unit_name,
            unit_amendment->>'reason' AS reason, unit_amendment->'affectedCriteria' AS criteria,
            unit_amendment->'closedRequests' AS closed_requests
       FROM application_revision_history
      WHERE track = $1 AND application_id = $2 AND version < $3 AND unit_amendment IS NOT NULL
      ORDER BY version DESC LIMIT 11`,
    key.track, key.id, before
  ) as Array<{
    version: number; published_at: Date; previous_application: RevisionApplication | null;
    actor_name: string; unit_name: string; reason: string; criteria: string[];
    closed_requests: Array<{ id: string; criteria: string[] }>;
  }>;
  const entries = rows.slice(0, 10).map((row) => ({
    version: row.version, publishedAt: row.published_at, actorName: row.actor_name, unitName: row.unit_name,
    reason: row.reason, criteria: row.criteria,
    closedRequests: row.closed_requests.map(({ id, criteria }) => ({ id, criteria })),
    previousEvidence: listPreviousEvidence(row.previous_application),
  }));
  return { entries, nextBefore: rows.length > 10 ? entries.at(-1)?.version ?? null : null };
}

export async function readUnitAmendmentReceipt(tx: RevisionTx, key: HistoryKey, requestId: string) {
  const [receipt] = await tx.$queryRawUnsafe(
    `SELECT version, application, actor_user_id, unit_amendment
       FROM application_revision_history WHERE track = $1 AND application_id = $2 AND request_id = $3::uuid`,
    key.track, key.id, requestId
  ) as Array<{
    version: number;
    application: RevisionApplication;
    actor_user_id: string;
    unit_amendment: { requestHash: string; reviewVersion: string } | null;
  }>;
  return receipt;
}

export async function insertUnitAmendmentHistory(
  tx: RevisionTx, key: HistoryKey, target: UnitAmendmentTarget,
  entry: {
    version: number; application: RevisionApplication; evidenceIds: string[]; publishedAt: Date;
    actorId: string; requestId: string; metadata: Record<string, unknown>;
  }
): Promise<void> {
  const inserted = await tx.$executeRawUnsafe(
    `INSERT INTO application_revision_history (
       track, application_id, version, application, evidence_ids, actor_user_id, published_at,
       request_id, previous_application, unit_amendment
     ) VALUES (
       $1, $2, $3, $4::jsonb, ARRAY(SELECT jsonb_array_elements_text($5::jsonb)), $6, $7, $8::uuid, $9::jsonb, $10::jsonb
     ) ON CONFLICT DO NOTHING`,
    key.track, key.id, entry.version, JSON.stringify(entry.application), JSON.stringify(entry.evidenceIds), entry.actorId,
    entry.publishedAt, entry.requestId, JSON.stringify(target.application), JSON.stringify(entry.metadata)
  );
  if (inserted !== 1) {
    throw ApiError.conflict('Hồ sơ đã thay đổi. Vui lòng tải lại.', 'APPLICATION_REVISION_CONFLICT');
  }
}
