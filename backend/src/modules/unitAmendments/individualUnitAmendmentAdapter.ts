import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { ApiError } from '../../shared/errors/apiError';
import {
  buildIndividualRevision, individualRevisionEvidenceIds, lockIndividualRevisionRow,
  readIndividualRevisionRecords, writePortalApplicationRecord,
} from '../applicationRevisions/individualRevisionAdapter';
import type { RevisionApplication } from '../applicationRevisions/revisionTypes';
import { projectIndividualRevisionToRelationalTables } from '../domainPortal/domainPortal.dbSync';
import { collectCriterionDeclarations } from '../domainPortal/domainPortal.individual.sync';
import { cacheIndividualUnitWrite, individualUnitWriteVersion, readIndividualSupplementEvidenceTargets } from './individualUnitAmendmentWrites';
import type { IndividualUnitWrite } from './individualUnitAmendmentWrites';
import {
  isIndividualUnitAmendmentEligible, isOpenIndividualPortalSupplement, projectIndividualUnitAmendmentReview,
} from './individualUnitAmendmentReview';
import type { UnitAmendmentAdapter, UnitAmendmentRequest, UnitAmendmentTarget } from './unitAmendmentTypes';

export { isIndividualUnitAmendmentEligible, projectIndividualUnitAmendmentReview } from './individualUnitAmendmentReview';

type IndividualUnitSource = {
  relational: RevisionApplication;
  staff: RevisionApplication;
  normalizedRequests: RevisionApplication[];
  supplementalRequests: RevisionApplication[];
  publishedStaff?: RevisionApplication;
};

const list = (value: unknown): RevisionApplication[] => Array.isArray(value) ? value : [];
const normalizedOpenStatuses = ['OPEN', 'RESUBMITTED'];
const portalCriterionCodes = ['ethics', 'academic', 'physical', 'volunteer', 'integration'];

function declarationFields(item: RevisionApplication) {
  return {
    id: item.id, value: item.value, detail: item.detail, date: item.date, metadata: item.metadata,
    evidence: list(item.evidenceFiles ?? item.evidence).map((file) => file.id),
  };
}

function criterionContent(criterion: RevisionApplication) {
  const content = (reqs: unknown) => list(reqs).map((requirement) => [
    requirement.id, list(requirement.declarations).map(declarationFields),
  ]);
  return [
    list(criterion.groups).map((group) => [group.id, content(group.requirements)]),
    content(criterion.requirements),
  ];
}

export function changedIndividualCriterionIds(before: RevisionApplication, after: RevisionApplication): string[] {
  const prior = new Map(list(before.criteria).map((criterion) => [criterion.id, criterionContent(criterion)]));
  const affected = list(after.criteria)
    .filter((criterion) => !isDeepStrictEqual(prior.get(criterion.id), criterionContent(criterion)))
    .map(({ id }) => id);
  if (!isDeepStrictEqual(list(before.otherAchievements).map(declarationFields),
    list(after.otherAchievements).map(declarationFields))) affected.push('other');
  return affected;
}

