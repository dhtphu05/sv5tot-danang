import { createHash } from 'node:crypto';
import { ApiError } from '../../shared/errors/apiError';
import type { RevisionTx } from '../applicationRevisions/revisionTypes';
import { explanationCriteria } from './policy';
import { objectValue, type SchoolCityTarget } from './targets';

type Snapshot = Record<string, unknown>;
export type ExplanationEvidenceInput = {
  criterionCode: string;
  requirementId?: string | null;
  declarationId?: string | null;
  evidenceId: string;
};

export type LocatedExplanationEvidence = Required<ExplanationEvidenceInput> & {
  evidenceKey: string;
  evidenceName: string;
  evidenceObjectId?: string;
  declarationTitle: string | null;
  objectKey?: string;
  bucketName?: string;
  storageVersion?: string;
};

function mismatch(): never {
  throw ApiError.conflict(
    'Minh chứng không thuộc mục kê khai trong hồ sơ đã chuyển. Vui lòng tải lại hồ sơ.',
    'SCHOOL_CITY_EXPLANATION_EVIDENCE',
  );
}

function rows(value: unknown): Snapshot[] {
  return Array.isArray(value) ? value.map(objectValue) : [];
}

function label(...fields: unknown[]) {
  return fields.find((field): field is string => typeof field === 'string' && Boolean(field.trim())) ?? null;
}

function individualDeclaration(app: Snapshot, input: ExplanationEvidenceInput): Snapshot {
  if (input.criterionCode === 'OTHER_ACHIEVEMENTS') {
    if (input.requirementId !== 'other-achievements-general') mismatch();
    return rows(app.otherAchievements).find((item) => item.id === input.declarationId) ?? mismatch();
  }
  const criterion = rows(app.criteria).find((item) => label(item.id)?.toUpperCase() === input.criterionCode);
  if (!criterion) mismatch();
  // Normalized snapshots may contain both the grouped and flat projection of a requirement.
  const requirements = [
    ...rows(criterion.groups).flatMap((group) => rows(group.requirements)),
    ...rows(criterion.requirements),
  ];
  const requirement = requirements.find((row) => row.id === input.requirementId);
  return rows(requirement?.declarations).find((item) => item.id === input.declarationId) ?? mismatch();
}

export function programSection(app: Snapshot, input: Pick<ExplanationEvidenceInput, 'criterionCode'>): Snapshot {
  const key = input.criterionCode.toLowerCase();
  const nested = objectValue(objectValue(app.requirements)[key]);
  return key.startsWith('tt') ? { ...nested, ...objectValue(app[key]) } : nested;
}

// Read exact storage aliases without returning file contents or looking up files by name.
async function portalStorageRows(tx: RevisionTx, target: SchoolCityTarget, ids: string[]) {
  return await tx.$queryRaw`
    SELECT requested.id AS "requestedId", p.payload->>'id' AS id, p.payload->>'ownerTrack' AS "ownerTrack",
      p.payload->>'applicationId' AS "applicationId", p.payload->>'remoteEvidenceId' AS "remoteEvidenceId",
      p.payload->>'r2ObjectKey' AS "objectKey", p.payload->>'r2Bucket' AS bucket,
      CASE WHEN f.id IS NULL AND p.payload->>'r2ObjectKey' IS NOT NULL
        THEN EXTRACT(EPOCH FROM p.updated_at)::text END AS "directVersion",
      f."currentVersionNo" AS version, f."sha256Checksum" AS checksum,
      f."bucketName" AS "storageBucket", f."objectKey" AS "storageKey",
      encode(sha256(convert_to(p.payload->>'base64Content', 'UTF8')), 'hex') AS "inlineVersion",
      f."individualAppId" AS "individualAppId", f."collectiveAppId" AS "collectiveAppId",
      f.track::text AS track, f.id AS "storageId", p.record_key AS "recordKey",
      (f."deletedAt" IS NULL AND f."isFinalized" AND f."scanStatus" = 'CLEAN') AS ready,
      ((p.payload->>'r2ObjectKey' IS NULL OR p.payload->>'r2ObjectKey' = f."objectKey")
        AND (p.payload->>'r2Bucket' IS NULL OR p.payload->>'r2Bucket' = f."bucketName")) AS "storageMatches",
      (f."ownerUserId" = a."applicantUserId" AND f.track = 'INDIVIDUAL'
        AND f."bucketName" = p.payload->>'r2Bucket' AND f."objectKey" = p.payload->>'r2ObjectKey') AS "validLegacy"
    FROM unnest(${ids}::text[]) AS requested(id)
    LEFT JOIN portal_persistent_records p ON p.collection = 'evidence_record' AND p.record_key = requested.id
    LEFT JOIN "EvidenceObject" f ON f.id = COALESCE(p.payload->>'remoteEvidenceId', requested.id)
    LEFT JOIN "IndividualApplication" a ON a.id = ${target.source.id}
    WHERE p.record_key IS NOT NULL OR f.id IS NOT NULL
  ` as (Snapshot & { requestedId: string })[];
}

