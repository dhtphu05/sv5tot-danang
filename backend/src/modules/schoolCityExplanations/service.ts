import { Prisma } from '@prisma/client';
import type { SchoolForwardingTrack } from '../schoolReviews/schoolForwardingBatch.types';
import { getEnvironment } from '../../config/environment';
import { dbManager } from '../../shared/database/prismaClient';
import { ApiError } from '../../shared/errors/apiError';
import type { AuthenticatedActor } from '../authorization/authorization.types';
import type { RevisionTx } from '../applicationRevisions/revisionTypes';
import { assertExplanationAccess, canReviewExplanation, requireExplanationActor, type ExplanationActor } from './authorization';
import { effectiveExplanationStatus, explanationCriteria, findSchoolCityWindow, readSchoolCityWindows,
  schoolCityWindowAcceptsWrites, type SchoolCityWindow } from './policy';
import { findSchoolCityTarget, findSchoolCityTargets, indexSchoolCityTargets, type SchoolCityTarget } from './targets';
import { readLocatedExplanationEvidence } from './evidencePreview';
import { locateExplanationEvidence, type ExplanationEvidenceInput } from './evidenceLocator';

type Scope = { track: SchoolForwardingTrack; applicationId?: string; seasonId?: string };
type NewExplanation = ExplanationEvidenceInput & {
  track: SchoolForwardingTrack;
  applicationId: string;
  submittedRevision: number;
  forwardingBatchId: string;
  question: string;
  requestId: string;
};
type Answer = { action: 'RESPONDED' | 'RESOLVED'; text: string; requestId: string };

const noCapabilities = {
  enabled: false, canRequest: false, legacySupplementsLocked: false, canAdvance: true, opensAt: null, closesAt: null,
};
const empty = { items: [], capabilities: noCapabilities };
const offline = () => getEnvironment().BACKEND_DATABASE_MODE === 'offline';

// Keep private messages out of the queue. Fetch them only after opening the forwarded dossier.
const summaryFields = {
  id: true, track: true, applicationId: true, applicantLabel: true, seasonId: true,
  schoolReviewUnitId: true, forwardingBatchId: true, submittedRevision: true,
  criterionCode: true, requirementId: true, declarationId: true, evidenceId: true, evidenceObjectId: true,
  fileName: true, contextLabel: true, status: true, requestedAt: true, requestedByName: true, closesAt: true,
  respondedAt: true, respondedByName: true, resolvedAt: true, resolvedByName: true,
} as const;
const detailFields = { ...summaryFields, question: true, responseText: true, resolutionNote: true } as const;
type Summary = Prisma.SchoolCityExplanationGetPayload<{ select: typeof summaryFields }>;
type Detail = Prisma.SchoolCityExplanationGetPayload<{ select: typeof detailFields }>;

function versionMatches(item: Summary, target: SchoolCityTarget): boolean {
  return item.track === target.track && item.applicationId === target.applicationId &&
    item.forwardingBatchId === target.batchId && item.submittedRevision === target.submittedRevision &&
    item.seasonId === target.season.id && item.schoolReviewUnitId === target.unitId;
}

function listItem(
  item: Summary, target: SchoolCityTarget, actor: ExplanationActor, window: SchoolCityWindow, now: Date,
) {
  const closesAt = new Date(Math.min(item.closesAt.getTime(), window.closesAt.getTime()));
  const status = effectiveExplanationStatus(item.status, closesAt, now);
  return {
    ...item,
    status, closesAt,
    studentCode: target.source.studentCode ?? undefined,
    unitName: target.unitName,
    source: target.source.kind === 'collective' || (target.source.kind === 'individual' && item.evidenceObjectId)
      ? 'relational' : 'portal',
    canRespond: target.isCityReview && status === 'REQUESTED' && actor.role === 'SCHOOL_OFFICER' &&
      actor.unitId === target.unitId && schoolCityWindowAcceptsWrites(window, now),
    canResolve: target.isCityReview && (status === 'RESPONDED' || status === 'EXPIRED') && canReviewExplanation(actor),
  };
}

