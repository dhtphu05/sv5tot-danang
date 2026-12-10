import { dbManager } from '../../shared/database/prismaClient';
import { ApiError } from '../../shared/errors/apiError';
import type { StoredEvidenceRecord } from '../domainPortal/domainPortal.state';
import type { RevisionApplication, RevisionTrack, RevisionTx } from './revisionTypes';

export type PublishedRevisionEvidence = StoredEvidenceRecord & {
  revisionTrack: RevisionTrack;
  revisionOwnerUserId: string;
};

type StagedRevisionEvidence = {
  track: RevisionTrack;
  ownerUserId: string;
  sizeBytes: number;
  checksum: string;
  mimeType: string;
  record: StoredEvidenceRecord;
};

const revisionEvidencePattern = /^rev-evidence-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export function isRevisionEvidenceId(id: string): boolean {
  return revisionEvidencePattern.test(id);
}

export async function storeStagedRevisionEvidence(staged: StagedRevisionEvidence): Promise<void> {
  const db = await dbManager.getClient();
  await db.$executeRawUnsafe(
    `INSERT INTO "portal_persistent_records" ("collection", "record_key", "payload")
      VALUES ('revision_evidence', $1, $2::jsonb)`,
    staged.record.id,
    JSON.stringify(staged)
  );
}

async function stageRows(db: RevisionTx, ids: string[], ownerUserId: string, includeBytes: boolean) {
  return (await db.$queryRawUnsafe(
    `SELECT CASE WHEN $3::boolean THEN "payload"
            ELSE jsonb_set("payload", '{record}', ("payload"->'record') - 'base64Content')
            END AS "payload" FROM "portal_persistent_records"
      WHERE "collection" = 'revision_evidence'
        AND "record_key" IN (SELECT jsonb_array_elements_text($1::jsonb))
        AND "payload"->>'ownerUserId' = $2`,
    JSON.stringify(ids), ownerUserId, includeBytes
  )) as Array<{ payload: StagedRevisionEvidence }>;
}

export async function readPublishedRevisionEvidence(
  db: RevisionTx,
  id: string
): Promise<PublishedRevisionEvidence | undefined> {
  const rows = await db.$queryRawUnsafe(
    `SELECT "payload" FROM "portal_persistent_records"
      WHERE "collection" = 'evidence_record' AND "record_key" = $1`,
    id
  ) as Array<{ payload: PublishedRevisionEvidence }>;
  const record = rows[0]?.payload;
  return record?.revisionTrack && record.revisionOwnerUserId ? record : undefined;
}

export async function readStagedRevisionEvidence(
  db: RevisionTx,
  id: string,
  actorId: string
): Promise<StoredEvidenceRecord | undefined> {
  if (!isRevisionEvidenceId(id)) return;
  const [row] = await stageRows(db, [id], actorId, true);
  return row?.payload.ownerUserId === actorId ? row.payload.record : undefined;
}

function findRelationalApplication(
  tx: RevisionTx,
  track: RevisionTrack,
  applicationId: string,
  ownerUserId: string
) {
  const relation = track === 'individual' ? tx.individualApplication : tx.collectiveApplication;
  return relation.findFirst({
    where: track === 'individual'
      ? { applicationCode: applicationId }
      : { id: applicationId, preparerUserId: ownerUserId },
    select: { id: true },
  }) as Promise<{ id: string } | null>;
}

async function promoteToEvidenceObject(
  tx: RevisionTx,
  staged: StagedRevisionEvidence,
  relationalId: string
): Promise<void> {
  const { record } = staged;
  const individual = staged.track === 'individual';
  const bucketName = record.r2Bucket || 'portal-evidence';
  const objectKey = record.r2ObjectKey || `revision-evidence/${record.id}`;
  const version = {
    originalFileName: record.name,
    mimeType: staged.mimeType,
    sizeBytes: BigInt(staged.sizeBytes),
    sha256Checksum: staged.checksum,
    bucketName,
    objectKey,
    scanStatus: 'CLEAN',
  };
  await tx.evidenceObject.create({
    data: {
      id: record.id,
      ownerUserId: staged.ownerUserId,
      track: individual ? 'INDIVIDUAL' : 'COLLECTIVE',
      ...(individual ? { individualAppId: relationalId } : { collectiveAppId: relationalId }),
      ...version,
      extension: record.fileType,
      isFinalized: true,
      finalizedAt: new Date(),
      versions: { create: { ...version, versionNumber: 1, uploadedByUserId: staged.ownerUserId } },
    },
  });
}

async function authorizedNewEvidence(
  tx: RevisionTx,
  track: RevisionTrack,
  applicationId: string,
  ownerUserId: string,
  nextEvidenceIds: string[],
  previousEvidenceIds: string[],
  includeBytes: boolean
): Promise<StagedRevisionEvidence[]> {
  const previous = new Set(previousEvidenceIds);
  const newIds = [...new Set(nextEvidenceIds)].filter((id) => !previous.has(id));
  if (!newIds.length) return [];
  const staged = (await stageRows(tx, newIds, ownerUserId, includeBytes)).map((row) => row.payload);
  const authorized = staged.filter(({ record, ...entry }) =>
    entry.track === track && entry.ownerUserId === ownerUserId && record.applicationId === applicationId
  );
  if (authorized.length !== newIds.length || newIds.some((id) => !isRevisionEvidenceId(id))) {
    throw ApiError.badRequest('Minh chứng mới không thuộc bản chỉnh sửa của hồ sơ.', 'INVALID_REVISION_EVIDENCE');
  }
  return authorized;
}

