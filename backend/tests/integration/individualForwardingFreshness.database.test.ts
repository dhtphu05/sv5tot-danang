import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { AuthenticatedActor } from '../../src/modules/authorization/authorization.types';
import { portalState } from '../../src/modules/domainPortal/domainPortal.state';
import { PrismaSchoolForwardingBatchRepository } from '../../src/modules/schoolReviews/prismaSchoolForwardingBatch.repository';
import { SchoolForwardingBatchService } from '../../src/modules/schoolReviews/schoolForwardingBatch.service';
import { dbManager } from '../../src/shared/database/prismaClient';

const runOnLocalDatabase = process.env.RUN_INDIVIDUAL_FORWARDING_FRESHNESS_DB_TESTS === '1';

function assertIsolatedDatabase() {
  const databaseUrl = new URL(process.env.DATABASE_URL ?? '');
  assert.equal(databaseUrl.hostname, '127.0.0.1');
  assert.match(databaseUrl.pathname, /^\/sv5tot_[a-z_]*test_forwarding$/);
  assert.equal(process.env.DIRECT_URL, process.env.DATABASE_URL);
  assert.equal(databaseUrl.search, '');
}

test('individual batch forwarding commits the latest official revision to both read models', {
  skip: !runOnLocalDatabase,
}, async () => {
  assertIsolatedDatabase();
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

test('an 18-dossier individual draft forwards one stored copy of its legacy inline PDF', {
  skip: !runOnLocalDatabase,
}, async () => {
  assertIsolatedDatabase();
  const db = await dbManager.getClient();
  const suffix = randomUUID();
  const seasonId = `forwarding-pdf-${suffix}`;
  const batchId = `batch-${suffix}`;
  const unitId = 'unit-udn';
  const institutionId = 'inst-dut';
  const submittedAt = new Date(Date.now() - 86_400_000);
  const actor: AuthenticatedActor = {
    userId: `officer-${suffix}`,
    email: `officer-${suffix}@example.test`,
    fullName: 'Cán bộ kiểm thử',
    roles: ['SCHOOL_OFFICER'],
    activeRole: 'SCHOOL_OFFICER',
    institutionId,
    schoolReviewUnitId: unitId,
    sessionId: suffix,
  };
  const city: AuthenticatedActor = { ...actor, roles: ['CITY_MANAGER'], activeRole: 'CITY_MANAGER' };
  const service = new SchoolForwardingBatchService(new PrismaSchoolForwardingBatchRepository());
  const applications = Array.from({ length: 18 }, (_, index) => ({
    id: `HS-${suffix}-${index}`,
    applicationCode: `APP-2026-DN-${suffix}-${index}`,
    applicantUserId: `applicant-${suffix}-${index}`,
    studentCodeSnapshot: `${suffix}-${index}`,
  }));
  const codes = applications.map(({ applicationCode }) => applicationCode);
  const pdf = Buffer.concat([Buffer.from('%PDF-1.4\n'), randomBytes(1_298_880), Buffer.from('\n%%EOF')]);
  const documentUrl = `/api/v2/school-forwarding-batch/decision-document/${batchId}`;
  const confirm = { seasonId, idempotencyKey: suffix };

  try {
    await db.awardSeason.create({ data: {
      id: seasonId, code: seasonId, name: 'Mùa kiểm thử PDF chuyển hồ sơ',
      individualSubmissionStart: submittedAt, individualSubmissionEnd: submittedAt,
      collectiveSubmissionStart: submittedAt, collectiveSubmissionEnd: submittedAt,
      schoolForwardingDeadline: new Date(Date.now() + 86_400_000),
    } });
    await db.user.createMany({ data: applications.map(({ applicantUserId }) => ({
      id: applicantUserId, email: `${applicantUserId}@example.test`, fullName: 'Sinh viên kiểm thử', institutionId,
    })) });
    await db.individualApplication.createMany({ data: applications.map((application) => ({
      ...application, seasonId, institutionId, schoolReviewUnitId: unitId,
      facultyName: 'Khoa kiểm thử', className: 'Lớp kiểm thử', academicYear: '2025–2026',
      fullNameSnapshot: 'Sinh viên kiểm thử', currentReviewStage: 'SCHOOL_PRELIMINARY',
      schoolPreliminaryStatus: 'ELIGIBLE_FOR_CITY', submittedToSchoolAt: submittedAt,
    })) });
    await db.schoolForwardingBatch.create({ data: {
      id: batchId, seasonId, schoolReviewUnitId: unitId, selectedApplicationIds: codes, applicationCount: codes.length,
      decisionFileId: `legacy-pdf-${suffix}`, decisionFileName: 'quyet-dinh.pdf', decisionFileSize: pdf.length,
      decisionFileUrl: `data:application/pdf;base64,${pdf.toString('base64')}`,
    } });
    await db.$executeRaw`
      INSERT INTO portal_persistent_records (collection, record_key, payload)
      SELECT 'student_application', code, jsonb_build_object('applicationId', code, 'reviewStage', 'SCHOOL')
        FROM unnest(${codes}::text[]) AS code
      UNION ALL
      SELECT 'staff_record', code, jsonb_build_object('applicationId', code, 'currentReviewStage', 'SCHOOL')
        FROM unnest(${codes}::text[]) AS code
    `;

    const results = await Promise.all([
      service.confirmBatchForwarding(actor, confirm),
      service.confirmBatchForwarding(actor, confirm),
    ]);
    const forwarded = results.find((result) => !result.isDuplicateCallIdempotent);
    const duplicate = results.find((result) => result.isDuplicateCallIdempotent);
    assert.ok(forwarded);
    assert.ok(duplicate);
    assert.equal(forwarded.forwardedCount, codes.length);
    assert.deepEqual(forwarded.forwardedApplicationIds, codes);
    assert.equal(duplicate.batchId, forwarded.batchId);
    assert.equal(duplicate.forwardedAt, forwarded.forwardedAt);
    const batch = await db.schoolForwardingBatch.findUniqueOrThrow({ where: { id: batchId } });
    assert.ok(batch.decisionFileUrl === documentUrl, 'the batch must reference its PDF rather than store a data URL');
    assert.equal(await db.schoolForwardingBatchDecisionFile.count({ where: { batchId } }), 1);
    assert.deepEqual((await service.readDecisionDocument(city, batchId)).content, pdf);
    await assert.rejects(service.readDecisionDocument({ ...actor, schoolReviewUnitId: 'unit-donga' }, batchId), {
      status: 404,
    });

    const retry = await service.confirmBatchForwarding(actor, confirm);
    assert.equal(retry.isDuplicateCallIdempotent, true);
    assert.equal(retry.forwardedAt, forwarded.forwardedAt);
    assert.equal(await db.individualApplication.count({
      where: { seasonId, forwardingBatchId: batchId, currentReviewStage: 'CITY_REVIEW' },
    }), codes.length);
    const portalRows = await db.$queryRaw`
      SELECT collection,
             coalesce(payload->>'currentReviewStage', payload->>'reviewStage') AS stage,
             payload#>>'{schoolReviewSummary,decisionDocumentMetadata,fileUrl}' AS document_url
        FROM portal_persistent_records WHERE record_key = ANY(${codes}::text[])
    `;
    const projections = portalRows as { collection: string; stage: string; document_url: string | null }[];
    assert.equal(projections.length, codes.length * 2);
    assert.ok(projections.every(({ stage }) => stage === 'CITY'));
    const staffRows = projections.filter(({ collection }) => collection === 'staff_record');
    assert.equal(staffRows.length, codes.length);
    assert.ok(staffRows.every(({ document_url }) => document_url === documentUrl));
  } finally {
    codes.forEach((code) => { delete portalState.studentApplications[code]; });
    portalState.individualStaffRecords = portalState.individualStaffRecords.filter((record) => !codes.includes(record.applicationId));
    await db.$executeRaw`DELETE FROM portal_persistent_records WHERE record_key = ANY(${codes}::text[])`;
    await db.individualApplication.deleteMany({ where: { seasonId } });
    await db.schoolForwardingBatch.deleteMany({ where: { id: batchId } });
    await db.user.deleteMany({ where: { id: { in: applications.map(({ applicantUserId }) => applicantUserId) } } });
    await db.awardSeason.deleteMany({ where: { id: seasonId } });
    await db.$disconnect();
  }
});

test('an individual draft preserves its uploaded PDF across reloads and enforces access rights', {
  skip: !runOnLocalDatabase,
}, async () => {
  assertIsolatedDatabase();
  const db = await dbManager.getClient();
  const suffix = randomUUID();
  const seasonId = `forwarding-upload-${suffix}`;
  const actor: AuthenticatedActor = {
    userId: `officer-${suffix}`,
    email: `officer-${suffix}@example.test`,
    fullName: 'Cán bộ kiểm thử',
    roles: ['SCHOOL_OFFICER'],
    activeRole: 'SCHOOL_OFFICER',
    institutionId: 'inst-dut',
    schoolReviewUnitId: 'unit-udn',
    sessionId: suffix,
  };
  const city: AuthenticatedActor = { ...actor, roles: ['CITY_MANAGER'], activeRole: 'CITY_MANAGER' };
  const service = new SchoolForwardingBatchService(new PrismaSchoolForwardingBatchRepository());
  const now = new Date();
  const pdf = Buffer.from('%PDF-1.4\n%%EOF');
  const upload = {
    seasonId, fileId: `upload-${suffix}`, fileName: 'quyet-dinh.pdf', fileSize: pdf.length,
    fileBase64: pdf.toString('base64'),
  };

  try {
    await db.awardSeason.create({ data: {
      id: seasonId, code: seasonId, name: 'Mùa kiểm thử đính kèm PDF',
      individualSubmissionStart: now, individualSubmissionEnd: now,
      collectiveSubmissionStart: now, collectiveSubmissionEnd: now,
      schoolForwardingDeadline: new Date(Date.now() + 86_400_000),
    } });
    await service.saveBatchDraft(actor, { seasonId, selectedApplicationIds: [] });
    await assert.rejects(service.attachDecisionDocument(actor, {
      ...upload, fileBase64: Buffer.alloc(pdf.length).toString('base64'),
    }), { code: 'INVALID_DOCUMENT_FORMAT' });
    await assert.rejects(service.attachDecisionDocument(actor, { ...upload, fileSize: pdf.length + 1 }), {
      code: 'INVALID_DOCUMENT_SIZE',
    });
    const attached = await service.attachDecisionDocument(actor, upload);
    const url = `/api/v2/school-forwarding-batch/decision-document/${attached.id}`;
    assert.equal(attached.decisionFileUrl, url);
    assert.equal(await db.schoolForwardingBatchDecisionFile.count({ where: { batchId: attached.id } }), 1);

    const reloadedService = new SchoolForwardingBatchService(new PrismaSchoolForwardingBatchRepository());
    const reloaded = await reloadedService.getBatch(actor, seasonId);
    assert.ok(reloaded?.decisionFileId);
    assert.equal(reloaded.decisionFileUrl, url);
    assert.deepEqual(await reloadedService.readDecisionDocument(actor, attached.id), { fileName: upload.fileName, content: pdf });
    await assert.rejects(reloadedService.readDecisionDocument({ ...actor, schoolReviewUnitId: 'unit-donga' }, attached.id), {
      status: 404,
    });
    await assert.rejects(reloadedService.readDecisionDocument(city, attached.id), { status: 404 });
    await assert.rejects(reloadedService.attachDecisionDocument(actor, {
      seasonId, fileId: 'unread-upload', fileName: 'missing.pdf', fileSize: pdf.length, fileUrl: 'blob:preview-only',
    }), { code: 'DECISION_FILE_REQUIRED' });
    await assert.rejects(reloadedService.attachDecisionDocument(actor, {
      seasonId, fileId: reloaded.decisionFileId, fileName: upload.fileName, fileSize: upload.fileSize,
      fileUrl: '/api/v2/school-forwarding-batch/decision-document/another-batch',
    }), { code: 'DECISION_FILE_REQUIRED' });
    const reattached = await reloadedService.attachDecisionDocument(actor, {
      seasonId, fileId: reloaded.decisionFileId, fileName: upload.fileName, fileSize: upload.fileSize, fileUrl: url,
    });
    assert.equal(reattached.decisionFileId, reloaded.decisionFileId);
    assert.equal(reattached.decisionFileUrl, url);
    assert.deepEqual((await reloadedService.readDecisionDocument(actor, attached.id)).content, pdf);
    assert.equal(await db.schoolForwardingBatchDecisionFile.count({ where: { batchId: attached.id } }), 1);
  } finally {
    await db.schoolForwardingBatch.deleteMany({ where: { seasonId } });
    await db.awardSeason.deleteMany({ where: { id: seasonId } });
    await db.$disconnect();
  }
});