async function readDetail(tx: RevisionTx, scope: Scope & { applicationId: string }, actor: ExplanationActor) {
  const target = await findSchoolCityTarget(tx, scope.track, scope.applicationId);
  if (!target || (scope.seasonId && scope.seasonId !== target.season.id)) return empty;
  assertExplanationAccess(actor, target);
  const window = findSchoolCityWindow(readSchoolCityWindows(), target.season, scope.track, target.unitId);
  if (!window) return empty;
  const now = new Date();
  const records: Detail[] = await tx.schoolCityExplanation.findMany({
    where: {
      track: scope.track, applicationId: target.applicationId, forwardingBatchId: target.batchId,
      submittedRevision: target.submittedRevision, schoolReviewUnitId: target.unitId, seasonId: target.season.id,
    },
    orderBy: [{ requestedAt: 'desc' }, { id: 'asc' }], select: detailFields,
  });
  const items = records.map((item) => listItem(item, target, actor, window, now));
  return { items, capabilities: {
    enabled: true,
    canRequest: target.isCityReview && canReviewExplanation(actor) && schoolCityWindowAcceptsWrites(window, now),
    legacySupplementsLocked: now >= window.opensAt,
    canAdvance: items.every(({ status }) => status === 'RESOLVED'),
    opensAt: window.opensAt, closesAt: window.closesAt, unitName: target.unitName,
    forwardingBatchId: target.batchId, submittedRevision: target.submittedRevision,
  } };
}

async function readQueue(tx: RevisionTx, scope: Scope, actor: ExplanationActor) {
  const season = await tx.awardSeason.findFirst({
    where: { id: scope.seasonId, isActive: true }, select: { id: true }, orderBy: { id: 'desc' },
  });
  if (!season) return empty;
  const windows = readSchoolCityWindows().filter(w => w.seasonId === season.id && w.track === scope.track &&
    (!actor.unitId || w.unitIds.includes('*') || w.unitIds.includes(actor.unitId)));
  if (!windows.length) return empty;
  const units = windows.flatMap(w => w.unitIds);
  const records: Summary[] = await tx.schoolCityExplanation.findMany({
    where: {
      track: scope.track, seasonId: season.id,
      schoolReviewUnitId: actor.unitId ?? (units.includes('*') ? undefined : { in: units }),
    },
    orderBy: [{ closesAt: 'asc' }, { requestedAt: 'desc' }, { id: 'asc' }], select: summaryFields,
  });
  const targets = await findSchoolCityTargets(tx, scope.track, [...new Set(records.map(item => item.applicationId))]);
  const byId = indexSchoolCityTargets(targets);
  const now = new Date();
  const items = records.flatMap((item) => {
    const target = byId.get(item.applicationId);
    if (!target || !versionMatches(item, target)) return [];
    const window = findSchoolCityWindow(windows, target.season, scope.track, target.unitId);
    return window ? [listItem(item, target, actor, window, now)] : [];
  });
  return { items, capabilities: { ...noCapabilities, enabled: true } };
}