function portalVersion(record: Snapshot) {
  return createHash('sha256').update(JSON.stringify([
    record.storageId, record.storageKey, record.storageBucket, record.version, record.checksum, record.inlineVersion,
    record.id, record.objectKey, record.bucket, record.directVersion, record.remoteEvidenceId, record.ownerTrack, record.applicationId,
    record.track, record.individualAppId, record.collectiveAppId, record.ready, record.validLegacy, record.storageMatches,
  ])).digest('hex');
}

export async function portalStorageVersions(tx: RevisionTx, target: SchoolCityTarget, ids: string[]) {
  const records = ids.length ? await portalStorageRows(tx, target, [...new Set(ids)]) : [];
  return new Map(records.map(record => [record.requestedId, portalVersion(record)]));
}

export function relationalStorageVersion(file: Snapshot) {
  return createHash('sha256').update(JSON.stringify([
    file.currentVersionNo, file.sha256Checksum, file.objectKey, file.bucketName,
  ])).digest('hex');
}

async function portalStorage(tx: RevisionTx, target: SchoolCityTarget, evidenceId: string) {
  const [record] = await portalStorageRows(tx, target, [evidenceId]);
  if (!record) return null; // Some older submitted records contain only the portal snapshot.
  const belongs = (id: unknown) => id === target.source.code || id === target.source.id;
  if (record.recordKey && (record.id !== evidenceId || record.ownerTrack !== target.track)) mismatch();
  if (record.storageId && !record.ready) mismatch();
  // Historical individual aliases used this shared sample code. Verify ownership and the exact object.
  if (record.applicationId === 'APP-2026-DN-00142' && target.track === 'INDIVIDUAL') {
    if (!record.remoteEvidenceId || !record.validLegacy) mismatch();
  } else {
    if (record.recordKey && !belongs(record.applicationId)) mismatch();
    const individual = target.track === 'INDIVIDUAL';
    if (record.storageId && (!record.storageMatches || record.track !== (individual ? 'INDIVIDUAL' : 'COLLECTIVE') ||
        !belongs(individual ? record.individualAppId : record.collectiveAppId))) mismatch();
    if (record.remoteEvidenceId && !record.storageId) mismatch();
  }
  const objectKey = label(record.storageKey, record.objectKey) ?? undefined;
  const bucketName = label(record.storageBucket, record.bucket) ?? undefined;
  if (!record.storageId && objectKey &&
      !objectKey.startsWith(`evidence/${target.track.toLowerCase()}/${record.applicationId}/${evidenceId}-`) &&
      objectKey !== `revision-evidence/${evidenceId}`) mismatch();
  return { objectKey, bucketName, storageVersion: portalVersion(record),
    version: [record.storageId, objectKey, bucketName, record.version, record.checksum, record.inlineVersion] };
}

async function snapshotFile(
  tx: RevisionTx, target: SchoolCityTarget, input: ExplanationEvidenceInput, declaration: Snapshot,
) {
  const files = rows(declaration.evidenceFiles ?? declaration.evidence).filter((file) => file.id === input.evidenceId);
  if (files.length !== 1) mismatch();
  const [file] = files;
  const evidenceName = label(file.name, file.fileName, file.title) ?? mismatch();
  const storage = await portalStorage(tx, target, input.evidenceId);
  return {
    evidenceName, objectKey: storage?.objectKey, bucketName: storage?.bucketName, storageVersion: storage?.storageVersion,
    declarationTitle: label(declaration.value, declaration.title),
    version: [evidenceName, file.size, file.uploadedAt, storage?.version],
  };
}

