import { isDeepStrictEqual } from 'node:util';
import { ApiError } from '../../shared/errors/apiError';
import { dbManager } from '../../shared/database/prismaClient';
import { isNeonDbSyncEnabled } from '../domainPortal/domainPortal.dbSync';
import { portalState } from '../domainPortal/domainPortal.state';
import {
  lockIndividualRevisionRow, readIndividualRevisionRecords, writePortalApplicationRecord,
} from '../applicationRevisions/individualRevisionAdapter';
import { canUseApplicationRevision } from '../applicationRevisions/revisionPolicy';
import { submittedRevisionOf, type RevisionActor, type RevisionApplication, type RevisionTx } from '../applicationRevisions/revisionTypes';

export type IndividualUnitWrite = {
  id: string;
  relational: RevisionApplication;
  application: RevisionApplication;
  staff: RevisionApplication;
  actor: RevisionActor;
  evidenceTargets: Map<string, string>;
};

export async function readIndividualSupplementEvidenceTargets(tx: RevisionTx, relational: RevisionApplication) {
  const targetLinkIds = (relational.supplementRequests ?? []).map((item: RevisionApplication) => item.targetEvidenceLinkId)
    .filter((id: unknown): id is string => typeof id === 'string' && id.length > 0);
  const targetLinks: Array<{ id: string; evidenceObjectId: string }> = targetLinkIds.length ? await tx.applicationEvidenceLink.findMany({
    where: { id: { in: targetLinkIds }, unlinkedAt: null, individualDeclarationItem: { individualApplicationId: relational.id } },
    select: { id: true, evidenceObjectId: true },
  }) : [];
  return new Map(targetLinks.map(({ id, evidenceObjectId }) => [id, evidenceObjectId]));
}

export function selectIndividualStudentSupplementRequests(
  open: RevisionApplication[], requestId: string | undefined, sendAll: boolean,
) {
  const answered = open.filter((request) => requestId ? request.id === requestId : sendAll);
  const remaining = open.filter((request) => !answered.includes(request));
  return { answered, remaining };
}

export function individualUnitWriteVersion(application: RevisionApplication): number {
  const version = application.unitPortalWriteVersion;
  return typeof version === 'number' && Number.isSafeInteger(version) && version > 0 ? version : 0;
}

export function cacheIndividualUnitWrite(id: string, application: RevisionApplication, staff: RevisionApplication) {
  const existing = portalState.studentApplications[id] ?? {};
  if (submittedRevisionOf(existing) > submittedRevisionOf(application) ||
    submittedRevisionOf(existing) === submittedRevisionOf(application) &&
    individualUnitWriteVersion(existing) > individualUnitWriteVersion(application)) return;
  portalState.studentApplications[id] = application;
  const index = portalState.individualStaffRecords.findIndex((item) => item.applicationId === id);
  if (index >= 0) portalState.individualStaffRecords[index] = staff;
  else portalState.individualStaffRecords.unshift(staff);
}

function conflict(): ApiError {
  return ApiError.conflict('Hồ sơ vừa thay đổi. Vui lòng tải lại phiên bản mới trước khi lưu.', 'APPLICATION_REVISION_CONFLICT');
}

