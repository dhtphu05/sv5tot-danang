import { ApiError } from '../../shared/errors/apiError';
import {
  collectCriterionDeclarations,
  createStaffRecordFromStudentApplication,
  updateIndividualDeclarationSummary,
} from '../domainPortal/domainPortal.individual.sync';
import { portalState } from '../domainPortal/domainPortal.state';
import { projectIndividualRevisionToRelationalTables } from '../domainPortal/domainPortal.dbSync';
import { isNewerIndividualSubmission } from './individualRevisionStatus';
import type {
  RevisionAdapter,
  RevisionApplication,
  RevisionTarget,
  RevisionTx,
} from './revisionTypes';

type IndividualSource = {
  relational: RevisionApplication;
  staff: RevisionApplication;
};

const pendingStatuses = ['pending_intake', 'school_pending'];
const text = (value: unknown) => typeof value === 'string' && value.trim().length > 0;

export function isIndividualPendingRevision(
  application: RevisionApplication,
  staff: RevisionApplication,
  relational: RevisionApplication
): boolean {
  if (
    application.reviewStage !== 'SCHOOL' ||
    !['under_review', 'submitted'].includes(application.status) ||
    !pendingStatuses.includes(application.schoolPreliminaryStatus) ||
    !text(application.submittedToSchoolAt ?? application.submittedAt) ||
    staff.currentReviewStage !== 'SCHOOL' ||
    !pendingStatuses.includes(staff.schoolPreliminaryStatus) ||
    relational.currentReviewStage !== 'SCHOOL_PRELIMINARY' ||
    relational.schoolPreliminaryStatus !== 'PENDING_SCHOOL_REVIEW' ||
    relational.cityWorkflowStatus !== 'NOT_AT_CITY' ||
    !relational.submittedToSchoolAt
  ) return false;

  const workspace = staff.workspaceState ?? staff.reviewWorkspace;
  return !(
    application.revisionReviewStartedAt || staff.revisionReviewStartedAt ||
    application.isSchoolForwarded || application.forwardedToCityAt ||
    application.awardedAt || application.decisionCode ||
    application.schoolRecommendation && application.schoolRecommendation !== 'pending' ||
    application.supplementRequests?.length ||
    staff.workflowStatus && !['unassigned', 'assigned_not_started'].includes(staff.workflowStatus) ||
    staff.schoolReviewSummary?.isForwardedToCity ||
    staff.schoolReviewSummary?.recommendingOfficerName ||
    staff.schoolRecommendation && staff.schoolRecommendation !== 'pending' ||
    staff.committeeSummary || staff.finalResultSummary ||
    (staff.reviewedCriteriaCount ?? 0) > 0 ||
    staff.criteriaReview?.some((criterion: RevisionApplication) => criterion.status && criterion.status !== 'not_reviewed') ||
    (staff.supplementSummary?.requestCount ?? 0) > 0 ||
    workspace?.hasStartedReview || workspace?.startedAt || workspace?.completedAt ||
    workspace?.supplementRequests?.length ||
    Object.values(workspace?.criterionCompletedMap ?? {}).some(Boolean) ||
    Object.values(workspace?.criterionConclusions ?? {}).some(Boolean) ||
    Object.values(workspace?.criteriaJudgments ?? {}).some((judgment) =>
      Boolean((judgment as RevisionApplication | undefined)?.status &&
        (judgment as RevisionApplication).status !== 'not_reviewed')
    ) ||
    relational.schoolReviewedByUserId || relational.schoolReviewedAt ||
    relational.schoolRecommendationNote || relational.schoolForwardedAt || relational.forwardingBatchId ||
    (relational.openSupplementCount ?? 0) > 0 || relational._count?.supplementRequests ||
    relational._count?.schoolJudgments || relational._count?.cityJudgments || relational.finalResult
  );
}

export async function lockIndividualRevisionRow(tx: RevisionTx, id: string): Promise<string | null> {
  const rows = await tx.$queryRawUnsafe(
    'SELECT "id" FROM "IndividualApplication" WHERE "applicationCode" = $1 FOR UPDATE',
    id
  ) as Array<{ id: string }>;
  return rows[0]?.id ?? null;
}

