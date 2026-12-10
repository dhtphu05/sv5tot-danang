import { dbManager } from '../../shared/database/prismaClient';
import { ApiError } from '../../shared/errors/apiError';
import { readIndividualRevisionRecords } from '../applicationRevisions/individualRevisionAdapter';
import type { RevisionActor, RevisionApplication, RevisionTx } from '../applicationRevisions/revisionTypes';
import { isNeonDbSyncEnabled, lockIndividualPortalWrite, syncStudentApplicationToRelationalTables } from './domainPortal.dbSync';
import { canCityOfficerReadIndividualApplication, createStaffRecordFromStudentApplication } from './domainPortal.individual.sync';

async function requireIndividualPortalOwner(
  db: RevisionTx,
  id: string,
  studentCode: string,
  actor: RevisionActor,
) {
  if (!actor.authenticated) throw ApiError.unauthorized();
  const [dossier, owner] = await Promise.all([
    db.individualApplication.findUnique({ where: { applicationCode: id } }),
    db.user.findFirst({
      where: { studentCode, status: 'ACTIVE', OR: [{ id: actor.id }, { email: actor.email.trim().toLowerCase() }] },
      select: { id: true, email: true },
    }),
  ]);
  const portalStudentCode = /^APP-\d{4}-DN-(.+)$/.exec(id)?.[1];
  if (!owner || (portalStudentCode && portalStudentCode !== studentCode) ||
      (dossier ? dossier.applicantUserId !== owner.id : !portalStudentCode)) {
    throw ApiError.forbidden('Bạn chỉ có thể thao tác trên hồ sơ của chính mình.');
  }
  return { dossier, owner };
}

export async function assertIndividualPortalOwner(id: string, studentCode: string, actor: RevisionActor): Promise<void> {
  if (!isNeonDbSyncEnabled()) return;
  await requireIndividualPortalOwner(await dbManager.getClient(), id, studentCode, actor);
}

export async function persistFirstIndividualSubmission(
  id: string,
  candidate: RevisionApplication,
  existing: RevisionApplication | undefined,
  existingStaff: RevisionApplication | null,
  actor: RevisionActor,
) {
  const submittedAt = new Date();
  const publish = (base: RevisionApplication) => {
    const application: RevisionApplication = {
      ...base,
      status: 'under_review',
      reviewStage: 'SCHOOL',
      schoolPreliminaryStatus: 'pending_intake',
      submittedRevision: 1,
      submittedAt: submittedAt.toLocaleDateString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' }),
      submittedToSchoolAt: submittedAt.toISOString(),
    };
    const staff = {
      ...createStaffRecordFromStudentApplication(application, null, { markSubmitted: true }),
      submittedRevision: 1,
    };
    return { application, staff, created: true, submittedAt };
  };

  if (!isNeonDbSyncEnabled()) {
    if (existing && canCityOfficerReadIndividualApplication(existing, existingStaff ?? undefined)) {
      return { application: existing, staff: existingStaff, created: false, submittedAt };
    }
    return publish(candidate);
  }
  if (!actor.authenticated) throw ApiError.unauthorized();

  const prisma = await dbManager.getClient();
  return prisma.$transaction(async (tx) => {
    await lockIndividualPortalWrite(tx, id);
    const studentCode = String(candidate.student?.studentId ?? '').trim();
    const { dossier, owner } = await requireIndividualPortalOwner(tx, id, studentCode, actor);
    const current = await readIndividualRevisionRecords(tx, id, true);
    if (dossier?.submittedToSchoolAt) {
      const application = current.application ?? existing;
      if (!application) throw ApiError.conflict('Vui lòng tải lại hồ sơ đã nộp.', 'APPLICATION_REVISION_CONFLICT');
      return { application, staff: current.staff, created: false, submittedAt: dossier.submittedToSchoolAt };
    }

    const result = publish({
      ...candidate,
      student: { ...candidate.student, studentId: studentCode, email: owner.email },
      applicantProfileSnapshot: { ...candidate.applicantProfileSnapshot, email: owner.email },
    });
    await syncStudentApplicationToRelationalTables(tx, result.application, { at: submittedAt, ownerId: owner.id, staff: result.staff });
    await tx.$executeRaw`
      INSERT INTO "portal_persistent_records" ("collection", "record_key", "payload")
      VALUES ('student_application', ${id}, ${JSON.stringify(result.application)}::jsonb),
             ('staff_record', ${id}, ${JSON.stringify(result.staff)}::jsonb)
      ON CONFLICT ("collection", "record_key") DO UPDATE
      SET "payload" = EXCLUDED."payload", "updated_at" = NOW()
    `;
    return result;
  }, { timeout: 20_000 });
}