export async function captureIndividualUnitWrite(
  id: string, actor: RevisionActor, expected: unknown,
  options?: { studentSupplementResponse: boolean },
): Promise<IndividualUnitWrite | undefined> {
  if (!isNeonDbSyncEnabled() || !['SCHOOL_OFFICER', 'ADMIN', 'STUDENT'].includes(actor.role)) return;
  const configured = process.env.UNIT_AMENDMENTS_ALLOWLIST;
  const studentSupplementResponse = options?.studentSupplementResponse && actor.role === 'STUDENT';
  const cached = portalState.studentApplications[id];
  if (!studentSupplementResponse && !configured?.includes('individual:') && !cached?.lastUnitAmendment && !individualUnitWriteVersion(cached ?? {})) return;
  const prisma = await dbManager.getClient();
  return prisma.$transaction(async (tx) => {
    const idInDatabase = await lockIndividualRevisionRow(tx, id);
    if (!idInDatabase) return;
    const relational = await tx.individualApplication.findUnique({
      where: { id: idInDatabase }, include: {
        applicant: { select: { email: true } },
        supplementRequests: { orderBy: { id: 'asc' } },
      },
    });
    if (!relational?.submittedToSchoolAt) return;
    const { application, staff } = await readIndividualRevisionRecords(tx, id, true);
    if (!application || !staff) return;
    if (!studentSupplementResponse && !application.lastUnitAmendment && !individualUnitWriteVersion(application) &&
      !canUseApplicationRevision(configured, {
        track: 'individual', seasonId: relational.seasonId, unitId: relational.schoolReviewUnitId,
      })) return;
    if (!actor.authenticated || actor.role === 'SCHOOL_OFFICER' && actor.unitId !== relational.schoolReviewUnitId) {
      throw ApiError.forbidden();
    }
    if (actor.role === 'STUDENT' && actor.id !== relational.applicantUserId) {
      const email = actor.email?.trim().toLowerCase();
      if (!email || email !== relational.applicant?.email?.toLowerCase() ||
        email !== (application.student?.email || application.applicantProfileSnapshot?.email)?.trim().toLowerCase()) {
        throw ApiError.forbidden();
      }
    }
    if (studentSupplementResponse && !['SCHOOL_PRELIMINARY', 'CITY_REVIEW'].includes(relational.currentReviewStage)) {
      throw ApiError.conflict('Hồ sơ đã chuyển sang giai đoạn khác, vui lòng tải lại.', 'SUPPLEMENT_STAGE_CHANGED');
    }
    const revision = submittedRevisionOf(application);
    if ((revision > 1 || application.lastUnitAmendment || expected !== undefined) && expected !== revision) {
      throw conflict();
    }
    return { id, actor, relational, application, staff, evidenceTargets: await readIndividualSupplementEvidenceTargets(tx, relational) };
  });
}

export async function commitIndividualUnitWrite(
  guard: IndividualUnitWrite,
  application: RevisionApplication,
  staff: RevisionApplication,
  options: { beginsReview?: boolean; normalized?: (tx: RevisionTx) => Promise<void> } = {},
) {
  const prisma = await dbManager.getClient();
  const committed = await prisma.$transaction(async (tx) => {
    const rowId = await lockIndividualRevisionRow(tx, guard.id);
    if (!rowId) throw conflict();
    const relational = await tx.individualApplication.findUnique({
      where: { id: rowId }, include: {
        supplementRequests: { orderBy: { id: 'asc' } },
      },
    });
    const current = await readIndividualRevisionRecords(tx, guard.id, true);
    if (!relational || relational.version !== guard.relational.version ||
      relational.schoolPreliminaryStatus !== guard.relational.schoolPreliminaryStatus ||
      relational.currentReviewStage !== guard.relational.currentReviewStage ||
      relational.schoolReviewUnitId !== guard.relational.schoolReviewUnitId ||
      !isDeepStrictEqual(relational.supplementRequests, guard.relational.supplementRequests) ||
      !isDeepStrictEqual(current.application, guard.application) || !isDeepStrictEqual(current.staff, guard.staff)) {
      throw conflict();
    }
    const startedAt = options.beginsReview ? application.revisionReviewStartedAt || new Date().toISOString() : undefined;
    const concludedAt = guard.application.unitAmendmentSchoolConcludedAt || (
      staff.currentReviewStage === 'SCHOOL' && (staff.workflowStatus === 'review_completed' ||
        ['preliminary_completed', 'recommended_forwarding', 'not_recommended'].includes(staff.schoolPreliminaryStatus))
        ? new Date().toISOString() : undefined);
    const version = individualUnitWriteVersion(guard.application) + 1;
    const nextApplication = {
      ...application, unitPortalWriteVersion: version,
      ...(startedAt && { revisionReviewStartedAt: startedAt }),
      ...(concludedAt && { unitAmendmentSchoolConcludedAt: concludedAt }),
    };
    const nextStaff = {
      ...staff, unitPortalWriteVersion: version, studentApplication: nextApplication,
      ...(startedAt && { revisionReviewStartedAt: startedAt }),
    };
    await options.normalized?.(tx);
    await writePortalApplicationRecord(tx, 'student_application', guard.id, nextApplication);
    await writePortalApplicationRecord(tx, 'staff_record', guard.id, nextStaff);
    return { application: nextApplication, staff: nextStaff };
  });
  cacheIndividualUnitWrite(guard.id, committed.application, committed.staff);
  return committed;
}
