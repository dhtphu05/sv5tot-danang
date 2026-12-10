import { createHash, randomUUID } from 'node:crypto';
import express, { type Router } from 'express';
import { z } from 'zod';
import { getEnvironment } from '../../config/environment';
import { dbManager } from '../../shared/database/prismaClient';
import { ApiError } from '../../shared/errors/apiError';
import {
  MAX_EVIDENCE_SIZE_BYTES,
  r2StorageClient,
  verifyEvidenceMagicBytes,
} from '../../shared/storage/r2StorageClient';
import {
  canReadProgram,
  findPortalProgramApplication,
  portalProgramHandler,
  requireProgramActor,
} from '../domainPortal/programSchoolReview.store';
import { canCityOfficerReadIndividualApplication } from '../domainPortal/domainPortal.individual.sync';
import { portalState, type StoredEvidenceRecord } from '../domainPortal/domainPortal.state';
import {
  assertUnitAmendmentEvidencePreview,
  authorizeUnitAmendmentUpload,
  requireActiveUnitAmendmentOfficer,
} from '../unitAmendments/unitAmendmentService';
import {
  readPublishedRevisionEvidence,
  readStagedRevisionEvidence,
  readStagedUnitAmendmentEvidence,
  storeStagedRevisionEvidence,
  type PublishedRevisionEvidence,
  type UnitAmendmentEvidenceStage,
} from './revisionEvidence';
import { requireRevisionOwnership, requireRevisionUpload } from './revisionService';
import type { RevisionActor, RevisionTrack } from './revisionTypes';

const tracks = z.enum(['individual', 'white-bird', 'collective']);
const trackInfo = {
  individual: { ownerTrack: 'INDIVIDUAL', validCriterion: /^[a-z0-9][a-z0-9_.-]{0,79}$/i },
  'white-bird': { ownerTrack: 'WHITE_BIRD', validCriterion: /^WB0[1-3]$/i },
  collective: { ownerTrack: 'COLLECTIVE', validCriterion: /^TT0[1-4]$/i },
} as const;

const cityReviewRoles = new Set(['ADMIN', 'CITY_MANAGER', 'CITY_OFFICER', 'CITY_COMMITTEE']);

export async function assertPublishedRevisionEvidenceAccess(
  record: PublishedRevisionEvidence,
  actor: RevisionActor
): Promise<void> {
  const { revisionTrack, applicationId: id } = record;
  if (actor.role === 'STUDENT' || actor.role === 'COLLECTIVE_PREPARER') {
    await requireRevisionOwnership(revisionTrack, id, actor);
    return;
  }

  if (record.uploadedByUnitId && actor.role === 'SCHOOL_OFFICER') {
    if (actor.unitId !== record.uploadedByUnitId) throw ApiError.forbidden();
    await requireActiveUnitAmendmentOfficer(await dbManager.getClient(), actor);
  }

  if (revisionTrack !== 'individual') {
    const application = await findPortalProgramApplication(revisionTrack, id);
    if (application) {
      if (!canReadProgram(revisionTrack, actor, application, true)) throw ApiError.forbidden();
      return;
    }
    if (revisionTrack === 'white-bird') throw ApiError.forbidden();
  }

  const db = await dbManager.getClient();
  const where = { OR: [{ id }, { applicationCode: id }] };
  if (revisionTrack === 'collective') {
    const application = await db.collectiveApplication.findFirst({ where });
    if (application && actor.role === 'SCHOOL_OFFICER' && actor.unitId &&
        actor.unitId === application.schoolReviewUnitId) return;
    if (application && cityReviewRoles.has(actor.role) &&
        (application.forwardingBatchId || (actor.role === 'CITY_OFFICER' && application.workflowStatus === 'SCHOOL_REVIEW'))) return;
    throw ApiError.forbidden();
  }

  const application = await db.individualApplication.findFirst({ where });
  if (application && actor.role === 'SCHOOL_OFFICER' && actor.unitId &&
      actor.unitId === application.schoolReviewUnitId) return;
  if (application && cityReviewRoles.has(actor.role)) {
    if (application.schoolForwardedAt || application.forwardingBatchId) return;
    const portalApp = portalState.studentApplications[id];
    const staffRecord = portalState.individualStaffRecords.find((item) => item.applicationId === id);
    if (actor.role === 'CITY_OFFICER' && canCityOfficerReadIndividualApplication(portalApp, staffRecord)) return;
  }
  throw ApiError.forbidden();
}

export async function readRevisionEvidenceForViewer(
  id: string,
  actor: RevisionActor
): Promise<StoredEvidenceRecord | undefined> {
  const env = getEnvironment();
  if (env.BACKEND_DATABASE_MODE === 'offline' || !env.DATABASE_URL) return;
  const db = await dbManager.getClient();
  const published = await readPublishedRevisionEvidence(db, id);
  if (published) {
    await assertPublishedRevisionEvidenceAccess(published, actor);
    const { revisionTrack: _track, revisionOwnerUserId: _owner, ...record } = published;
    return record;
  }
  if (actor.role === 'SCHOOL_OFFICER') {
    const staged = await readStagedUnitAmendmentEvidence(db, id, actor.id);
    if (!staged || staged.unitId !== actor.unitId) return;
    const current = await assertUnitAmendmentEvidencePreview(staged.track, staged.record.applicationId, actor);
    if (current.seasonId === staged.seasonId && current.id === staged.record.applicationId) return staged.record;
    return;
  }
  const staged = await readStagedRevisionEvidence(db, id, actor.id);
  if (!staged) return;
  const track = staged.ownerTrack === 'INDIVIDUAL'
    ? 'individual'
    : staged.ownerTrack === 'WHITE_BIRD' ? 'white-bird' : 'collective';
  await requireRevisionOwnership(track, staged.applicationId, actor);
  return staged;
}