function declarationId(declaration: Snapshot) {
  return label(objectValue(declaration.structuredAttributes).originalDeclarationId, declaration.id);
}

async function relationalFile(tx: RevisionTx, target: SchoolCityTarget, input: ExplanationEvidenceInput) {
  const { id, code } = target.source;
  const individual = target.track === 'INDIVIDUAL';
  const declaration = {
    individualApplicationId: id, criterionCode: input.criterionCode, requirementCode: input.requirementId,
    OR: [{ id: input.declarationId }, { structuredAttributes: { path: ['originalDeclarationId'], equals: input.declarationId } }],
  };
  const links = await tx.applicationEvidenceLink.findMany({
    where: {
      evidenceObjectId: input.evidenceId, unlinkedAt: null,
      evidenceObject: {
        track: target.track, isFinalized: true, deletedAt: null, scanStatus: 'CLEAN',
        ...(individual ? { individualAppId: { in: [id, code] } } : { collectiveAppId: { in: [id, code] } }),
      },
      ...(individual ? { individualDeclarationItem: declaration } :
        { collectiveRequirement: { collectiveApplicationId: id, requirementCode: input.criterionCode } }),
    },
    select: {
      id: true, individualDeclarationItem: { select: { id: true, title: true, structuredAttributes: true } },
      evidenceObject: { select: {
        originalFileName: true, currentVersionNo: true, sha256Checksum: true, objectKey: true, bucketName: true,
      } },
    },
    take: 2,
  });
  if (!links.length && individual) {
    // Portal-only attachments can be retained in a declaration without a normalized storage link.
    const items = await tx.individualDeclarationItem.findMany({
      where: { ...declaration, evidenceLinks: { none: { evidenceObjectId: input.evidenceId } } },
      select: { id: true, structuredAttributes: true }, take: 2,
    });
    if (items.length === 1 && declarationId(items[0]) === input.declarationId) {
      return snapshotFile(tx, target, input, objectValue(items[0].structuredAttributes));
    }
  }
  if (links.length !== 1) mismatch();
  const [link] = links;
  if (individual && declarationId(link.individualDeclarationItem) !== input.declarationId) mismatch();
  return {
    evidenceName: link.evidenceObject.originalFileName as string,
    evidenceObjectId: input.evidenceId,
    declarationTitle: label(link.individualDeclarationItem?.title),
    objectKey: link.evidenceObject.objectKey as string,
    bucketName: link.evidenceObject.bucketName as string,
    storageVersion: relationalStorageVersion(link.evidenceObject),
    version: [link.id, link.evidenceObject.currentVersionNo, link.evidenceObject.sha256Checksum,
      link.evidenceObject.objectKey, link.evidenceObject.bucketName],
  };
}

export async function locateExplanationEvidence(
  tx: RevisionTx, target: SchoolCityTarget, input: ExplanationEvidenceInput,
): Promise<LocatedExplanationEvidence> {
  const { track, source, applicationId, batchId, submittedRevision } = target;
  const { criterionCode, evidenceId, declarationId = null, requirementId = null } = input;
  if (!explanationCriteria[track].includes(criterionCode) || !evidenceId) mismatch();
  const individual = track === 'INDIVIDUAL';
  if (individual ? !declarationId || !requirementId : declarationId || requirementId) mismatch();
  const declaredApp = source.portal?.applicationId;
  if (individual && declaredApp != null && declaredApp !== source.id && declaredApp !== source.code) mismatch();
  const { version, ...file } = source.portal
    ? await snapshotFile(tx, target, input, individual
      ? individualDeclaration(source.portal, input)
      : programSection(source.portal, input))
    : await relationalFile(tx, target, input);
  const identity = [track, applicationId, batchId, submittedRevision, criterionCode, requirementId, declarationId, evidenceId, version];
  const evidenceKey = createHash('sha256').update(JSON.stringify(identity)).digest('hex');
  return { ...file, criterionCode, requirementId, declarationId, evidenceId, evidenceKey };
}
