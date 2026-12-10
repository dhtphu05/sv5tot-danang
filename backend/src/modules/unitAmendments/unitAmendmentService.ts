import { createHash } from 'node:crypto';
import { getEnvironment } from '../../config/environment';
import { dbManager } from '../../shared/database/prismaClient';
import { ApiError } from '../../shared/errors/apiError';
import { logger } from '../../shared/logging/logger';
import { normalizeUnitAmendmentEvidence, publishUnitAmendmentEvidence } from '../applicationRevisions/revisionEvidence';
import { appendRevisionHistory } from '../applicationRevisions/revisionRepository';
import { canUseApplicationRevision } from '../applicationRevisions/revisionPolicy';
import {
  submittedRevisionOf, type RevisionActor, type RevisionApplication, type RevisionTrack, type RevisionTx,
} from '../applicationRevisions/revisionTypes';
import { individualUnitAmendmentAdapter } from './individualUnitAmendmentAdapter';
import { programUnitAmendmentAdapter } from './programUnitAmendmentAdapter';
import { assertUnitAmendmentRequestSelection, unitAmendmentBlockReason } from './unitAmendmentPolicy';
import { insertUnitAmendmentHistory, listUnitAmendmentHistoryRows, readUnitAmendmentReceipt } from './unitAmendmentRepository';
import type { UnitAmendmentTarget } from './unitAmendmentTypes';

const disabled = {
  enabled: false, eligible: false, reason: null, application: null,
  submittedRevision: null, reviewVersion: null, openRequests: [],
};
const lockMessages = {
  UNIT_AMENDMENT_REVIEW_LOCKED: 'Hồ sơ đã khóa bổ sung tại đơn vị.',
  UNIT_AMENDMENT_T02_CLOSED: 'Hồ sơ đã ngoài thời gian sơ tuyển T02.',
} as const;
const uploadCriteria: Record<RevisionTrack, readonly string[]> = {
  individual: ['ethics', 'academic', 'physical', 'volunteer', 'integration', 'other-achievements'],
  collective: ['TT01', 'TT02', 'TT03', 'TT04'],
  'white-bird': ['WB01', 'WB02', 'WB03'],
};

export interface UnitAmendmentInput {
  application: RevisionApplication;
  expectedSubmittedRevision: number;
  expectedReviewVersion: string;
  reason: string;
  closeRequestIds: string[];
  requestId: string;
}

const adapterFor = (track: RevisionTrack) => track === 'individual' ? individualUnitAmendmentAdapter : programUnitAmendmentAdapter;
const allowlist = () => process.env.UNIT_AMENDMENTS_ALLOWLIST;

function assertOfficer(actor: RevisionActor): asserts actor is RevisionActor & { unitId: string } {
  if (!actor.authenticated || !actor.id) throw ApiError.unauthorized();
  if (actor.role !== 'SCHOOL_OFFICER' || !actor.unitId) throw ApiError.forbidden();
}

function requirePilot(): void {
  if (!pilotConfigured()) throw ApiError.forbidden('Chức năng bổ sung trực tiếp chưa được mở.', 'UNIT_AMENDMENT_DISABLED');
}

function pilotConfigured(): boolean {
  return Boolean(allowlist()?.trim()) && getEnvironment().BACKEND_DATABASE_MODE !== 'offline';
}

function enabledFor(track: RevisionTrack, target: UnitAmendmentTarget): boolean {
  return canUseApplicationRevision(allowlist(), { track, seasonId: target.seasonId, unitId: target.unitId });
}

export async function requireActiveUnitAmendmentOfficer(tx: RevisionTx, actor: RevisionActor) {
  assertOfficer(actor);
  const [assignment] = await tx.$queryRawUnsafe(
    `SELECT u."fullName", unit."officialName" FROM "UserRoleAssignment" a
       JOIN "User" u ON u.id = a."userId"
       JOIN "SchoolReviewUnit" unit ON unit.id = a."schoolReviewUnitId"
      WHERE a."userId" = $1 AND unit.id = $2 AND a."roleCode" = 'SCHOOL_OFFICER'
        AND a."isActive" AND a."revokedAt" IS NULL AND u.status = 'ACTIVE' AND unit."isActive"
      LIMIT 1 FOR SHARE OF a, u, unit`,
    actor.id, actor.unitId
  ) as Array<{ fullName: string; officialName: string }>;
  if (!assignment) throw ApiError.forbidden('Tài khoản không còn quyền sơ tuyển tại đơn vị này.');
  return assignment;
}