function readFileName(header?: string): string {
  try {
    const name = decodeURIComponent(header ?? '').trim();
    if (name.length > 0 && name.length <= 240 && !/[/\\\u0000-\u001f\u007f]/.test(name)) return name;
  } catch {
    // Malformed encoding is an invalid file name.
  }
  throw ApiError.badRequest('Tên tệp minh chứng không hợp lệ.', 'INVALID_EVIDENCE_FILE_NAME');
}

function isEvidenceBinaryValid(extension: string, mimeType: string, file: Buffer): boolean {
  const header = file.subarray(0, 16).toString('hex');
  if (extension === 'docx' || extension === 'xlsx') return header.startsWith('504b0304');
  if (extension === 'doc' || extension === 'xls') return header.startsWith('d0cf11e0a1b11ae1');
  return verifyEvidenceMagicBytes(mimeType, header);
}

type RevisionUploadTarget = { id: string; unitAmendment?: UnitAmendmentEvidenceStage };
type AuthorizeUpload = (
  track: RevisionTrack, id: string, actor: RevisionActor, criterion: string
) => Promise<RevisionUploadTarget>;

function registerRevisionUpload(
  router: Router,
  path: string,
  mediaTypes: Record<string, string>,
  authorize: AuthorizeUpload
): void {
  router.post(
    path,
    (req, _res, next) => {
      // Check the caller and dossier before buffering the binary upload.
      try {
        const track = tracks.safeParse(req.params.track);
        if (!track.success || !trackInfo[track.data].validCriterion.test(req.params.criterion)) {
          throw ApiError.badRequest('Mã chương trình hoặc tiêu chí không hợp lệ.');
        }
        void authorize(track.data, req.params.id, requireProgramActor(req), req.params.criterion).then(() => next(), next);
      } catch (error) {
        next(error);
      }
    },
    express.raw({ type: 'application/octet-stream', limit: MAX_EVIDENCE_SIZE_BYTES }),
    portalProgramHandler(async (req, res) => {
      const { track, id: applicationId, criterion } = req.params as {
        track: RevisionTrack;
        id: string;
        criterion: string;
      };
      const actor = requireProgramActor(req);
      const fileName = readFileName(req.get('x-evidence-file-name'));
      const fileType = fileName.split('.').pop()?.toLowerCase() ?? '';
      const mimeType = mediaTypes[fileType];
      const bytes = req.body;
      if (!Buffer.isBuffer(bytes) || !bytes.length) throw ApiError.badRequest('Thiếu nội dung tệp minh chứng.');
      if (!mimeType || !isEvidenceBinaryValid(fileType, mimeType, bytes)) {
        throw ApiError.badRequest('Định dạng tệp minh chứng không hợp lệ.', 'INVALID_EVIDENCE_BINARY');
      }
      if (!r2StorageClient.isConfigured() && bytes.length > 25 * 1024 * 1024) {
        throw ApiError.serviceUnavailable('Kho minh chứng tạm thời không hỗ trợ tệp trên 25 MB.', 'EVIDENCE_STORAGE_UNAVAILABLE');
      }

      const id = `rev-evidence-${randomUUID()}`;
      const checksum = createHash('sha256').update(bytes).digest('hex');
      const stored = r2StorageClient.isConfigured()
        ? await r2StorageClient.putObjectBuffer({ objectKey: `revision-evidence/${id}`, mimeType, body: bytes })
        : null;
      const allowed = await authorize(track, applicationId, actor, criterion);
      const sizeKb = Math.max(1, Math.round(bytes.length / 1024));
      const record = {
        id,
        ownerTrack: trackInfo[track].ownerTrack,
        applicationId: allowed.id,
        requirementOrCriterionId: criterion,
        name: fileName,
        fileType,
        size: sizeKb >= 1024 ? `${(sizeKb / 1024).toFixed(1)} MB` : `${sizeKb} KB`,
        uploadedAt: new Date().toLocaleDateString('vi-VN'),
        status: 'ready',
        url: `/api/v2/portal/evidence/${encodeURIComponent(id)}`,
      };
      await storeStagedRevisionEvidence({
        track,
        ownerUserId: actor.id,
        unitAmendment: allowed.unitAmendment,
        sizeBytes: bytes.length,
        checksum,
        mimeType,
        record: stored
          ? { ...record, r2Bucket: stored.bucketName, r2ObjectKey: stored.objectKey }
          : { ...record, base64Content: bytes.toString('base64') },
      });
      res.status(201).json({ success: true, data: record });
    })
  );
}

export function registerRevisionEvidenceRoutes(router: Router, mediaTypes: Record<string, string>): void {
  registerRevisionUpload(router, '/revision-evidence/:track/:id/:criterion', mediaTypes, async (track, id, actor) => {
    await requireRevisionUpload(track, id, actor);
    return { id };
  });
  registerRevisionUpload(
    router, '/unit-amendment-evidence/:track/:id/:criterion', mediaTypes, async (track, id, actor, criterion) => {
      const scope = track === 'individual' ? criterion.toLowerCase() : criterion.toUpperCase();
      const target = await authorizeUnitAmendmentUpload(track, id, actor, scope);
      return { id: target.id, unitAmendment: { seasonId: target.seasonId, unitId: target.unitId } };
    }
  );
}