export async function readIndividualRevisionRecords(tx: RevisionTx, id: string, lock = false) {
  const rows = await tx.$queryRawUnsafe(
    `SELECT "collection", "payload" FROM "portal_persistent_records"
      WHERE "record_key" = $1 AND "collection" IN ('student_application', 'staff_record')
      ORDER BY "collection" ${lock ? 'FOR UPDATE' : ''}`,
    id
  ) as Array<{ collection: string; payload: RevisionApplication }>;
  return {
    application: rows.find((row) => row.collection === 'student_application')?.payload,
    staff: rows.find((row) => row.collection === 'staff_record')?.payload,
  };
}

export async function writePortalApplicationRecord(
  tx: RevisionTx,
  collection: 'student_application' | 'staff_record',
  id: string,
  payload: RevisionApplication
) {
  const count = await tx.$executeRawUnsafe(
    `UPDATE "portal_persistent_records" SET "payload" = $3::jsonb, "updated_at" = NOW()
      WHERE "collection" = $1 AND "record_key" = $2`,
    collection, id, JSON.stringify(payload)
  );
  if (count !== 1) throw ApiError.conflict('Dữ liệu hồ sơ vừa thay đổi.', 'APPLICATION_REVISION_CONFLICT');
}

function isRecord(value: unknown): value is RevisionApplication {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function list(value: unknown): RevisionApplication[] {
  if (!Array.isArray(value) || value.some((item) => !isRecord(item))) {
    throw ApiError.badRequest('Danh sách kê khai hoặc minh chứng không hợp lệ.', 'INVALID_REVISION_CONTENT');
  }
  return value;
}

function declarations(value: unknown, originalFiles: Map<string, RevisionApplication>): RevisionApplication[] {
  return list(value).map((item) => {
    if (!text(item.id) || !text(item.value)) {
      throw ApiError.badRequest('Nội dung kê khai phải có mã và giá trị.', 'INVALID_REVISION_CONTENT');
    }
    const files = list(item.evidenceFiles ?? item.evidence ?? []).map((file) => {
      if (!text(file.id) || !text(file.name)) {
        throw ApiError.badRequest('Minh chứng phải có mã và tên tệp.', 'INVALID_REVISION_CONTENT');
      }
      const existing = originalFiles.get(file.id);
      return {
        id: file.id, name: file.name,
        fileType: typeof file.fileType === 'string' ? file.fileType : '',
        size: typeof file.size === 'string' ? file.size : '',
        uploadedAt: typeof file.uploadedAt === 'string' ? file.uploadedAt : '',
        status: existing?.status || 'has_evidence',
        url: existing?.url,
        aiSuggestedInfo: existing?.aiSuggestedInfo,
      };
    });
    return {
      id: item.id,
      value: item.value,
      detail: typeof item.detail === 'string' ? item.detail : undefined,
      date: typeof item.date === 'string' ? item.date : undefined,
      status: files.length ? 'has_evidence' : 'declared',
      metadata: isRecord(item.metadata)
        ? Object.fromEntries(Object.entries(item.metadata).filter(([, field]) => typeof field === 'string'))
        : undefined,
      evidenceFiles: files,
    };
  });
}

function requirements(
  base: RevisionApplication[],
  edits: RevisionApplication[],
  originalFiles: Map<string, RevisionApplication>
) {
  return base.map((requirement) => {
    const edit = edits.find((candidate) => candidate.id === requirement.id);
    if (!edit) return requirement;
    const next = declarations(edit.declarations ?? [], originalFiles);
    return {
      ...requirement,
      status: next.length ? next.some((item) => item.evidenceFiles.length) ? 'has_evidence' : 'declared' : 'undeclared',
      isOptionalEmpty: next.length === 0 && requirement.isOptionalEmpty,
      declarations: next,
    };
  });
}

export function buildIndividualRevision(target: RevisionTarget, incoming: RevisionApplication): RevisionApplication {
  const original = target.application;
  const originalFiles = new Map<string, RevisionApplication>();
  for (const item of [...list(original.criteria).flatMap(collectCriterionDeclarations), ...list(original.otherAchievements ?? [])]) {
    for (const file of list(item.evidenceFiles ?? item.evidence ?? [])) originalFiles.set(file.id, file);
  }
  const edits = list(incoming.criteria);
  const criteria = list(original.criteria).map((criterion) => {
    const edit = edits.find((candidate) => candidate.id === criterion.id);
    if (!edit) return criterion;
    const groups = list(criterion.groups ?? []).map((group) => {
      const incomingGroup = list(edit.groups ?? []).find((candidate) => candidate.id === group.id);
      return {
        ...group,
        requirements: requirements(list(group.requirements ?? []), list(incomingGroup?.requirements ?? []), originalFiles),
      };
    });
    const next = {
      ...criterion,
      groups,
      requirements: requirements(list(criterion.requirements ?? []), list(edit.requirements ?? []), originalFiles),
    };
    updateIndividualDeclarationSummary(next);
    return next;
  });
  const otherAchievements = declarations(incoming.otherAchievements ?? original.otherAchievements ?? [], originalFiles);
  const ids = [...criteria.flatMap(collectCriterionDeclarations), ...otherAchievements].map((item) => item.id);
  if (new Set(ids).size !== ids.length) {
    throw ApiError.badRequest('Mỗi nội dung kê khai cần có mã riêng.', 'DUPLICATE_DECLARATION');
  }
  return {
    ...original,
    criteria,
    otherAchievements,
  };
}

export function individualRevisionEvidenceIds(application: RevisionApplication): string[] {
  const items = (application.criteria ?? []).flatMap(collectCriterionDeclarations);
  return [...new Set<string>([...items, ...(application.otherAchievements ?? [])]
    .flatMap((item) => (item.evidenceFiles ?? item.evidence ?? [])
      .map((file: RevisionApplication) => file.id))
    .filter((id): id is string => typeof id === 'string'))];
}

function projectRevisionStaff(application: RevisionApplication, staff: RevisionApplication) {
  return {
    ...createStaffRecordFromStudentApplication(structuredClone(application), staff),
    institution: staff.institution,
    schoolReviewUnitId: staff.schoolReviewUnitId,
    schoolReviewUnitName: staff.schoolReviewUnitName,
    applicantProfileSnapshot: application.applicantProfileSnapshot,
    studentApplication: application,
    submittedRevision: application.submittedRevision,
    lastResubmittedAt: application.lastResubmittedAt,
  };
}

export const individualRevisionAdapter: RevisionAdapter = {
  async load(tx, _track, id, actor) {
    if (!actor.authenticated || actor.role !== 'STUDENT') return null;
    const relationalId = await lockIndividualRevisionRow(tx, id);
    if (!relationalId) return null;
    const relational = await tx.individualApplication.findUnique({
      where: { id: relationalId },
      include: {
        applicant: { select: { email: true } },
        finalResult: { select: { id: true } },
        _count: { select: { schoolJudgments: true, cityJudgments: true, supplementRequests: true } },
      },
    });
    if (!relational) return null;
    const { application, staff } = await readIndividualRevisionRecords(tx, id, true);
    if (!application || !staff) return null;
    const actorEmail = actor.email?.trim().toLowerCase();
    const persistedEmail = application.student?.email?.trim().toLowerCase() ??
      application.applicantProfileSnapshot?.email?.trim().toLowerCase();
    if (relational.applicantUserId !== actor.id &&
        (!actorEmail || relational.applicant.email.toLowerCase() !== actorEmail || persistedEmail !== actorEmail)) {
      return null;
    }
    return {
      id,
      seasonId: relational.seasonId,
      unitId: relational.schoolReviewUnitId,
      submittedAt: relational.submittedToSchoolAt,
      eligible: application.schoolReviewUnitId === relational.schoolReviewUnitId &&
        staff.schoolReviewUnitId === relational.schoolReviewUnitId &&
        isIndividualPendingRevision(application, staff, relational),
      application,
      source: { relational, staff } satisfies IndividualSource,
    };
  },
  build: buildIndividualRevision,
  async publish(tx, target, application, info) {
    const { relational, staff } = target.source as IndividualSource;
    const updated = { ...application, submittedRevision: info.version, lastResubmittedAt: info.updatedAt };
    await writePortalApplicationRecord(tx, 'student_application', target.id, updated);
    await writePortalApplicationRecord(tx, 'staff_record', target.id, projectRevisionStaff(updated, staff));
    await projectIndividualRevisionToRelationalTables(tx, relational, updated);
    return updated;
  },
  afterPublish(target, application) {
    if (!isNewerIndividualSubmission(portalState.studentApplications[target.id], application)) return;
    const { staff } = target.source as IndividualSource;
    portalState.studentApplications[target.id] = application;
    const idx = portalState.individualStaffRecords.findIndex((record) => record.applicationId === target.id);
    const staffRecord = projectRevisionStaff(application, staff);
    if (idx >= 0) portalState.individualStaffRecords[idx] = staffRecord;
    else portalState.individualStaffRecords.unshift(staffRecord);
  },
  evidenceIds: individualRevisionEvidenceIds,
};
