import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { dbManager } from '../../shared/database/prismaClient';
import { ApiError } from '../../shared/errors/apiError';
import { readIndividualRevisionRecords, writePortalApplicationRecord } from '../applicationRevisions/individualRevisionAdapter';
import { submittedRevisionOf, type RevisionActor, type RevisionApplication } from '../applicationRevisions/revisionTypes';
import { findSchoolCityTarget } from '../schoolCityExplanations/targets';
import { cacheIndividualUnitWrite, individualUnitWriteVersion } from '../unitAmendments/individualUnitAmendmentWrites';
import { isNeonDbSyncEnabled } from './domainPortal.dbSync';
import { isIndividualPortalDossierAtCity } from './domainPortal.individual.sync';

const recallInput = z.object({
  expectedSubmittedRevision: z.number().int().positive(),
  expectedCityReviewCycle: z.number().int().nonnegative(),
  reason: z.string().trim().min(1).max(1000),
}).strict();

function staleReview() {
  return ApiError.conflict('Hồ sơ đã thay đổi. Vui lòng tải lại trước khi tiếp tục.', 'CITY_REVIEW_CHANGED');
}

// The submission revision does not change when a reviewer recalls and resends the same dossier.
export function checkCityReviewCycle(staff: RevisionApplication, expected: unknown) {
  if ((staff.cityReviewCycle ?? 0) !== (expected ?? 0)) throw staleReview();
}

export function hasCityDecision(staff: RevisionApplication, application?: RevisionApplication) {
  const result = staff.finalResultSummary;
  return Boolean(result?.outcome || result?.isPublished || result?.decisionNumber || result?.publishedAt || result?.decidedAt ||
    application?.awardedAt || application?.decisionCode ||
    staff.currentReviewStage === 'COMPLETED' || application?.reviewStage === 'COMPLETED' ||
    ['recognized', 'not_recognized', 'result_published'].includes(application?.status) ||
    ['ready_for_finalization', 'finalized_recognized', 'finalized_not_recognized'].includes(staff.workflowStatus));
}

export function isPendingCommittee(staff: RevisionApplication, application?: RevisionApplication) {
  return !hasCityDecision(staff, application) &&
    (['review_completed', 'needs_committee_review', 'waiting_decision'].includes(staff.workflowStatus) ||
      Boolean(staff.submittedToCommitteeAt || staff.committeeSummary?.submittedToCommitteeAt));
}

function reopenWorkspace(staff: RevisionApplication, reason: string, name: string, now: Date) {
  const workspace = staff.workspaceState ?? staff.reviewWorkspace ?? {};
  const timestamp = now.toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' });
  return {
    ...workspace, hasStartedReview: true, completedAt: undefined, reviewStage: 'CITY', lastReviewedAt: timestamp,
    historyEvents: [{
      id: randomUUID(), timestamp, actorName: name, actorRoleLabel: 'Cán bộ xét duyệt cấp Thành phố',
      description: `Đã thu hồi hồ sơ từ Hội đồng để xét lại. Lý do thu hồi là ${reason}`,
      scopeBadge: 'Thu hồi và xét lại', tone: 'brand',
    }, ...(workspace.historyEvents ?? [])],
  };
}

export async function recallIndividualCityReview(id: string, actor: RevisionActor, body: unknown) {
  if (!actor.authenticated || actor.role !== 'CITY_OFFICER') throw ApiError.forbidden();
  const input = recallInput.parse(body);
  if (!isNeonDbSyncEnabled()) throw staleReview();
  const db = await dbManager.getClient();
  const result = await db.$transaction(async tx => {
    const target = await findSchoolCityTarget(tx, 'INDIVIDUAL', id, true);
    if (!target?.season.isActive || target.applicationId !== id) throw staleReview();
    const row = await tx.individualApplication.findUnique({
      where: { id: target.source.id },
      select: { currentReviewStage: true, cityWorkflowStatus: true, finalResult: { select: { id: true } },
        committeeDecisions: { where: { isCurrentActive: true }, select: { id: true }, take: 1 } },
    });
    const { application, staff } = await readIndividualRevisionRecords(tx, id, true);
    if (!row || !staff || !application || !isIndividualPortalDossierAtCity(staff) ||
        !isPendingCommittee(staff, application) || row.finalResult || row.committeeDecisions.length ||
        !['CITY_REVIEW', 'COMMITTEE_FINALIZATION'].includes(row.currentReviewStage) ||
        !['CITY_IN_REVIEW', 'CITY_ASSIGNED', 'CITY_UNASSIGNED', 'CITY_REVIEW_COMPLETED', 'COMMITTEE_PENDING'].includes(row.cityWorkflowStatus) ||
        input.expectedSubmittedRevision !== submittedRevisionOf(application)) throw staleReview();
    checkCityReviewCycle(staff, input.expectedCityReviewCycle);
    const user = await tx.userRoleAssignment.findFirst({
      where: { userId: actor.id, roleCode: 'CITY_OFFICER', isActive: true, revokedAt: null, user: { status: 'ACTIVE' } },
      select: { user: { select: { fullName: true } } },
    });
    if (!user) throw ApiError.forbidden();
    const now = new Date();
    const cityReviewCycle = input.expectedCityReviewCycle + 1;
    const unitPortalWriteVersion = individualUnitWriteVersion(application) + 1;
    const studentApplication = {
      ...application, status: 'under_review', reviewStage: 'CITY', unitPortalWriteVersion, cityReviewCycle,
    };
    const workspaceState = reopenWorkspace(staff, input.reason, user.user.fullName, now);
    const updated = {
      ...staff, studentApplication, unitPortalWriteVersion, cityReviewCycle, workspaceState,
      currentReviewStage: 'CITY', workflowStatus: 'under_review', committeeSummary: null, submittedToCommitteeAt: null,
      assignment: staff.assignment && { ...staff.assignment, status: 'in_progress' },
      latestOperationalNote: 'Đã thu hồi từ Hội đồng để xét lại', updatedAt: now.toISOString(), updatedSortKey: now.getTime(),
    };
    await tx.individualApplication.update({
      where: { id: target.source.id },
      data: { currentReviewStage: 'CITY_REVIEW', cityWorkflowStatus: 'CITY_IN_REVIEW',
        cityReviewCompletedAt: null, version: { increment: 1 } },
    });
    await writePortalApplicationRecord(tx, 'student_application', id, studentApplication);
    await writePortalApplicationRecord(tx, 'staff_record', id, updated);
    await tx.auditLogEvent.create({ data: {
      requestId: randomUUID(), actorUserId: actor.id, actorRole: actor.role, track: 'INDIVIDUAL',
      applicationId: id, entityId: target.source.id, entityType: 'IndividualApplication',
      actionCode: 'RECALL_INDIVIDUAL_CITY_REVIEW', previousState: { workflowStatus: staff.workflowStatus },
      nextState: { workflowStatus: updated.workflowStatus, cityReviewCycle }, metadata: { reason: input.reason },
    } });
    return updated;
  });
  cacheIndividualUnitWrite(id, result.studentApplication, result);
  return result;
}