export function prepareIndividualUnitAmendment(target: UnitAmendmentTarget, incoming: RevisionApplication) {
  const original = target.application;
  if (!Array.isArray(incoming.criteria) || incoming.criteria.some((criterion) => !criterion || typeof criterion !== 'object')) {
    throw ApiError.badRequest('Dữ liệu kê khai cá nhân không hợp lệ.', 'INVALID_REVISION_CONTENT');
  }
  const previous = new Map<string, RevisionApplication>(
    list(original.criteria).map((criterion) => [criterion.id, criterion]),
  );
  const affected = new Set<string>();
  const criterionEdits = incoming.criteria.filter((candidate: RevisionApplication) => {
    const before = previous.get(candidate.id);
    if (!before) throw ApiError.badRequest('Tiêu chí không thuộc hồ sơ.', 'INVALID_REVISION_CONTENT');
    if (isDeepStrictEqual(criterionContent(before), criterionContent(candidate))) return false;
    affected.add(candidate.id);
    return true;
  });
  if (criterionEdits.length !== affected.size) {
    throw ApiError.badRequest('Tiêu chí kê khai bị trùng.', 'INVALID_REVISION_CONTENT');
  }

  const otherChanged = Object.hasOwn(incoming, 'otherAchievements') &&
    (!Array.isArray(incoming.otherAchievements) || !isDeepStrictEqual(
      list(original.otherAchievements).map(declarationFields), list(incoming.otherAchievements).map(declarationFields),
    ));
  if (otherChanged) affected.add('other');
  if (!affected.size) return { application: original, changedCriteria: [] };

  const candidate = buildIndividualRevision({
    id: target.id, seasonId: target.seasonId, unitId: target.unitId, eligible: target.eligible,
    application: otherChanged ? original : { ...original, otherAchievements: [] },
  }, {
    criteria: criterionEdits,
    otherAchievements: otherChanged ? incoming.otherAchievements : [],
  });
  if (!otherChanged) candidate.otherAchievements = original.otherAchievements;
  const ids = [...list(candidate.criteria).flatMap(collectCriterionDeclarations), ...list(candidate.otherAchievements)]
    .map((item) => item.id);
  if (new Set(ids).size !== ids.length) {
    throw ApiError.badRequest('Mỗi nội dung kê khai cần có mã riêng.', 'DUPLICATE_DECLARATION');
  }
  const canonicalChanged = list(candidate.criteria)
    .filter((item) => affected.has(item.id) && !isDeepStrictEqual(criterionContent(item), criterionContent(previous.get(item.id)!)))
    .map((item) => item.id);
  if (otherChanged && !isDeepStrictEqual(
    list(candidate.otherAchievements).map(declarationFields), list(original.otherAchievements).map(declarationFields),
  )) canonicalChanged.push('other');
  return { application: canonicalChanged.length ? candidate : original, changedCriteria: canonicalChanged };
}

function portalDeclarationId(request: RevisionApplication, application: RevisionApplication): string | undefined {
  const id = request.targetDeclarationId;
  if (typeof id !== 'string') return;
  const prefixedId = id.includes('__') ? id.split('__').slice(1).join('__') : id;
  const items = [...list(application.criteria).flatMap(collectCriterionDeclarations), ...list(application.otherAchievements)];
  return items.some((item) => item.id === id) ? id : prefixedId;
}

function normalizedCriterionCode(request: RevisionApplication, application: RevisionApplication): string | undefined {
  const code = typeof request.criterionOrReqCode === 'string' ? request.criterionOrReqCode.trim().toLowerCase() : '';
  if (portalCriterionCodes.includes(code)) return code;
  const tc = /^tc0?([1-5])(?:\D|$)/i.exec(code);
  if (tc) return portalCriterionCodes[Number(tc[1]) - 1];
  const declarationId = portalDeclarationId(request, application);
  if (declarationId && list(application.otherAchievements).some((item) => item.id === declarationId)) return 'other';
  return list(application.criteria).find((criterion) => {
    const requirements = [...list(criterion.requirements), ...list(criterion.groups).flatMap((group) => list(group.requirements))];
    return requirements.some((requirement) => requirement.id === request.criterionOrReqCode ||
      Boolean(declarationId && list(requirement.declarations).some((item) => item.id === declarationId)));
  })?.id;
}

export function normalizedPortalRequests(rows: RevisionApplication[], application: RevisionApplication, evidenceTargets?: Map<string, string>) {
  return rows.map((request) => {
    const criterionId = normalizedCriterionCode(request, application);
    const declarationId = portalDeclarationId(request, application);
    const locations = criterionId ? declarationLocations(application, criterionId) : new Map<string, RevisionApplication[]>();
    const requirementId = declarationId
      ? [...locations].find(([, items]) => items.some((item) => item.id === declarationId))?.[0]
      : locations.has(request.criterionOrReqCode) ? request.criterionOrReqCode : undefined;
    const targetEvidenceId = request.targetEvidenceLinkId;
    return {
      id: request.id,
      ...(criterionId && { criterionId }),
      status: request.status === 'OPEN' ? 'active' : request.status === 'RESUBMITTED' ? 'responded' : 'completed',
      staffStatus: request.status === 'OPEN' ? 'waiting_student' : request.status === 'RESUBMITTED' ? 'student_returned' : 'closed',
      originatingReviewStage: request.stage ?? 'SCHOOL',
      message: request.requestReason,
      ...(requirementId && { requirementId }),
      ...(declarationId && { declarationId }),
      ...(targetEvidenceId && {
        evidenceId: evidenceTargets?.get(targetEvidenceId) ?? targetEvidenceId,
        hasNormalizedEvidenceTarget: evidenceTargets?.has(targetEvidenceId) ?? false,
      }),
      ...(request.resolutionNote?.startsWith('Đơn vị đã xử lý') && {
        resolvedByUnit: true, resolutionLabel: 'Đơn vị đã xử lý', resolvedAt: request.resolvedAt?.toISOString?.(),
        resolvedByUserId: request.resolvedByUserId,
      }),
    };
  });
}