const attachmentLists = new Set(['evidenceFiles', 'evidence', 'evidenceLinks']);
const attachmentContainers = new Set([
  'criteria', 'groups', 'requirements', 'declarations', 'otherAchievements',
  'tt01', 'tt02', 'tt03', 'tt04', 'wb01', 'wb02', 'wb03',
]);
const editableAttachmentFields = ['documentReference', 'academicYear', 'notes', 'evidenceCategory', 'customCategoryLabel'];

function mapAttachmentLists(
  application: RevisionApplication,
  map: (file: RevisionApplication) => RevisionApplication
): RevisionApplication {
  if (!application || typeof application !== 'object') return application;
  return Object.fromEntries(Object.entries(application).map(([key, value]) => {
    if (attachmentLists.has(key) && Array.isArray(value)) return [key, value.map(map)];
    if (!attachmentContainers.has(key) || !value || typeof value !== 'object') return [key, value];
    return [key, Array.isArray(value)
      ? value.map((entry) => mapAttachmentLists(entry, map))
      : mapAttachmentLists(value, map)];
  }));
}

function evidenceReference(file: RevisionApplication): string {
  return file?.evidenceObjectId ?? file?.id;
}

function safeOriginalFile(original: RevisionApplication): RevisionApplication {
  const { url, viewUrl, fileUrl, ...fields } = original;
  return {
    ...fields,
    ...Object.fromEntries(Object.entries({ url, viewUrl, fileUrl }).filter(([, link]) =>
      typeof link === 'string' && !/[\\\u0000-\u001f\u007f]/.test(link) &&
      (/^\/(?!\/)/.test(link) || /^https?:\/\//i.test(link))
    )),
  };
}

function newFileMetadata(staged: StagedRevisionEvidence, relational: boolean): RevisionApplication {
  const { id, name, fileType, size, uploadedAt, status, url } = staged.record;
  return relational
    ? { evidenceObjectId: id, fileName: name, mimeType: staged.mimeType, fileSizeBytes: staged.sizeBytes, url }
    : { id, name, fileType, size, uploadedAt, status, url };
}

export async function normalizeRevisionEvidence(
  tx: RevisionTx,
  track: RevisionTrack,
  applicationId: string,
  ownerUserId: string,
  candidate: RevisionApplication,
  baseline: RevisionApplication,
  nextEvidenceIds: string[],
  previousEvidenceIds: string[]
): Promise<RevisionApplication> {
  const authorized = await authorizedNewEvidence(tx, track, applicationId, ownerUserId, nextEvidenceIds, previousEvidenceIds, false);
  const staged = new Map(authorized.map((entry) => [entry.record.id, entry]));
  const original = new Map<string, RevisionApplication>();
  mapAttachmentLists(baseline, (file) => {
    if (file) original.set(evidenceReference(file), safeOriginalFile(file));
    return file;
  });

  return mapAttachmentLists(candidate, (file) => {
    const id = evidenceReference(file);
    const upload = staged.get(id);
    const trusted = upload ? newFileMetadata(upload, Boolean(file.evidenceObjectId)) : original.get(id);
    if (!trusted) {
      throw ApiError.badRequest('Minh chứng không thuộc hồ sơ được cập nhật.', 'INVALID_REVISION_EVIDENCE');
    }
    return {
      ...trusted,
      ...Object.fromEntries(editableAttachmentFields.filter((field) => typeof file[field] === 'string')
        .map((field) => [field, file[field]])),
    };
  });
}

export async function publishRevisionEvidence(
  tx: RevisionTx,
  track: RevisionTrack,
  applicationId: string,
  ownerUserId: string,
  nextEvidenceIds: string[],
  previousEvidenceIds: string[]
): Promise<void> {
  const authorized = await authorizedNewEvidence(tx, track, applicationId, ownerUserId, nextEvidenceIds, previousEvidenceIds, true);
  if (!authorized.length) return;
  const relational = track === 'white-bird' ? null : await findRelationalApplication(tx, track, applicationId, ownerUserId);
  for (const entry of authorized) {
    const published: PublishedRevisionEvidence = {
      ...entry.record,
      revisionTrack: track,
      revisionOwnerUserId: ownerUserId,
    };
    await tx.$executeRawUnsafe(
      `INSERT INTO "portal_persistent_records" ("collection", "record_key", "payload")
        VALUES ('evidence_record', $1, $2::jsonb)`,
      published.id,
      JSON.stringify(published)
    );
    if (relational) await promoteToEvidenceObject(tx, entry, relational.id);
    await tx.$executeRawUnsafe(
      `DELETE FROM "portal_persistent_records" WHERE "collection" = 'revision_evidence' AND "record_key" = $1`,
      published.id
    );
  }
}

export async function isRevisionEvidenceRetained(db: RevisionTx, evidenceIds: string[]): Promise<boolean> {
  if (evidenceIds.some(isRevisionEvidenceId)) return true;
  const [{ migrated }] = await db.$queryRawUnsafe(
    `SELECT to_regclass('application_revision_history') IS NOT NULL AS migrated`
  ) as Array<{ migrated: boolean }>;
  if (!migrated) return false;
  const rows = await db.$queryRawUnsafe(
    `SELECT 1 FROM "application_revision_history"
      WHERE "evidence_ids" && ARRAY(SELECT jsonb_array_elements_text($1::jsonb)) LIMIT 1`,
    JSON.stringify(evidenceIds)
  ) as unknown[];
  return rows.length > 0;
}
