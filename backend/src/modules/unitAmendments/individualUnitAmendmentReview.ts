import type { RevisionApplication } from '../applicationRevisions/revisionTypes';
import {
  collectCriterionDeclarations,
  createStaffRecordFromStudentApplication,
} from '../domainPortal/domainPortal.individual.sync';
import type { UnitAmendmentPublication } from './unitAmendmentTypes';

type SchoolReviewRecheck = Omit<UnitAmendmentPublication, 'reason'> & { reason?: string };

const portalSchoolStatuses = new Set([
  'pending_intake', 'school_pending', 'under_review', 'in_review', 'school_reviewing',
  'supplement_requested', 'school_supplement', 'supplement_returned',
  'PENDING_SCHOOL_REVIEW', 'SCHOOL_IN_REVIEW', 'SCHOOL_SUPPLEMENT_REQUESTED', 'SCHOOL_SUPPLEMENT_RESUBMITTED',
]);
const normalizedSchoolStatuses = new Set([
  'PENDING_SCHOOL_REVIEW', 'SCHOOL_IN_REVIEW', 'SCHOOL_SUPPLEMENT_REQUESTED', 'SCHOOL_SUPPLEMENT_RESUBMITTED',
]);
const allowedAppStatuses = new Set(['under_review', 'submitted', 'supplement_required', 'supplement_sent']);

export function isIndividualUnitAmendmentEligible(
  application: RevisionApplication, staff: RevisionApplication, relational: RevisionApplication,
): boolean {
  return Boolean(
    relational.submittedToSchoolAt &&
    (application.submittedAt || application.submittedToSchoolAt) &&
    relational.schoolReviewUnitId &&
    application.schoolReviewUnitId === relational.schoolReviewUnitId &&
    staff.schoolReviewUnitId === relational.schoolReviewUnitId &&
    application.reviewStage === 'SCHOOL' && staff.currentReviewStage === 'SCHOOL' &&
    allowedAppStatuses.has(application.status) &&
    portalSchoolStatuses.has(application.schoolPreliminaryStatus) &&
    portalSchoolStatuses.has(staff.schoolPreliminaryStatus) &&
    relational.currentReviewStage === 'SCHOOL_PRELIMINARY' &&
    relational.cityWorkflowStatus === 'NOT_AT_CITY' &&
    normalizedSchoolStatuses.has(relational.schoolPreliminaryStatus) &&
    !relational.schoolReviewedAt && !relational.schoolReviewedByUserId && !relational.schoolRecommendationNote &&
    !relational.schoolForwardedAt && !relational.forwardingBatchId && !relational.finalResult &&
    !application.unitAmendmentSchoolConcludedAt && !application.isSchoolForwarded && !application.forwardedToCityAt &&
    (!application.schoolRecommendation || application.schoolRecommendation === 'pending') &&
    (!staff.schoolRecommendation || staff.schoolRecommendation === 'pending') &&
    (!staff.schoolReviewSummary?.recommendation || staff.schoolReviewSummary.recommendation === 'pending') &&
    !staff.schoolReviewSummary?.isForwardedToCity && !staff.schoolReviewSummary?.forwardedAt &&
    !['review_completed', 'forwarded_to_city'].includes(staff.workflowStatus) &&
    !(staff.workspaceState ?? staff.reviewWorkspace)?.completedAt &&
    !staff.finalResultSummary && !staff.committeeSummary
  );
}

export function isOpenIndividualPortalSupplement(request: RevisionApplication): boolean {
  return request.originatingReviewStage !== 'CITY' &&
    (['active', 'open', 'responded'].includes(request.status) || request.staffStatus === 'student_returned') &&
    request.staffStatus !== 'closed' && request.resolvedByUnit !== true;
}

function isWaiting(request: RevisionApplication): boolean {
  return isOpenIndividualPortalSupplement(request) &&
    ['active', 'open'].includes(request.status) &&
    !['student_returned', 'resumed_review'].includes(request.staffStatus);
}

function closePortalRequests(
  requests: RevisionApplication[] | undefined, publication: SchoolReviewRecheck,
): RevisionApplication[] {
  return (requests ?? []).map((request) => {
    if (!publication.closedRequestIds.includes(request.id) || !isOpenIndividualPortalSupplement(request)) return request;
    return {
      ...request,
      status: 'completed',
      staffStatus: 'closed',
      resolvedByUnit: true,
      resolvedAt: publication.updatedAt,
      resolvedByUserId: publication.actor.id,
      resolutionLabel: 'Đơn vị đã xử lý',
    };
  });
}

function byKey(records: RevisionApplication | undefined, allowed: (key: string, item: RevisionApplication) => boolean) {
  return Object.fromEntries(Object.entries(records ?? {}).filter(([key, item]) => allowed(key, item)));
}

function reviewScopeSets(application: RevisionApplication, affected: Set<string>) {
  const scopeIds = new Set<string>();
  const evidenceIds = new Set<string>();
  for (const criterion of application.criteria ?? []) {
    if (!affected.has(criterion.id)) continue;
    for (const requirement of [...(criterion.groups ?? []).flatMap((group: RevisionApplication) => group.requirements ?? []),
      ...(criterion.requirements ?? [])]) {
      scopeIds.add(`req:${requirement.id}`);
    }
    for (const declaration of collectCriterionDeclarations(criterion)) {
      scopeIds.add(`decl:${declaration.id}`);
      for (const evidence of declaration.evidenceFiles ?? declaration.evidence ?? []) {
        evidenceIds.add(evidence.id);
        evidenceIds.add(`ev:${evidence.id}`);
        evidenceIds.add(`evidence:${evidence.id}`);
      }
    }
  }
  return { scopeIds, evidenceIds };
}