export function getIndividualStudentOpenRequests(write: IndividualUnitWrite): RevisionApplication[] {
  const workspace = write.staff.workspaceState ?? write.staff.reviewWorkspace;
  const stage = write.relational.currentReviewStage === 'SCHOOL_PRELIMINARY' ? 'SCHOOL'
    : write.relational.currentReviewStage === 'CITY_REVIEW' ? 'CITY' : undefined;
  if (!stage) return [];
  const relationalRequests = normalizedPortalRequests(list(write.relational.supplementRequests)
    .filter((item) => item.stage === stage), write.application, write.evidenceTargets);
  const merged = new Map<string, RevisionApplication>();
  for (const item of [...list(write.application.supplementRequests), ...list(workspace?.supplementRequests)]) {
    merged.set(item.id, { ...merged.get(item.id), ...item });
  }
  const requests = relationalRequests.length
    ? relationalRequests.map((item) => ({ ...merged.get(item.id), ...item, resolvedByUnit: item.resolvedByUnit }))
    : [...merged.values()];
  return requests.filter((item) =>
    (!item.originatingReviewStage || item.originatingReviewStage === stage) &&
    (item.status === 'active' || item.status === 'open') &&
    !['closed', 'student_returned', 'resumed_review'].includes(item.staffStatus) && !item.resolvedByUnit
  );
}

function declarationLocations(application: RevisionApplication, criterionId: string) {
  if (criterionId === 'other') return new Map([['other-achievements-general', list(application.otherAchievements)]]);
  const criterion = list(application.criteria).find((item) => item.id === criterionId);
  const requirements = [...list(criterion?.requirements), ...list(criterion?.groups).flatMap((group) => list(group.requirements))];
  return new Map<string, RevisionApplication[]>(
    requirements.map((item) => [item.id, list(item.declarations)]),
  );
}

export function assertIndividualUnitAmendmentRequestsRemainActionable(
  before: RevisionApplication, after: RevisionApplication, requests: RevisionApplication[], closedIds: string[],
) {
  const hasTarget = (application: RevisionApplication, request: RevisionApplication) => {
    const codes = request.criterionId ? [request.criterionId] : [...list(application.criteria).map(({ id }) => id), 'other'];
    return codes.some((code) => [...declarationLocations(application, code)].some(([requirementId, items]) =>
      (!request.requirementId || request.requirementId === requirementId) && items.some((item) =>
        (!request.declarationId || request.declarationId === item.id) &&
        (!request.evidenceId || list(item.evidenceFiles ?? item.evidence).some(({ id }) => id === request.evidenceId)))));
  };
  for (const request of requests) {
    if (!isOpenIndividualPortalSupplement(request) || closedIds.includes(request.id) ||
      (!request.declarationId && !request.evidenceId)) continue;
    if ((request.hasNormalizedEvidenceTarget || hasTarget(before, request)) && !hasTarget(after, request)) {
      throw ApiError.badRequest('Mục kê khai hoặc minh chứng đang được yêu cầu bổ sung. Hãy giữ mục này hoặc chọn đóng yêu cầu khi lưu.',
        'UNIT_AMENDMENT_SUPPLEMENT_TARGET_REQUIRED');
    }
  }
}

