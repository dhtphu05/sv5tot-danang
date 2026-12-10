import { ApiError } from '../../shared/errors/apiError';
import type { RevisionApplication, RevisionDraft, RevisionTrack, RevisionTx } from './revisionTypes';

export type StoredRevisionDraft = RevisionDraft & { base_version: number; actor_user_id: string };
type RevisionKey = { track: RevisionTrack; id: string };

export async function readRevisionDraft(tx: RevisionTx, key: RevisionKey): Promise<StoredRevisionDraft | null> {
  const rows: StoredRevisionDraft[] = await tx.$queryRawUnsafe(
    'SELECT version, base_version, application, actor_user_id FROM application_revision_drafts WHERE track = $1 AND application_id = $2',
    key.track, key.id
  );
  return rows[0] ?? null;
}

export async function saveRevisionDraft(
  tx: RevisionTx, key: RevisionKey, draft: StoredRevisionDraft
): Promise<void> {
  await tx.$executeRawUnsafe(
    `INSERT INTO application_revision_drafts (track, application_id, version, base_version, application, actor_user_id)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6)
     ON CONFLICT (track, application_id) DO UPDATE SET
       version = EXCLUDED.version, base_version = EXCLUDED.base_version, application = EXCLUDED.application,
       actor_user_id = EXCLUDED.actor_user_id, updated_at = NOW()`,
    key.track, key.id, draft.version, draft.base_version, JSON.stringify(draft.application), draft.actor_user_id
  );
}

export async function deleteRevisionDraft(tx: RevisionTx, key: RevisionKey): Promise<void> {
  await tx.$executeRawUnsafe(
    'DELETE FROM application_revision_drafts WHERE track = $1 AND application_id = $2',
    key.track, key.id
  );
}

interface RevisionHistory {
  version: number;
  application: RevisionApplication;
  source_draft_version: number | null;
}

export async function findRevisionByRequest(
  tx: RevisionTx, key: RevisionKey, requestId: string
): Promise<RevisionHistory | null> {
  const rows: RevisionHistory[] = await tx.$queryRawUnsafe(
    `SELECT version, application, source_draft_version FROM application_revision_history
     WHERE track = $1 AND application_id = $2 AND request_id = $3::uuid`,
    key.track, key.id, requestId
  );
  return rows[0] ?? null;
}

export async function appendRevisionHistory(
  tx: RevisionTx,
  key: RevisionKey,
  entry: {
    version: number; application: RevisionApplication; evidenceIds: string[];
    actorId: string; publishedAt: Date; requestId?: string; sourceDraftVersion?: number;
  }
): Promise<void> {
  const inserted = await tx.$executeRawUnsafe(
    `INSERT INTO application_revision_history
       (track, application_id, version, application, evidence_ids, actor_user_id, published_at, request_id, source_draft_version)
     VALUES ($1, $2, $3, $4::jsonb, ARRAY(SELECT jsonb_array_elements_text($5::jsonb)), $6, $7, $8::uuid, $9)
     ON CONFLICT (track, application_id, version) DO NOTHING`,
    key.track, key.id, entry.version, JSON.stringify(entry.application), JSON.stringify(entry.evidenceIds),
    entry.actorId, entry.publishedAt, entry.requestId ?? null, entry.sourceDraftVersion ?? null
  );
  if (entry.requestId && inserted !== 1) {
    throw ApiError.conflict('Phiên bản này đã được cập nhật.', 'APPLICATION_REVISION_CONFLICT');
  }
}
