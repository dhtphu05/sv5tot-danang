import { isDeepStrictEqual } from 'node:util';
import { ApiError } from '../../shared/errors/apiError';
import { dbManager } from '../../shared/database/prismaClient';
import { isNeonDbSyncEnabled } from '../domainPortal/domainPortal.dbSync';
import { portalState } from '../domainPortal/domainPortal.state';
import {
  lockIndividualRevisionRow, readIndividualRevisionRecords, writePortalApplicationRecord,
} from '../applicationRevisions/individualRevisionAdapter';
import { canUseApplicationRevision } from '../applicationRevisions/revisionPolicy';
import { findSchoolCityWindow, readSchoolCityWindows } from '../schoolCityExplanations/policy';
import { findSchoolCityTarget } from '../schoolCityExplanations/targets';
import { submittedRevisionOf, type RevisionActor, type RevisionApplication, type RevisionTx } from '../applicationRevisions/revisionTypes';

export type IndividualUnitWrite = {
  id: string;
  relational: RevisionApplication;
  application: RevisionApplication;
  staff: RevisionApplication;
  actor: RevisionActor;
  evidenceTargets: Map<string, string>;
  cityExplanationReview?: boolean;
  initialCityWorkspace?: boolean;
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
  options?: { studentSupplementResponse?: boolean; cityExplanationReview?: 'grading' | 'decision' },
): Promise<IndividualUnitWrite | undefined> {
  if (!isNeonDbSyncEnabled()) return;
  const cityWindows = options?.cityExplanationReview && ['CITY_OFFICER', 'CITY_MANAGER', 'CITY_COMMITTEE', 'ADMIN'].includes(actor.role)
    ? readSchoolCityWindows().filter((window) => window.track === 'INDIVIDUAL') : [];
  const supportsUnitWrite = ['SCHOOL_OFFICER', 'ADMIN', 'STUDENT'].includes(actor.role);
  if (!supportsUnitWrite && !cityWindows.length) return;
  const configured = process.env.UNIT_AMENDMENTS_ALLOWLIST;
  const studentSupplementResponse = options?.studentSupplementResponse && actor.role === 'STUDENT';
  const cached = portalState.studentApplications[id];
  if (!cityWindows.length && !studentSupplementResponse && !configured?.includes('individual:') &&
      !cached?.lastUnitAmendment && !individualUnitWriteVersion(cached ?? {})) return;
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
    const cityTarget = cityWindows.length ? await findSchoolCityTarget(tx, 'INDIVIDUAL', id) : null;
    const cityWindow = cityTarget && findSchoolCityWindow(cityWindows, cityTarget.season, 'INDIVIDUAL', cityTarget.unitId);
    const cityExplanationReview = cityWindow && new Date() >= cityWindow.opensAt;
    if (!cityExplanationReview && !supportsUnitWrite) return;
    if (cityExplanationReview && options?.cityExplanationReview === 'grading' && !cityTarget?.isCityReview) {
      throw ApiError.conflict('Hồ sơ đã kết thúc thẩm định. Vui lòng tải lại trước khi tiếp tục.', 'CITY_REVIEW_CLOSED');
    }
    const { application, staff: savedStaff } = await readIndividualRevisionRecords(tx, id, true);
    // Older dossiers can have a submitted application before any staff workspace has been saved.
    const initialCityWorkspace = !savedStaff && cityExplanationReview && options?.cityExplanationReview === 'grading';
    const staff = initialCityWorkspace
      ? portalState.individualStaffRecords.find((record) => record.applicationId === id && record.currentReviewStage === 'CITY')
      : savedStaff;
    if (!application || !staff) {
      if (cityExplanationReview) throw conflict();
      return;
    }
    if (!cityExplanationReview && !studentSupplementResponse && !application.lastUnitAmendment && !individualUnitWriteVersion(application) &&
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
    return {
      id, actor, relational, application, staff,
      evidenceTargets: cityExplanationReview ? new Map<string, string>() : await readIndividualSupplementEvidenceTargets(tx, relational),
      ...(cityExplanationReview && { cityExplanationReview: true }),
      ...(initialCityWorkspace && { initialCityWorkspace: true }),
    };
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
      !isDeepStrictEqual(current.application, guard.application) || !isDeepStrictEqual(current.staff, guard.initialCityWorkspace ? undefined : guard.staff)) {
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
    if (guard.initialCityWorkspace) {
      const inserted = await tx.$executeRaw`INSERT INTO portal_persistent_records (collection, record_key, payload)
        VALUES ('staff_record', ${guard.id}, ${JSON.stringify(nextStaff)}::jsonb)
        ON CONFLICT (collection, record_key) DO NOTHING`;
      if (inserted !== 1) throw conflict();
    } else {
      await writePortalApplicationRecord(tx, 'staff_record', guard.id, nextStaff);
    }
    return { application: nextApplication, staff: nextStaff };
  });
  cacheIndividualUnitWrite(guard.id, committed.application, committed.staff);
  return committed;
}