export function prepareIndividualStudentSupplementContent(
  write: IndividualUnitWrite, incoming: RevisionApplication, requests: RevisionApplication[],
): RevisionApplication {
  const amended = prepareIndividualUnitAmendment({
    id: write.id, seasonId: write.relational.seasonId, unitId: write.relational.schoolReviewUnitId, unitName: '',
    eligible: true, reviewVersion: '', application: write.application, openRequests: [],
  }, {
    ...incoming, criteria: incoming.criteria ?? write.application.criteria,
  });
  for (const criterion of amended.changedCriteria) {
    const scoped = requests.filter((item) => item.criterionId === criterion);
    if (!scoped.length) throw ApiError.forbidden('Chỉ được sửa tiêu chí đang được yêu cầu bổ sung.');
    const previous = declarationLocations(write.application, criterion);
    const current = declarationLocations(amended.application, criterion);
    for (const requirementId of new Set([...previous.keys(), ...current.keys()])) {
      const oldList = previous.get(requirementId) ?? [];
      const newList = current.get(requirementId) ?? [];
      if (isDeepStrictEqual(oldList.map(declarationFields), newList.map(declarationFields))) continue;
      for (const id of new Set([...oldList, ...newList].map((item) => item.id))) {
        const before = oldList.find((item) => item.id === id);
        const after = newList.find((item) => item.id === id);
        if (before && after && isDeepStrictEqual(declarationFields(before), declarationFields(after))) continue;
        const allowed = scoped.some((request) => {
          if (previous.has(request.requirementId) && request.requirementId !== requirementId) return false;
          if (request.declarationId && request.declarationId !== id) return false;
          if (request.evidenceId && before && after) {
            const { evidence: oldEvidence, ...oldFields } = declarationFields(before);
            const { evidence: newEvidence, ...newFields } = declarationFields(after);
            return isDeepStrictEqual(oldFields, newFields) &&
              oldEvidence.every((file) => file === request.evidenceId || newEvidence.includes(file));
          }
          return !request.evidenceId;
        });
        if (!allowed) throw ApiError.forbidden('Nội dung này nằm ngoài phạm vi yêu cầu bổ sung.');
      }
    }
  }
  return amended.application;
}

function getSupplementRequests(application: RevisionApplication, staff: RevisionApplication, normalized: RevisionApplication[]) {
  const workspace = staff.workspaceState ?? staff.reviewWorkspace;
  const candidates = new Map<string, RevisionApplication>();
  for (const item of [...list(application.supplementRequests), ...list(workspace?.supplementRequests), ...normalized]) {
    candidates.set(item.id, { ...candidates.get(item.id), ...item });
  }
  return [...candidates.values()];
}

function getOpenRequests(requests: RevisionApplication[]) {
  return requests
    .filter((request) => typeof request.id === 'string' && isOpenIndividualPortalSupplement(request))
    .map((request): UnitAmendmentRequest => ({
      id: request.id,
      criteria: typeof request.criterionId === 'string' ? [request.criterionId] : [],
      note: request.message,
    }));
}