type ReviewInput = {
  previousApplication?: RevisionApplication;
  supplementalRequests?: RevisionApplication[];
  relationalJudgedCodes?: readonly string[];
  canonicalSupplementRequests?: boolean;
};

export function projectIndividualUnitAmendmentReview(
  edited: RevisionApplication, staff: RevisionApplication, publication: SchoolReviewRecheck, options: ReviewInput = {},
) {
  const affected = new Set(publication.affectedCriteria.filter((code) => code !== 'other'));
  const workspace = staff.workspaceState ?? staff.reviewWorkspace;
  const applicationRequests = closePortalRequests(edited.supplementRequests, publication);
  const workspaceRequests = closePortalRequests(workspace?.supplementRequests, publication);
  const dbRequests = closePortalRequests(options.supplementalRequests, publication);
  const combinedRequests = new Map(
    [...applicationRequests, ...workspaceRequests, ...dbRequests].map((request) => [request.id, request]),
  );
  const openRequests = (options.canonicalSupplementRequests ? dbRequests : [...combinedRequests.values()])
    .filter(isOpenIndividualPortalSupplement);
  const waiting = openRequests.find(isWaiting);
  const returned = openRequests.find((request) => request.staffStatus === 'student_returned' || request.status === 'responded');
  const latestClosed = [...combinedRequests.values()].find((request) =>
    publication.closedRequestIds.includes(request.id) && request.resolvedByUnit === true);
  const closedCriteria = new Set([...combinedRequests.values()]
    .filter((request) => publication.closedRequestIds.includes(request.id) && request.resolvedByUnit === true)
    .map((request) => request.criterionId));
  const start = edited.revisionReviewStartedAt || workspace?.startedAt || publication.updatedAt;
  const schoolStatus = waiting ? 'supplement_requested' : returned ? 'supplement_returned' : 'under_review';
  const application: RevisionApplication = {
    ...edited,
    status: waiting ? 'supplement_required' : returned ? 'supplement_sent' : 'under_review',
    schoolPreliminaryStatus: schoolStatus,
    revisionReviewStartedAt: start,
    submittedRevision: publication.version,
    supplementRequests: applicationRequests,
  };
  const recheck = new Set<string>(staff.unitAmendmentNeedsRecheck ?? []);
  for (const code of affected) {
    const status = staff.criteriaReview?.find((criterion: RevisionApplication) => criterion.criterionId === code)?.status;
    if (workspace?.criterionCompletedMap?.[code] || workspace?.criterionConclusions?.[code] ||
      workspace?.criteriaJudgments?.[code] || ['reviewed', 'needs_discussion'].includes(status) ||
      options.relationalJudgedCodes?.includes(code.toUpperCase())) recheck.add(code);
  }
  const { scopeIds, evidenceIds } = reviewScopeSets(options.previousApplication ?? edited, affected);
  const cleanWorkspace = workspace ? {
    ...workspace,
    hasStartedReview: true,
    startedAt: workspace.startedAt || start,
    criterionCompletedMap: byKey(workspace.criterionCompletedMap, (id) => !affected.has(id)),
    criterionConclusions: byKey(workspace.criterionConclusions, (id) => !affected.has(id)),
    criteriaJudgments: byKey(workspace.criteriaJudgments, (id) => !affected.has(id)),
    scopeRecords: byKey(workspace.scopeRecords, (id, record) => !scopeIds.has(id) && !affected.has(record?.criterionId)),
    evidenceRecords: byKey(workspace.evidenceRecords, (id, record) => !evidenceIds.has(id) && !affected.has(record?.criterionId)),
    supplementRequests: workspaceRequests,
  } : undefined;
  const staffProjection = createStaffRecordFromStudentApplication(structuredClone(application), staff);
  const criteriaReview = staffProjection.criteriaReview.map((criterion: RevisionApplication) => {
    if (affected.has(criterion.criterionId) ||
      closedCriteria.has(criterion.criterionId) && criterion.status === 'needs_supplement' &&
      !openRequests.some((request) => request.criterionId === criterion.criterionId)) {
      return { ...criterion, status: 'not_reviewed', noteSummary: undefined };
    }
    return criterion;
  });
  const reviewedCriteriaCount = criteriaReview.filter((criterion: RevisionApplication) =>
    ['reviewed', 'needs_discussion'].includes(criterion.status) ||
      Boolean(cleanWorkspace?.criterionCompletedMap?.[criterion.criterionId])).length;
  return {
    application,
    staff: {
      ...staffProjection,
      schoolPreliminaryStatus: schoolStatus,
      workflowStatus: schoolStatus,
      workspaceState: cleanWorkspace,
      ...(staff.reviewWorkspace ? { reviewWorkspace: cleanWorkspace } : {}),
      criteriaReview,
      reviewedCriteriaCount,
      schoolReviewSummary: { ...staff.schoolReviewSummary, status: schoolStatus, reviewedCriteriaCount },
      supplementSummary: {
        ...staff.supplementSummary,
        requestCount: Math.max(combinedRequests.size, staff.supplementSummary?.requestCount ?? 0),
        activeStatus: waiting ? 'waiting_student' : returned ? 'student_returned' : null,
        latestRequest: waiting ?? returned ?? latestClosed ?? staff.supplementSummary?.latestRequest,
      },
      unitAmendmentNeedsRecheck: [...recheck],
      lastUnitAmendment: application.lastUnitAmendment,
      revisionReviewStartedAt: start,
      submittedRevision: publication.version,
      studentApplication: application,
    },
    waiting: Boolean(waiting),
    returned: Boolean(returned),
    openWaitingCount: openRequests.filter(isWaiting).length,
  };
}
