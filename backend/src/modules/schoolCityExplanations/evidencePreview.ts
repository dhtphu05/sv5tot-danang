import { ApiError } from '../../shared/errors/apiError';
import { r2StorageClient } from '../../shared/storage/r2StorageClient';
import { isRevisionEvidenceId } from '../applicationRevisions/revisionEvidence';
import type { RevisionTx } from '../applicationRevisions/revisionTypes';
import { EXT_TO_MIME } from '../domainPortal/evidenceMime';
import type { LocatedExplanationEvidence } from './evidenceLocator';
import type { SchoolCityTarget } from './targets';

// Called only after checking the dossier and evidence key in the same repeatable-read snapshot.
export async function readLocatedExplanationEvidence(
  tx: RevisionTx, target: SchoolCityTarget, file: LocatedExplanationEvidence,
) {
  const { evidenceName: name, evidenceId, objectKey, bucketName } = file;
  const fileType = name.split('.').pop()?.toLowerCase() ?? '';
  if (!Object.hasOwn(EXT_TO_MIME, fileType)) throw ApiError.notFound('minh chứng');
  const inlineRevision = bucketName === 'portal-evidence' && isRevisionEvidenceId(evidenceId) &&
    objectKey === `revision-evidence/${evidenceId}`;
  if (objectKey && !inlineRevision) {
    if (!r2StorageClient.isConfigured()) throw ApiError.serviceUnavailable('Kho minh chứng chưa sẵn sàng.');
    if (bucketName !== r2StorageClient.getBucketName()) throw ApiError.notFound('minh chứng');
    const { viewUrl } = await r2StorageClient.createPresignedGetUrl({
      objectKey, fileName: name, mimeType: EXT_TO_MIME[fileType],
    });
    return { name, fileType, viewUrl };
  }

  // Only published records qualify. Never resolve by filename, object path or staged revision.
  const [row] = await tx.$queryRaw`
    SELECT payload->>'base64Content' AS content
    FROM portal_persistent_records
    WHERE collection = 'evidence_record' AND record_key = ${evidenceId}
      AND payload->>'id' = ${evidenceId} AND payload->>'ownerTrack' = ${target.track}
      AND payload->>'applicationId' IN (${target.source.id}, ${target.source.code})
  ` as Array<{ content: string | null }>;
  if (!row?.content) throw ApiError.notFound('minh chứng');
  return { name, fileType, base64Content: row.content };
}