export const individualUnitAmendmentAdapter: UnitAmendmentAdapter = {
  async load(tx, track, id, actor) {
    if (track !== 'individual' || !actor.authenticated || actor.role !== 'SCHOOL_OFFICER' || !actor.unitId) return null;
    const relationalId = await lockIndividualRevisionRow(tx, id);
    if (!relationalId) return null;
    const relational = await tx.individualApplication.findUnique({
      where: { id: relationalId },
      include: {
        finalResult: { select: { id: true } },
        schoolReviewUnit: { select: { officialName: true, isActive: true } },
        schoolJudgments: { orderBy: { criterionCode: 'asc' } },
        supplementRequests: { where: { stage: 'SCHOOL' }, orderBy: { id: 'asc' } },
      },
    });
    if (!relational) return null;
    if (relational.schoolReviewUnitId !== actor.unitId || relational.schoolReviewUnit?.isActive !== true) {
      throw ApiError.forbidden('Hồ sơ thuộc đơn vị xét sơ tuyển khác hoặc đơn vị đã ngừng hoạt động.');
    }
    const { application, staff } = await readIndividualRevisionRecords(tx, id, true);
    if (!application || !staff) return null;
    const normalizedRequests = list(relational.supplementRequests);
    const supplementalRequests = normalizedPortalRequests(normalizedRequests, application,
      await readIndividualSupplementEvidenceTargets(tx, relational));
    const reviewSnapshot = {
      portal: {
        status: staff.schoolPreliminaryStatus, recommendation: staff.schoolRecommendation,
        workspace: staff.workspaceState ?? staff.reviewWorkspace, criteria: staff.criteriaReview,
        summary: staff.schoolReviewSummary, supplement: staff.supplementSummary,
      },
      judgments: relational.schoolJudgments,
      requests: normalizedRequests,
      relationalStatus: relational.schoolPreliminaryStatus,
    };
    const reviewVersion = createHash('sha256').update(JSON.stringify({
      reviewSnapshot, version: relational.version, application,
    })).digest('hex');
    return {
      id, seasonId: relational.seasonId, unitId: relational.schoolReviewUnitId,
      unitName: relational.schoolReviewUnit.officialName,
      submittedAt: relational.submittedToSchoolAt, ownerUserId: relational.applicantUserId,
      relationalApplicationId: relational.id,
      eligible: isIndividualUnitAmendmentEligible(application, staff, relational),
      reviewVersion, application, reviewSnapshot,
      openRequests: getOpenRequests(getSupplementRequests(application, staff, supplementalRequests)),
      source: { relational, staff, normalizedRequests, supplementalRequests } satisfies IndividualUnitSource,
    };
  },
  prepare: prepareIndividualUnitAmendment,
  async publish(tx, target, application, info) {
    const source = target.source as IndividualUnitSource;
    assertIndividualUnitAmendmentRequestsRemainActionable(target.application, application,
      getSupplementRequests(target.application, source.staff, source.supplementalRequests), info.closedRequestIds);
    const closed = source.normalizedRequests.filter((item) => info.closedRequestIds.includes(item.id)).map((item) => item.id);
    if (closed.length) {
      const result = await tx.supplementRequest.updateMany({
        where: { id: { in: closed }, individualApplicationId: source.relational.id, stage: 'SCHOOL',
          status: { in: normalizedOpenStatuses } },
        data: { status: 'RESOLVED_SATISFIED', resolvedByUserId: info.actor.id,
          resolvedAt: new Date(info.updatedAt), resolutionNote: `Đơn vị đã xử lý. ${info.reason}` },
      });
      if (result.count !== closed.length) throw ApiError.conflict('Yêu cầu bổ sung đã thay đổi.', 'APPLICATION_REVISION_CONFLICT');
    }
    const affectedCodes = info.affectedCriteria.filter((code) => portalCriterionCodes.includes(code)).map((code) => code.toUpperCase());
    if (affectedCodes.length) {
      await tx.schoolCriterionReviewJudgment.deleteMany({
        where: { individualApplicationId: source.relational.id, criterionCode: { in: affectedCodes } },
      });
    }
    const workVersion = individualUnitWriteVersion(target.application) + 1;
    const projected = projectIndividualUnitAmendmentReview(
      { ...application, unitPortalWriteVersion: workVersion },
      { ...source.staff, unitPortalWriteVersion: workVersion }, info, {
      previousApplication: target.application,
      supplementalRequests: source.supplementalRequests,
      relationalJudgedCodes: list(source.relational.schoolJudgments).filter((item) => item.judgmentStatus !== 'NOT_REVIEWED')
        .map((item) => item.criterionCode),
    });
    await writePortalApplicationRecord(tx, 'student_application', target.id, projected.application);
    await writePortalApplicationRecord(tx, 'staff_record', target.id, projected.staff);
    await projectIndividualRevisionToRelationalTables(tx, source.relational, projected.application, {
      linkedByUserId: info.actor.id, openSupplementCount: projected.openWaitingCount,
      schoolPreliminaryStatus: projected.waiting ? 'SCHOOL_SUPPLEMENT_REQUESTED'
        : projected.returned ? 'SCHOOL_SUPPLEMENT_RESUBMITTED' : 'SCHOOL_IN_REVIEW',
    });
    source.publishedStaff = projected.staff;
    return projected.application;
  },
  afterPublish(target, application) {
    const source = target.source as IndividualUnitSource;
    if (source.publishedStaff) cacheIndividualUnitWrite(target.id, application, source.publishedStaff);
  },
  evidenceIds: individualRevisionEvidenceIds,
};