async function readScopedTarget(tx: RevisionTx, track: RevisionTrack, id: string, actor: RevisionActor) {
  const assignment = await requireActiveUnitAmendmentOfficer(tx, actor);
  const target = await adapterFor(track).load(tx, track, id, actor);
  if (!target) throw ApiError.notFound('hồ sơ');
  if (actor.unitId !== target.unitId) throw ApiError.forbidden('Hồ sơ không thuộc đơn vị sơ tuyển của bạn.');
  return {
    target: { ...target, unitName: assignment.officialName },
    officer: { ...actor, name: assignment.fullName },
  };
}

async function blockReason(tx: RevisionTx, target: UnitAmendmentTarget) {
  const [season] = await tx.$queryRawUnsafe(
    `SELECT "isActive", "schoolReviewStartAt", "schoolReviewEndAt", "individualSubmissionStart", "schoolForwardingDeadline"
       FROM "AwardSeason" WHERE id = $1 FOR SHARE`, target.seasonId
  );
  return unitAmendmentBlockReason(target.eligible, season ?? null, new Date());
}

async function assertEditable(tx: RevisionTx, track: RevisionTrack, target: UnitAmendmentTarget): Promise<void> {
  if (!enabledFor(track, target)) throw ApiError.forbidden('Chưa mở bổ sung trực tiếp cho hồ sơ này.', 'UNIT_AMENDMENT_DISABLED');
  const reason = await blockReason(tx, target);
  if (reason) throw ApiError.conflict(lockMessages[reason], reason);
}

export async function getUnitAmendment(track: RevisionTrack, id: string, actor: RevisionActor) {
  assertOfficer(actor);
  if (!pilotConfigured()) return disabled;
  const prisma = await dbManager.getClient();
  return prisma.$transaction(async (tx) => {
    const { target } = await readScopedTarget(tx, track, id, actor);
    if (!enabledFor(track, target)) return disabled;
    const reason = await blockReason(tx, target);
    return {
      enabled: true, eligible: !reason, reason: reason ? lockMessages[reason] : null,
      application: target.application, submittedRevision: submittedRevisionOf(target.application),
      reviewVersion: target.reviewVersion, openRequests: target.openRequests,
    };
  });
}

export async function listUnitAmendmentHistory(track: RevisionTrack, id: string, actor: RevisionActor, before: number) {
  assertOfficer(actor);
  const prisma = await dbManager.getClient();
  return prisma.$transaction(async (tx) => {
    const { target } = await readScopedTarget(tx, track, id, actor);
    return listUnitAmendmentHistoryRows(tx, { track, id: target.id }, before);
  });
}

export async function authorizeUnitAmendmentUpload(
  track: RevisionTrack, id: string, actor: RevisionActor, criterion: string
) {
  assertOfficer(actor);
  requirePilot();
  if (!uploadCriteria[track].includes(criterion)) {
    throw ApiError.badRequest('Tiêu chí minh chứng không hợp lệ.', 'UNIT_AMENDMENT_CRITERION_INVALID');
  }
  const prisma = await dbManager.getClient();
  return prisma.$transaction(async (tx) => {
    const { target } = await readScopedTarget(tx, track, id, actor);
    await assertEditable(tx, track, target);
    return { id: target.id, unitId: target.unitId, seasonId: target.seasonId };
  });
}

export async function assertUnitAmendmentEvidencePreview(track: RevisionTrack, id: string, actor: RevisionActor) {
  const prisma = await dbManager.getClient();
  return prisma.$transaction(async (tx) => {
    const { target } = await readScopedTarget(tx, track, id, actor);
    return { id: target.id, unitId: target.unitId, seasonId: target.seasonId };
  });
}