export async function listSchoolCityExplanations(actor: AuthenticatedActor, scope: Scope) {
  if (!readSchoolCityWindows().some(({ track }) => track === scope.track) || offline()) return empty;
  const db = await dbManager.getClient();
  return db.$transaction(async (tx) => {
    const identity = await requireExplanationActor(tx, actor);
    return scope.applicationId
      ? readDetail(tx, { ...scope, applicationId: scope.applicationId }, identity)
      : readQueue(tx, scope, identity);
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
}

export async function getSchoolCityExplanationEvidence(actor: AuthenticatedActor, id: string) {
  const db = await getExplanationDatabase();
  return db.$transaction(async (tx) => {
    const identity = await requireExplanationActor(tx, actor);
    const item = await tx.schoolCityExplanation.findFirst({
      where: { id, schoolReviewUnitId: identity.unitId ?? undefined },
      select: { ...summaryFields, evidenceKey: true },
    });
    if (!item) throw ApiError.notFound('yêu cầu giải trình');
    const targets = await findSchoolCityTargets(tx, item.track, [item.applicationId], false, true);
    const target = indexSchoolCityTargets(targets).get(item.applicationId);
    if (!target) throw ApiError.notFound('hồ sơ đã chuyển');
    assertExplanationAccess(identity, target);
    if (!versionMatches(item, target)) throw versionChanged();
    if (!findSchoolCityWindow(readSchoolCityWindows(), target.season, target.track, target.unitId)) throw closed();
    const file = await locateExplanationEvidence(tx, target, item);
    if (file.evidenceKey !== item.evidenceKey) throw versionChanged();
    return readLocatedExplanationEvidence(tx, target, file);
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
}

function assertEditable(target: SchoolCityTarget) {
  if (!target.isCityReview || !target.season.isActive) {
    throw ApiError.conflict('Hồ sơ hiện không ở giai đoạn Thành phố thẩm định.', 'SCHOOL_CITY_EXPLANATION_REVIEW_CLOSED');
  }
}

function conflictOnRetry() {
  return ApiError.conflict('Mã yêu cầu đã được dùng với nội dung khác.', 'SCHOOL_CITY_EXPLANATION_RETRY_CONFLICT');
}

function versionChanged() {
  return ApiError.conflict('Phiên bản hồ sơ đã thay đổi. Vui lòng tải lại.', 'SCHOOL_CITY_EXPLANATION_VERSION_CHANGED');
}

function closed() {
  return ApiError.conflict('Hệ thống hiện chưa mở luồng giải trình cấp Thành phố.', 'SCHOOL_CITY_EXPLANATION_CLOSED');
}

async function getExplanationDatabase(track?: SchoolForwardingTrack) {
  if (!readSchoolCityWindows().some(w => !track || track === w.track)) throw closed();
  if (offline()) throw ApiError.serviceUnavailable('Giải trình cần được lưu trên cơ sở dữ liệu.');
  return dbManager.getClient();
}

async function audit(
  tx: RevisionTx, item: Summary, actor: ExplanationActor, requestId: string, previousStatus?: Summary['status'],
) {
  await tx.auditLogEvent.create({ data: {
    requestId, idempotencyKey: requestId, actorUserId: actor.id, actorEmail: actor.email, actorRole: actor.role,
    actorUnitId: actor.unitId, track: item.track === 'WHITE_BIRD' ? null : item.track,
    applicationId: item.applicationId, entityType: 'SchoolCityExplanation', entityId: item.id,
    previousState: previousStatus ? { status: previousStatus } : undefined,
    actionCode: 'SCHOOL_CITY_EXPLANATION_' + item.status, nextState: { status: item.status },
    metadata: {
      track: item.track, seasonId: item.seasonId, schoolReviewUnitId: item.schoolReviewUnitId,
      criterionCode: item.criterionCode, forwardingBatchId: item.forwardingBatchId,
      submittedRevision: item.submittedRevision, evidenceId: item.evidenceId,
    },
  } });
}

export async function createSchoolCityExplanation(actor: AuthenticatedActor, input: NewExplanation) {
  const db = await getExplanationDatabase(input.track);
  try {
    return await db.$transaction(async (tx) => {
      const identity = await requireExplanationActor(tx, actor);
      if (!canReviewExplanation(identity)) throw ApiError.forbidden();
      const target = await findSchoolCityTarget(tx, input.track, input.applicationId, true);
      if (!target) throw ApiError.notFound('hồ sơ đã chuyển');
      if (input.forwardingBatchId !== target.batchId || input.submittedRevision !== target.submittedRevision) throw versionChanged();
      const window = findSchoolCityWindow(readSchoolCityWindows(), target.season, target.track, target.unitId);
      if (!window) throw closed();
      if (!explanationCriteria[target.track].includes(input.criterionCode)) {
        throw ApiError.badRequest('Tiêu chí giải trình không thuộc loại hồ sơ được chọn.', 'SCHOOL_CITY_EXPLANATION_CRITERION');
      }
      const file = await locateExplanationEvidence(tx, target, input);
      const previous = await tx.schoolCityExplanation.findUnique({
        where: { requestedByUserId_requestKey: { requestedByUserId: identity.id, requestKey: input.requestId } },
        select: { id: true, evidenceKey: true, question: true },
      });
      if (previous && (previous.evidenceKey !== file.evidenceKey || previous.question !== input.question)) throw conflictOnRetry();
      const now = new Date();
      if (previous) {
        const item = await tx.schoolCityExplanation.findUniqueOrThrow({ where: { id: previous.id }, select: detailFields });
        if (!versionMatches(item, target)) throw versionChanged();
        return listItem(item, target, identity, window, now);
      }
      assertEditable(target);
      if (!schoolCityWindowAcceptsWrites(window, now)) throw closed();
      const item = await tx.schoolCityExplanation.create({ data: {
        track: target.track, applicationId: target.applicationId, seasonId: target.season.id,
        schoolReviewUnitId: target.unitId, forwardingBatchId: target.batchId, submittedRevision: target.submittedRevision,
        applicantLabel: target.applicantLabel, criterionCode: file.criterionCode, requirementId: file.requirementId,
        declarationId: file.declarationId, evidenceKey: file.evidenceKey, evidenceId: file.evidenceId,
        evidenceObjectId: file.evidenceObjectId, fileName: file.evidenceName, contextLabel: file.declarationTitle,
        question: input.question, closesAt: window.closesAt, requestedByUserId: identity.id,
        requestedByName: identity.name, requestedAt: now, requestKey: input.requestId,
      }, select: detailFields });
      await audit(tx, item, identity, input.requestId);
      return listItem(item, target, identity, window, now);
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw ApiError.conflict('Minh chứng này đã có yêu cầu giải trình đang xử lý.', 'SCHOOL_CITY_EXPLANATION_EXISTS');
    }
    throw error;
  }
}

export async function updateSchoolCityExplanation(actor: AuthenticatedActor, id: string, input: Answer) {
  const db = await getExplanationDatabase();
  return db.$transaction(async (tx) => {
    const identity = await requireExplanationActor(tx, actor);
    const responding = input.action === 'RESPONDED';
    if (responding ? identity.role !== 'SCHOOL_OFFICER' : !canReviewExplanation(identity)) throw ApiError.forbidden();
    const reference = await tx.schoolCityExplanation.findFirst({
      where: { id, schoolReviewUnitId: identity.unitId ?? undefined }, select: { track: true, applicationId: true },
    });
    if (!reference) throw ApiError.notFound('yêu cầu giải trình');
    const target = await findSchoolCityTarget(tx, reference.track, reference.applicationId, true);
    if (!target) throw ApiError.notFound('hồ sơ đã chuyển');
    assertExplanationAccess(identity, target);
    const item = await tx.schoolCityExplanation.findUniqueOrThrow({ where: { id } });
    if (!versionMatches(item, target)) throw versionChanged();
    const window = findSchoolCityWindow(readSchoolCityWindows(), target.season, target.track, target.unitId);
    if (!window) throw closed();
    const file = await locateExplanationEvidence(tx, target, item);
    if (file.evidenceKey !== item.evidenceKey) throw versionChanged();
    const [lastKey, lastActor, lastText] = responding ? [item.responseKey, item.respondedByUserId, item.responseText]
      : [item.resolutionKey, item.resolvedByUserId, item.resolutionNote];
    const now = new Date();
    if (lastKey === input.requestId && lastActor === identity.id) {
      if (lastText !== input.text) throw conflictOnRetry();
      const previous = await tx.schoolCityExplanation.findUniqueOrThrow({ where: { id }, select: detailFields });
      return listItem(previous, target, identity, window, now);
    }
    assertEditable(target);
    const { canRespond, canResolve } = listItem(item, target, identity, window, now);
    if (responding ? !canRespond : !canResolve) {
      throw ApiError.conflict('Yêu cầu giải trình đã hết hạn hoặc đã được xử lý.', 'SCHOOL_CITY_EXPLANATION_STATE_CHANGED');
    }
    const updated = await tx.schoolCityExplanation.update({ where: { id, status: item.status }, data: responding ? {
      status: 'RESPONDED', responseKey: input.requestId, responseText: input.text,
      respondedByUserId: identity.id, respondedByName: identity.name, respondedAt: now,
    } : {
      status: 'RESOLVED', resolutionKey: input.requestId, resolutionNote: input.text,
      resolvedByUserId: identity.id, resolvedByName: identity.name, resolvedAt: now,
    }, select: detailFields });
    await audit(tx, updated, identity, input.requestId, item.status);
    return listItem(updated, target, identity, window, now);
  });
}
