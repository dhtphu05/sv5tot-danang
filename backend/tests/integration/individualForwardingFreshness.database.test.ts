import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { portalState } from '../../src/modules/domainPortal/domainPortal.state';
import { PrismaSchoolForwardingBatchRepository } from '../../src/modules/schoolReviews/prismaSchoolForwardingBatch.repository';
import { dbManager } from '../../src/shared/database/prismaClient';

const runOnLocalDatabase = process.env.RUN_INDIVIDUAL_FORWARDING_FRESHNESS_DB_TESTS === '1';

test('individual batch forwarding commits the latest official revision to both read models', {
  skip: !runOnLocalDatabase,
}, async () => {
  const databaseUrl = new URL(process.env.DATABASE_URL ?? '');
  assert.equal(databaseUrl.hostname, '127.0.0.1');
  assert.match(databaseUrl.pathname, /^\/sv5tot_[a-z_]*test_forwarding$/);
  assert.equal(process.env.DIRECT_URL, process.env.DATABASE_URL);
  assert.equal(databaseUrl.search, '');

  const db = await dbManager.getClient();
  const suffix = randomUUID();
  const seasonId = `forwarding-freshness-${suffix}`;
  const studentId = `forwarding-student-${suffix}`;
  const applicationId = `HS-${suffix}`;
  const applicationCode = `APP-2026-DN-${suffix}`;
  const batchId = `batch-${suffix}`;
  const unitId = 'unit-udn';
  const institutionId = 'inst-dut';
  const firstSubmittedAt = new Date('2026-12-08T08:00:00.000Z');
  const latestContent = [{ id: 'ethics', requirements: [{ declarations: [{ id: 'latest', value: 'Nội dung mới nhất' }] }] }];
  const application = {
    applicationId: applicationCode,
    status: 'under_review',
    reviewStage: 'SCHOOL',
    schoolPreliminaryStatus: 'recommended_forwarding',
    schoolReviewUnitId: unitId,
    submittedToSchoolAt: firstSubmittedAt.toISOString(),
    submittedRevision: 3,
    lastResubmittedAt: '2026-12-09T08:00:00.000Z',
    criteria: latestContent,
  };
  const staff = {
    applicationId: applicationCode,
    currentReviewStage: 'SCHOOL',
    schoolPreliminaryStatus: 'recommended_forwarding',
    schoolReviewUnitId: unitId,
    submittedRevision: 3,
    criteriaReview: [{ criterionId: 'ethics', status: 'reviewed', noteSummary: 'Đã xét tại đơn vị' }],
    workspaceState: { reviewStage: 'SCHOOL', criterionCompletedMap: { ethics: true } },
    studentApplication: application,
  };
  try {
    await db.awardSeason.create({ data: {
      id: seasonId, code: seasonId, name: 'Mùa kiểm thử chuyển hồ sơ',
      individualSubmissionStart: firstSubmittedAt, individualSubmissionEnd: firstSubmittedAt,
      collectiveSubmissionStart: firstSubmittedAt, collectiveSubmissionEnd: firstSubmittedAt,
      schoolForwardingDeadline: new Date(Date.now() + 86_400_000),
    } });
    await db.user.create({ data: {
      id: studentId, email: `${suffix}@example.test`, fullName: 'Sinh viên kiểm thử', institutionId,
    } });
    await db.individualApplication.create({ data: {
      id: applicationId, applicationCode, seasonId, applicantUserId: studentId, institutionId, schoolReviewUnitId: unitId,
      facultyName: 'Khoa kiểm thử', className: 'Lớp kiểm thử', academicYear: '2025–2026',
      studentCodeSnapshot: suffix, fullNameSnapshot: 'Sinh viên kiểm thử', currentReviewStage: 'SCHOOL_PRELIMINARY',
      schoolPreliminaryStatus: 'ELIGIBLE_FOR_CITY', submittedToSchoolAt: firstSubmittedAt,
    } });
    await db.schoolForwardingBatch.create({ data: {
      id: batchId, seasonId, schoolReviewUnitId: unitId, selectedApplicationIds: [applicationId], applicationCount: 1,
    } });
    await db.$executeRaw`
      INSERT INTO portal_persistent_records (collection, record_key, payload) VALUES
      ('student_application', ${applicationCode}, ${JSON.stringify(application)}::jsonb),
      ('staff_record', ${applicationCode}, ${JSON.stringify(staff)}::jsonb)
    `;
    const cachedDraft = { ...application, submittedRevision: 1, criteria: [] };
    portalState.studentApplications[applicationCode] = cachedDraft;
    portalState.individualStaffRecords.push({ ...staff, submittedRevision: 1, studentApplication: cachedDraft });

    const repo = new PrismaSchoolForwardingBatchRepository();
    const result = await repo.confirmBatchForwarding(batchId, unitId, seasonId, studentId);
    assert.equal(result.status, 'FORWARDED');
    const row = await db.individualApplication.findUniqueOrThrow({ where: { id: applicationId } });
    assert.equal(row.currentReviewStage, 'CITY_REVIEW');
    assert.equal(row.submittedToSchoolAt?.toISOString(), firstSubmittedAt.toISOString());
    const portalRows = await db.$queryRaw`
      SELECT collection, payload FROM portal_persistent_records WHERE record_key = ${applicationCode}
    ` as Array<{ collection: string; payload: typeof application & typeof staff }>;
    const cityApplication = portalRows.find(({ collection }) => collection === 'student_application')?.payload;
    const cityStaff = portalRows.find(({ collection }) => collection === 'staff_record')?.payload;
    assert.equal(cityApplication?.reviewStage, 'CITY');
    assert.deepEqual(cityApplication?.criteria, latestContent);
    assert.equal(cityApplication?.submittedRevision, 3);
    assert.equal(cityApplication?.submittedToSchoolAt, firstSubmittedAt.toISOString());
    assert.equal(cityStaff?.currentReviewStage, 'CITY');
    assert.equal(cityStaff?.criteriaReview[0]?.status, 'not_reviewed');
    assert.equal(cityStaff?.studentApplication.reviewStage, 'CITY');
    assert.deepEqual(cityStaff?.studentApplication.criteria, latestContent);
    assert.deepEqual(portalState.studentApplications[applicationCode]?.criteria, latestContent);
  } finally {
    delete portalState.studentApplications[applicationCode];
    portalState.individualStaffRecords = portalState.individualStaffRecords.filter((record) => record.applicationId !== applicationCode);
    await db.$executeRaw`DELETE FROM portal_persistent_records WHERE record_key = ${applicationCode}`;
    await db.individualApplication.deleteMany({ where: { id: applicationId } });
    await db.schoolForwardingBatch.deleteMany({ where: { id: batchId } });
    await db.user.deleteMany({ where: { id: studentId } });
    await db.awardSeason.deleteMany({ where: { id: seasonId } });
    await db.$disconnect();
  }
});