export async function saveUnitAmendment(track: RevisionTrack, id: string, actor: RevisionActor, input: UnitAmendmentInput) {
  assertOfficer(actor);
  requirePilot();
  const prisma = await dbManager.getClient();
  const adapter = adapterFor(track);
  const requestHash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
  const result = await prisma.$transaction(async (tx) => {
    const { target, officer } = await readScopedTarget(tx, track, id, actor);
    const key = { track, id: target.id };
    const receipt = await readUnitAmendmentReceipt(tx, key, input.requestId);
    if (receipt) {
      if (receipt.actor_user_id !== officer.id || receipt.unit_amendment?.requestHash !== requestHash) {
        throw ApiError.conflict('Mã yêu cầu đã được dùng.', 'APPLICATION_REVISION_CONFLICT');
      }
      return { application: receipt.application, submittedRevision: receipt.version, reviewVersion: receipt.unit_amendment.reviewVersion };
    }
    await assertEditable(tx, track, target);
    const version = submittedRevisionOf(target.application);
    if (version !== input.expectedSubmittedRevision || target.reviewVersion !== input.expectedReviewVersion) {
      throw ApiError.conflict('Hồ sơ đã thay đổi. Vui lòng tải lại trước khi lưu.', 'APPLICATION_REVISION_CONFLICT');
    }
    const requests = assertUnitAmendmentRequestSelection(target.openRequests, input.closeRequestIds);
    const candidate = adapter.prepare(target, input.application);
    if (!candidate.changedCriteria.length && !requests.length) {
      throw ApiError.badRequest('Chưa có nội dung cần lưu bổ sung.', 'UNIT_AMENDMENT_EMPTY');
    }
    const ownerUserId = target.ownerUserId || target.application.preparedByUserId;
    const submittedAt = new Date(target.submittedAt ?? target.application.schoolReview?.submittedAt ??
      target.application.submittedToSchoolAt ?? target.application.submittedAt ?? Number.NaN);
    if (!ownerUserId || !Number.isFinite(submittedAt.getTime())) {
      throw ApiError.conflict('Không xác minh được chủ hồ sơ hoặc lần nộp đầu.', 'APPLICATION_SUBMISSION_UNVERIFIED');
    }
    const scope = {
      track, applicationId: target.id, actorUserId: officer.id, unitId: target.unitId, seasonId: target.seasonId,
      applicationOwnerId: ownerUserId, relationalApplicationId: target.relationalApplicationId,
    };
    const nextEvidenceIds = adapter.evidenceIds(candidate.application);
    const previousEvidenceIds = adapter.evidenceIds(target.application);
    const canonical = await normalizeUnitAmendmentEvidence(
      tx, scope, candidate.application, target.application, nextEvidenceIds, previousEvidenceIds
    );
    await publishUnitAmendmentEvidence(tx, scope, nextEvidenceIds, previousEvidenceIds, canonical);
    await assertEditable(tx, track, target);
    const publishedAt = new Date();
    const closedRequestIds = requests.map(({ id }) => id);
    const affectedCriteria = [...new Set(candidate.changedCriteria)];
    const availabilityNotice = {
      criteria: [...new Set([...affectedCriteria, ...requests.flatMap(({ criteria }) => criteria)])],
      publishedAt: publishedAt.toISOString(), unitName: target.unitName, closedRequestIds,
    };
    const application = await adapter.publish(tx, target, { ...canonical, lastUnitAmendment: availabilityNotice }, {
      version: version + 1, updatedAt: publishedAt.toISOString(), actor: officer, affectedCriteria,
      closedRequestIds, reason: input.reason,
    });
    const updated = await adapter.load(tx, track, target.id, officer);
    if (!updated || submittedRevisionOf(updated.application) !== version + 1) {
      throw ApiError.conflict('Máy chủ chưa xác nhận được bản hồ sơ mới.', 'APPLICATION_REVISION_CONFLICT');
    }
    await appendRevisionHistory(tx, key, {
      version, application: target.application, evidenceIds: previousEvidenceIds, actorId: ownerUserId, publishedAt: submittedAt,
    });
    await insertUnitAmendmentHistory(tx, key, target, {
      version: version + 1, application, evidenceIds: [...new Set([...previousEvidenceIds, ...nextEvidenceIds])],
      actorId: officer.id, publishedAt, requestId: input.requestId,
      metadata: {
        origin: 'UNIT_AMENDMENT', unitId: target.unitId, unitName: target.unitName, actorName: officer.name,
        reason: input.reason, affectedCriteria, closedRequests: requests, previousReview: target.reviewSnapshot,
        currentReview: updated.reviewSnapshot, requestHash, reviewVersion: updated.reviewVersion,
      },
    });
    return { target, application, submittedRevision: version + 1, reviewVersion: updated.reviewVersion };
  });
  if (result.target) {
    try {
      adapter.afterPublish?.(result.target, result.application);
    } catch {
      logger.warn('Could not refresh cached portal state after unit amendment publication');
    }
  }
  return { application: result.application, submittedRevision: result.submittedRevision, reviewVersion: result.reviewVersion };
}
