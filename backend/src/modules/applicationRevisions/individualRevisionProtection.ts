import { ApiError } from '../../shared/errors/apiError';
import { dbManager } from '../../shared/database/prismaClient';
import { isNeonDbSyncEnabled } from '../domainPortal/domainPortal.dbSync';
import { portalState, resolveSessionActor } from '../domainPortal/domainPortal.state';
import {
  isIndividualPendingRevision,
  lockIndividualRevisionRow,
  readIndividualRevisionRecords,
} from './individualRevisionAdapter';
import { isApplicationRevisionEnabled } from './revisionPolicy';
import { submittedRevisionOf, type RevisionApplication, type RevisionTx } from './revisionTypes';
import { rememberIndividualRevisionSeason } from './individualRevisionStatus';
import { individualUnitWriteVersion } from '../unitAmendments/individualUnitAmendmentWrites';

function copyAuthoritativeRevision(
  id: string,
  application?: RevisionApplication,
  staff?: RevisionApplication
): void {
  const current = portalState.studentApplications[id];
  if (!application || submittedRevisionOf(application) < submittedRevisionOf(current ?? {}) ||
    submittedRevisionOf(application) === submittedRevisionOf(current ?? {}) &&
    individualUnitWriteVersion(application) <= individualUnitWriteVersion(current ?? {})) return;
  portalState.studentApplications[id] = application;
  const idx = portalState.individualStaffRecords.findIndex((record) => record.applicationId === id);
  if (staff) {
    if (idx < 0) portalState.individualStaffRecords.push(staff);
    else portalState.individualStaffRecords[idx] = staff;
  }
}

export async function refreshIndividualSubmittedRevision(id: string): Promise<void> {
  if (!isNeonDbSyncEnabled()) return;
  const prisma = await dbManager.getClient();
  if (!prisma) return;
  const { application, staff } = await readIndividualRevisionRecords(prisma, id);
  if (application && (process.env.APPLICATION_REVISIONS_ALLOWLIST?.trim() || process.env.UNIT_AMENDMENTS_ALLOWLIST?.trim())) {
    const normalized = await prisma.individualApplication.findUnique({
      where: { applicationCode: id },
      select: { seasonId: true },
    });
    if (normalized) rememberIndividualRevisionSeason(id, normalized.seasonId);
  }
  copyAuthoritativeRevision(id, application, staff);
}

export async function refreshIndividualSubmittedRevisions(): Promise<void> {
  if (!isNeonDbSyncEnabled()) return;
  const prisma = await dbManager.getClient();
  if (!prisma) return;
  const [schema] = await prisma.$queryRawUnsafe(
    "SELECT to_regclass('application_revision_history') IS NOT NULL AS available"
  ) as Array<{ available: boolean }>;
  if (!schema?.available) return;
  const rows = await prisma.$queryRawUnsafe(
    `SELECT record."record_key", record."collection", record."payload"
       FROM (SELECT DISTINCT application_id FROM application_revision_history
             WHERE track = 'individual' AND version > 1) published
       JOIN "portal_persistent_records" record ON record."record_key" = published.application_id
       WHERE record."collection" IN ('student_application', 'staff_record')`
  ) as Array<{ record_key: string; collection: string; payload: RevisionApplication }>;
  const staff = new Map(rows.filter((row) => row.collection === 'staff_record')
    .map(({ record_key, payload }) => [record_key, payload]));
  for (const row of rows) {
    if (row.collection === 'student_application') {
      copyAuthoritativeRevision(row.record_key, row.payload, staff.get(row.record_key));
    }
  }
}

export async function protectIndividualSchoolReview(
  id: string,
  actor: ReturnType<typeof resolveSessionActor>,
  expected: unknown,
  beginsReview: boolean
): Promise<void> {
  if (!isNeonDbSyncEnabled() || (actor.role !== 'SCHOOL_OFFICER' && actor.role !== 'ADMIN')) return;
  const prisma = await dbManager.getClient();
  if (!prisma) return;
  const result = await prisma.$transaction(async (tx) => {
    const rowId = await lockIndividualRevisionRow(tx, id);
    if (!rowId) return;
    const relational = await tx.individualApplication.findUnique({ where: { id: rowId } });
    if (!relational) return;
    const records = await readIndividualRevisionRecords(tx, id, true);
    const { application, staff } = records;
    if (!application || !staff) return;
    const revision = submittedRevisionOf(application);
    const configured = isApplicationRevisionEnabled('individual', relational.seasonId, relational.schoolReviewUnitId);
    if (!configured && revision === 1) return;
    if (actor.role === 'SCHOOL_OFFICER' && actor.unitId !== relational.schoolReviewUnitId) {
      throw ApiError.forbidden('Hồ sơ thuộc đơn vị xét sơ tuyển khác.');
    }
    if ((revision > 1 || expected !== undefined) && expected !== revision) {
      throw ApiError.conflict(
        'Hồ sơ có bản cập nhật mới. Vui lòng tải lại trước khi xét duyệt.',
        'APPLICATION_REVISION_CONFLICT'
      );
    }
    if (configured && beginsReview && isIndividualPendingRevision(application, staff, relational)) {
      const startedAt = new Date().toISOString();
      await tx.$executeRawUnsafe(
        `UPDATE "portal_persistent_records"
           SET "payload" = jsonb_set("payload", '{revisionReviewStartedAt}', to_jsonb($2::text)), "updated_at" = NOW()
         WHERE "record_key" = $1 AND "collection" IN ('student_application', 'staff_record')`,
        id, startedAt
      );
      application.revisionReviewStartedAt = startedAt;
      staff.revisionReviewStartedAt = startedAt;
    }
    return records;
  });
  if (!result) return;
  copyAuthoritativeRevision(id, result.application, result.staff);
  const app = portalState.studentApplications[id];
  const staff = portalState.individualStaffRecords.find((record) => record.applicationId === id);
  if (app && result.application?.revisionReviewStartedAt) app.revisionReviewStartedAt = result.application.revisionReviewStartedAt;
  if (staff && result.staff?.revisionReviewStartedAt) staff.revisionReviewStartedAt = result.staff.revisionReviewStartedAt;
}

// Normalized review writes hold the same row lock as a resubmission until their own transaction commits.
export async function lockIndividualRelationalReview(
  tx: RevisionTx,
  id: string,
  expected?: number
): Promise<string> {
  const [row] = await tx.$queryRawUnsafe(
    `SELECT "id", "applicationCode" FROM "IndividualApplication"
       WHERE "id" = $1 OR "applicationCode" = $1 ORDER BY ("id" = $1) DESC LIMIT 1 FOR UPDATE`,
    id
  ) as Array<{ id: string; applicationCode: string }>;
  if (!row) throw ApiError.notFound('Hồ sơ xét duyệt.');
  const [schema] = await tx.$queryRawUnsafe(
    "SELECT to_regclass('portal_persistent_records') IS NOT NULL AS available"
  ) as Array<{ available: boolean }>;
  if (schema?.available) {
    const { application } = await readIndividualRevisionRecords(tx, row.applicationCode);
    const revision = submittedRevisionOf(application ?? {});
    if ((revision > 1 || expected !== undefined) && expected !== revision) {
      throw ApiError.conflict(
        'Hồ sơ có bản cập nhật mới. Vui lòng tải lại trước khi xét duyệt.',
        'APPLICATION_REVISION_CONFLICT'
      );
    }
  }
  return row.id;
}
