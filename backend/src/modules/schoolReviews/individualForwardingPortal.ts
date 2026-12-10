import type { RevisionApplication, RevisionTx } from '../applicationRevisions/revisionTypes';
import type { SchoolForwardingBatchDto } from './schoolForwardingBatch.types';

interface PortalRecord {
  collection: 'student_application' | 'staff_record';
  record_key: string;
  payload: RevisionApplication;
}

export function forwardIndividualPortalApplication(app: RevisionApplication): RevisionApplication {
  return {
    ...app,
    reviewStage: 'CITY',
    schoolPreliminaryStatus: 'forwarded_to_city',
    schoolRecommendation: 'recommended',
    status: 'under_review',
  };
}

export function forwardIndividualPortalStaffRecord(
  record: RevisionApplication,
  batch: SchoolForwardingBatchDto,
  userId: string,
  forwardedAt: Date,
  studentApplication?: RevisionApplication
): RevisionApplication {
  const nowIso = forwardedAt.toISOString();
  const existingSummary = record.schoolReviewSummary;
  return {
    ...record,
    currentReviewStage: 'CITY',
    schoolPreliminaryStatus: 'forwarded_to_city',
    schoolRecommendation: 'recommended',
    workflowStatus: 'unassigned',
    assignment: null,
    reviewedCriteriaCount: 0,
    criteriaReview: Array.isArray(record.criteriaReview)
      ? record.criteriaReview.map((criterion: RevisionApplication) => ({
          ...criterion, status: 'not_reviewed', noteSummary: undefined,
        }))
      : record.criteriaReview,
    workspaceState: record.workspaceState ? {
      ...record.workspaceState,
      reviewStage: 'CITY',
      currentReviewStage: 'CITY',
      schoolPreliminaryStatus: 'forwarded_to_city',
      schoolRecommendation: 'recommended',
      workflowStatus: 'unassigned',
      assignedOfficer: null,
      hasStartedReview: false,
      isReviewCompleted: false,
      completedAt: undefined,
      criterionCompletedMap: {},
      criterionConclusions: {},
      scopeRecords: {},
      overallReadinessStatus: 'pending_review',
    } : record.workspaceState,
    schoolReviewSummary: {
      ...existingSummary,
      isForwardedToCity: true,
      recommendation: 'recommended',
      forwardedAt: nowIso,
      forwardedBy: userId,
      forwardedByName: batch.submittedByName || existingSummary?.forwardedByName,
      decisionDocumentMetadata: batch.decisionFileId ? {
        fileId: batch.decisionFileId,
        fileName: batch.decisionFileName || 'van_ban_de_nghi.pdf',
        fileSize: batch.decisionFileSize || 0,
        fileUrl: batch.decisionFileUrl,
        decisionNumber: batch.decisionNumber,
        decisionTitle: batch.decisionTitle,
        decisionDate: batch.decisionDate,
        signedByName: batch.signedByName,
        signedByTitle: batch.signedByTitle,
      } : existingSummary?.decisionDocumentMetadata,
    },
    studentApplication: studentApplication || record.studentApplication,
    latestOperationalNote: `Đơn vị xét sơ tuyển đã chính thức chuyển hồ sơ lên cấp Thành phố Đà Nẵng (${batch.decisionFileName || batch.decisionNumber || 'Đợt chính thức'})`,
    updatedAt: nowIso,
    updatedSortKey: forwardedAt.getTime(),
  };
}

export async function persistIndividualPortalHandoff(
  tx: RevisionTx,
  batch: SchoolForwardingBatchDto,
  userId: string,
  forwardedAt: Date
) {
  const rows = await tx.$queryRawUnsafe(
    `SELECT record."collection", record."record_key", record."payload"
       FROM "portal_persistent_records" record
       JOIN "IndividualApplication" application ON application."applicationCode" = record."record_key"
      WHERE application."forwardingBatchId" = $1 AND record."collection" IN ('student_application', 'staff_record')
      ORDER BY record."record_key", record."collection" FOR UPDATE OF record`,
    batch.id
  ) as PortalRecord[];
  const applications = new Map(rows.filter(({ collection }) => collection === 'student_application')
    .map(({ record_key, payload }) => [record_key, forwardIndividualPortalApplication(payload)]));
  const staff = new Map(rows.filter(({ collection }) => collection === 'staff_record')
    .map(({ record_key, payload }) => [
      record_key, forwardIndividualPortalStaffRecord(payload, batch, userId, forwardedAt, applications.get(record_key)),
    ]));
  if (rows.length) {
    const updated = rows.map((row) => ({
      ...row,
      payload: (row.collection === 'student_application' ? applications : staff).get(row.record_key),
    }));
    await tx.$executeRawUnsafe(
      `UPDATE "portal_persistent_records" record SET "payload" = next."payload", "updated_at" = NOW()
         FROM jsonb_to_recordset($1::jsonb) AS next("collection" text, "record_key" text, "payload" jsonb)
        WHERE record."collection" = next."collection" AND record."record_key" = next."record_key"`,
      JSON.stringify(updated)
    );
  }
  return { applications, staff };
}
