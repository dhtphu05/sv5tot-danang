import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { once } from 'node:events';
import express from 'express';
import jwt from 'jsonwebtoken';
import { getEnvironment } from '../../src/config/environment';
import { errorHandlerMiddleware } from '../../src/shared/errors/errorHandler';
import { registerIndividualReviewPortalRoutes } from '../../src/modules/domainPortal/domainPortal.individual.review.routes';
import { portalState } from '../../src/modules/domainPortal/domainPortal.state';
import { PrismaCityWorkflowRepository } from '../../src/modules/cityWorkflow/prismaCityWorkflow.repository';
import { PrismaCommitteeRepository } from '../../src/modules/committee/prismaCommittee.repository';
import { persistPortalProgramApplication } from '../../src/modules/domainPortal/programSchoolReview.store';
import { PrismaEvidenceRepository } from '../../src/modules/evidence/prismaEvidence.repository';
import { PrismaSchoolReviewRepository } from '../../src/modules/schoolReviews/prismaSchoolReview.repository';
import { assertLegacyCitySupplementAllowed, assertSchoolCityExplanationsComplete } from '../../src/modules/schoolCityExplanations/guards';
import { createProgramSchoolReview } from '../../src/modules/schoolReviews/programSchoolReview.policy';
import { dbManager } from '../../src/shared/database/prismaClient';

// The test runner uses an in-memory portal by default. Enable the PostgreSQL route
// only within the fixture, after checking the database is local and isolated.
async function withPostgresPortal(run: () => Promise<void>) {
  const keys = ['NODE_ENV', 'NODE_TEST_CONTEXT', 'npm_lifecycle_event'];
  const saved = new Map(keys.map((key) => [key, process.env[key]]));
  for (const key of keys) delete process.env[key];
  process.env.NODE_ENV = 'development';
  try {
    await run();
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

async function assertPortalGradeAllowed(id: string, unitId: string) {
  const db = await dbManager.getClient();
  const dossier = {
    id, applicationId: id, submittedRevision: 1, submittedToSchoolAt: new Date().toISOString(),
    reviewStage: 'CITY', status: 'under_review', schoolPreliminaryStatus: 'forwarded_to_city',
    criteria: [{ id: 'ethics', requirements: [{ id: 'A', declarations: [{ id: 'D', evidenceFiles: [{ id: 'F' }] }] }] }],
  };
  const staff = {
    applicationId: id, currentReviewStage: 'CITY', schoolReviewUnitId: unitId, schoolPreliminaryStatus: 'forwarded_to_city',
    schoolReviewSummary: { isForwardedToCity: true }, workflowStatus: 'under_review', studentApplication: dossier,
  };
  await db.$executeRaw`INSERT INTO portal_persistent_records (collection, record_key, payload) VALUES
    ('student_application', ${id}, ${JSON.stringify(dossier)}::jsonb)`;
  // A legacy dossier may have a submitted snapshot but no saved staff workspace until the first grade.
  // Historic individual uploads sometimes have the demo application code on their storage alias.
  const alias = 'APP-2026-DN-00142';
  await assert.rejects(assertLegacyCitySupplementAllowed(undefined, 'INDIVIDUAL', alias, 'F'), {
    code: 'SCHOOL_CITY_EXPLANATION_EVIDENCE_LOCKED',
  });
  await assertLegacyCitySupplementAllowed(undefined, 'INDIVIDUAL', alias, 'unused-file');
  portalState.studentApplications[id] = dossier;
  portalState.individualStaffRecords.push(staff);
  const app = express();
  app.use(express.json());
  registerIndividualReviewPortalRoutes(app);
  app.use(errorHandlerMiddleware);
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    const endpoint = 'http://127.0.0.1:' + address.port + '/individual/applications/' + id + '/review-workspace';
    const token = jwt.sign({ sub: randomUUID(), activeRole: 'CITY_OFFICER' }, getEnvironment().JWT_ACCESS_SECRET);
    const save = async (workflowStatus: string) => {
      const response = await fetch(endpoint, {
        method: 'PUT', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          expectedSubmittedRevision: 1, workflowStatus,
          workspaceState: { criterionCompletedMap: { ethics: true, academic: true, physical: true, volunteer: true, integration: true } },
          studentApplication: { criteria: [] },
        }),
      });
      return await response.json();
    };
    const grade = await save('under_review');
    assert.equal(grade.data?.reviewedCriteriaCount, 5, JSON.stringify(grade));
    assert.equal(grade.data.committeeSummary, undefined);
    assert.equal((await save('review_completed')).code, 'SCHOOL_CITY_EXPLANATION_PENDING_REVIEW');
    assert.equal((await save('supplement_requested')).code, 'SCHOOL_CITY_EXPLANATION_EVIDENCE_LOCKED');
    const [persisted] = await db.$queryRaw`SELECT payload FROM portal_persistent_records
      WHERE collection = 'staff_record' AND record_key = ${id}` as Array<{ payload: typeof staff & { reviewedCriteriaCount: number } }>;
    assert.equal(persisted.payload.reviewedCriteriaCount, 5);
    assert.equal(persisted.payload.workflowStatus, 'under_review');
    assert.equal(persisted.payload.studentApplication.reviewStage, 'CITY');
    assert.deepEqual(persisted.payload.studentApplication.criteria, dossier.criteria);
    const where = { id };
    const select = { currentReviewStage: true, cityWorkflowStatus: true };
    const prior = await db.individualApplication.findUniqueOrThrow({ where, select });
    try {
      const data = { currentReviewStage: 'COMPLETED', cityWorkflowStatus: 'FINALIZED_RECOGNIZED' } as const;
      await db.individualApplication.update({ where, data });
      assert.equal((await save('under_review')).code, 'CITY_REVIEW_CLOSED');
      assert.equal((await save('review_completed')).code, 'CITY_REVIEW_CLOSED');
      assert.deepEqual(await db.individualApplication.findUniqueOrThrow({ where, select }), data);
      await db.individualApplication.update({ where, data: { ...prior, currentReviewStage: 'COMMITTEE_FINALIZATION' } });
      assert.equal((await save('under_review')).code, 'CITY_REVIEW_CLOSED');
    } finally {
      await db.individualApplication.update({ where, data: prior });
    }
  } finally {
    server.close();
    delete portalState.studentApplications[id];
    portalState.individualStaffRecords = portalState.individualStaffRecords.filter(r => r.applicationId !== id);
  }
}

test('city explanations fence official evidence and committee decisions while school supplementation continues', {
  skip: process.env.RUN_SCHOOL_CITY_EXPLANATIONS_DB_TESTS !== '1',
}, async (t) => {
  const databaseUrl = new URL(process.env.DATABASE_URL ?? '');
  assert.equal(databaseUrl.hostname, '127.0.0.1');
  assert.match(databaseUrl.pathname, /^\/sv5t_school_explanations(?:_[a-z]+)?$/);
  assert.equal(process.env.DIRECT_URL, process.env.DATABASE_URL);
  const db = await dbManager.getClient();

  const tag = randomUUID();
  const citySeasonId = `city-${tag}`;
  const t02SeasonId = `t02-${tag}`;
  const userId = `applicant-${tag}`;
  const institutionId = `institution-${tag}`;
  const unitId = `unit-${tag}`;
  const appId = `app-${tag}`;
  const t02AppId = `t02-app-${tag}`;
  const batchId = `batch-${tag}`;
  const collectiveId = `col-${tag}`;
  const whiteBirdId = `wb-${tag}`;
  const cutoff = new Date(Date.now() - 86_400_000);
  const tomorrow = new Date(Date.now() + 86_400_000);
  const opens = new Date(Date.now() - 3_600_000);
  const closes = new Date(Date.now() + 3_600_000);
  const oldConfig = process.env.SCHOOL_CITY_EXPLANATIONS;
  t.after(async () => {
    if (oldConfig === undefined) delete process.env.SCHOOL_CITY_EXPLANATIONS;
    else process.env.SCHOOL_CITY_EXPLANATIONS = oldConfig;
    await db.schoolCityExplanation.deleteMany({ where: { seasonId: citySeasonId } });
    await db.individualApplication.deleteMany({ where: { id: { in: [appId, t02AppId] } } });
    await db.evidenceObject.deleteMany({ where: { ownerUserId: userId } });
    await db.$executeRaw`DELETE FROM portal_persistent_records WHERE record_key IN (${collectiveId}, ${whiteBirdId}, ${appId})`;
    await db.schoolForwardingBatch.deleteMany({ where: { seasonId: citySeasonId } });
    await db.user.deleteMany({ where: { id: userId } });
    await db.schoolReviewUnit.deleteMany({ where: { id: unitId } });
    await db.institution.deleteMany({ where: { id: institutionId } });
    await db.awardSeason.deleteMany({ where: { id: { in: [citySeasonId, t02SeasonId] } } });
    await db.$disconnect();
  });

  await db.$executeRaw`CREATE TABLE IF NOT EXISTS portal_persistent_records (
    collection text NOT NULL, record_key text NOT NULL, payload jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT NOW(), PRIMARY KEY (collection, record_key)
  )`;

  const seasonData = {
    name: 'Mùa kiểm thử khóa minh chứng', isActive: true,
    individualSubmissionStart: cutoff, individualSubmissionEnd: cutoff,
    collectiveSubmissionStart: cutoff, collectiveSubmissionEnd: cutoff,
  };
  await db.awardSeason.createMany({ data: [
    { ...seasonData, id: citySeasonId, code: citySeasonId, schoolForwardingDeadline: tomorrow },
    { ...seasonData, id: t02SeasonId, code: t02SeasonId, schoolForwardingDeadline: tomorrow },
  ] });
  await db.institution.create({ data: {
    id: institutionId, code: institutionId, officialName: 'Trường kiểm thử', shortName: 'KT',
    group: 'AFFILIATED_UNIVERSITY',
  } });
  await db.schoolReviewUnit.create({ data: {
    id: unitId, code: unitId, institutionId, officialName: 'Đơn vị kiểm thử', shortName: 'KT',
    unitType: 'HSV_TRUONG',
  } });
  await db.user.create({ data: { id: userId, email: `${tag}@example.test`, fullName: 'Sinh viên kiểm thử' } });
  await db.schoolForwardingBatch.create({ data: {
    id: batchId, seasonId: citySeasonId, schoolReviewUnitId: unitId, track: 'INDIVIDUAL', status: 'FORWARDED',
    submittedAt: cutoff, selectedApplicationIds: [appId], applicationCount: 1,
  } });
  const applicant = {
    institutionId, schoolReviewUnitId: unitId, applicantUserId: userId, className: 'Lớp kiểm thử',
    facultyName: 'Khoa kiểm thử', academicYear: '2025–2026', studentCodeSnapshot: tag,
    fullNameSnapshot: 'Sinh viên kiểm thử', submittedToSchoolAt: cutoff,
  };
  await db.individualApplication.createMany({ data: [
    {
      ...applicant, id: appId, applicationCode: appId, seasonId: citySeasonId, forwardingBatchId: batchId,
      schoolForwardedAt: cutoff, schoolPreliminaryStatus: 'FORWARDED_TO_CITY', currentReviewStage: 'CITY_REVIEW',
      cityWorkflowStatus: 'CITY_IN_REVIEW',
    },
    {
      ...applicant, id: t02AppId, applicationCode: t02AppId, seasonId: t02SeasonId,
      schoolPreliminaryStatus: 'PENDING_SCHOOL_REVIEW', currentReviewStage: 'SCHOOL_PRELIMINARY',
    },
  ] });

  function setWindow(closesAt: Date) {
    process.env.SCHOOL_CITY_EXPLANATIONS = JSON.stringify([
      ...['INDIVIDUAL', 'COLLECTIVE', 'WHITE_BIRD'].map((track) => ({
        seasonId: citySeasonId, track, unitIds: [unitId], opensAt: opens.toISOString(), closesAt: closesAt.toISOString(),
      })),
      { seasonId: t02SeasonId, track: 'INDIVIDUAL', unitIds: [unitId],
        opensAt: new Date(tomorrow.getTime() + 1).toISOString(),
        closesAt: new Date(tomorrow.getTime() + 3_600_000).toISOString() },
    ]);
  }
  setWindow(closes);

  const schoolReview = new PrismaSchoolReviewRepository();
  const supplement = {
    criterionOrReqCode: 'ETHICS', scopeType: 'CRITERION_OR_REQUIREMENT' as const,
    requestReason: 'Bổ sung chi tiết cho tiêu chí đạo đức.',
    requestedByUserId: userId, requestedByNameSnapshot: 'Cán bộ kiểm thử',
  };
  const t02Supplement = await schoolReview.createSupplementRequest({
    ...supplement, applicationId: t02AppId, requestedByRole: 'SCHOOL_OFFICER',
  });
  assert.equal(t02Supplement.stage, 'SCHOOL');
  await assert.rejects(schoolReview.createSupplementRequest({
    ...supplement, applicationId: appId, requestedByRole: 'CITY_OFFICER',
  }), { code: 'SCHOOL_CITY_EXPLANATION_EVIDENCE_LOCKED' });

  const criterion = await db.individualCriterionSubmission.create({
    data: { individualApplicationId: appId, criterionCode: 'ETHICS' },
  });
  const declaration = await db.individualDeclarationItem.create({ data: {
    individualApplicationId: appId, criterionSubmissionId: criterion.id,
    criterionCode: 'ETHICS', requirementCode: 'ethics-test', title: 'Minh chứng đã nộp', structuredAttributes: {},
  } });
  const objects = await Promise.all([1, 2].map((index) => db.evidenceObject.create({ data: {
    ownerUserId: userId, track: 'INDIVIDUAL', individualAppId: appId, originalFileName: `test-${index}.pdf`,
    mimeType: 'application/pdf', extension: 'pdf', sizeBytes: 20, sha256Checksum: tag,
    bucketName: 'test', objectKey: `${tag}-${index}`, isFinalized: true, scanStatus: 'CLEAN',
  } })));
  const existing = await db.applicationEvidenceLink.create({ data: {
    evidenceObjectId: objects[0].id, individualDeclarationItemId: declaration.id, linkedByUserId: userId,
  } });
  const evidence = new PrismaEvidenceRepository();
  await assert.rejects(evidence.unlink(existing.id), { code: 'SCHOOL_CITY_EXPLANATION_EVIDENCE_LOCKED' });
  await assert.rejects(evidence.linkToIndividualDeclaration({
    evidenceObjectId: objects[1].id, individualDeclarationItemId: declaration.id, linkedByUserId: userId,
  }), { code: 'SCHOOL_CITY_EXPLANATION_EVIDENCE_LOCKED' });
  assert.equal(await db.applicationEvidenceLink.count({ where: {
    individualDeclarationItemId: declaration.id, unlinkedAt: null,
  } }), 1);

  const cityReview = new PrismaCityWorkflowRepository();
  const committee = new PrismaCommitteeRepository();
  const decision = {
    track: 'INDIVIDUAL' as const, applicationId: appId, outcome: 'RECOGNIZED' as const,
    decidedByUserId: userId, decidedByNameSnapshot: 'Cán bộ Hội đồng kiểm thử',
  };
  const pending = {
    seasonId: citySeasonId, schoolReviewUnitId: unitId, submittedRevision: 1,
    evidenceKey: 'first', evidenceId: 'sample', fileName: 'sample.pdf', closesAt: closes,
    question: 'Làm rõ căn cứ Quy chế.', requestedByUserId: userId, requestedByName: 'Cán bộ Thành phố kiểm thử',
  };
  const individual = await db.schoolCityExplanation.create({ data: {
    ...pending, track: 'INDIVIDUAL', criterionCode: 'ETHICS', forwardingBatchId: batchId,
    applicationId: appId, requestKey: randomUUID(),
  } });
  const blocked = { code: 'SCHOOL_CITY_EXPLANATION_PENDING_REVIEW' };
  await assert.rejects(cityReview.completeIndividualReview(appId, userId), blocked);
  await assert.rejects(committee.recordDecision(decision), blocked);
  await assert.rejects(assertSchoolCityExplanationsComplete(undefined, 'INDIVIDUAL', [t02AppId, appId]), blocked);
  process.env.SCHOOL_CITY_EXPLANATIONS = '[]';
  await assertSchoolCityExplanationsComplete(undefined, 'INDIVIDUAL', appId);
  await assertLegacyCitySupplementAllowed(undefined, 'INDIVIDUAL', appId);
  process.env.SCHOOL_CITY_EXPLANATIONS = JSON.stringify([{
    seasonId: citySeasonId, track: 'INDIVIDUAL', unitIds: ['other-unit'],
    opensAt: opens.toISOString(), closesAt: closes.toISOString(),
  }]);
  await assertSchoolCityExplanationsComplete(undefined, 'INDIVIDUAL', appId);
  await assertLegacyCitySupplementAllowed(undefined, 'INDIVIDUAL', appId);
  setWindow(closes);

  await withPostgresPortal(() => assertPortalGradeAllowed(appId, unitId));

  for (const program of [
    {
      track: 'COLLECTIVE', key: 'collective', collection: 'collective_application', id: collectiveId,
      status: 'city_in_review', committeeStatus: 'city_review_completed',
    },
    {
      track: 'WHITE_BIRD', key: 'white-bird', collection: 'white_bird_application', id: whiteBirdId,
      status: 'under_review', committeeStatus: 'awaiting_committee',
    },
  ] as const) {
    const batch = await db.schoolForwardingBatch.create({ data: {
      seasonId: citySeasonId, schoolReviewUnitId: unitId, track: program.track, status: 'FORWARDED',
      submittedAt: cutoff, selectedApplicationIds: [program.id], applicationCount: 1,
    } });
    const application = {
      id: program.id, status: program.status, requirements: {}, submittedRevision: 1,
      schoolReview: {
        ...createProgramSchoolReview({ seasonId: citySeasonId, unitId, now: cutoff }),
        status: 'forwarded' as const, forwardingBatchId: batch.id,
      },
    };
    await db.$executeRaw`INSERT INTO portal_persistent_records (collection, record_key, payload)
      VALUES (${program.collection}, ${program.id}, ${JSON.stringify(application)}::jsonb)`;

    const graded = program.key === 'collective'
      ? { ...application, cityRequirementReviews: { TT02: { judgment: 'suitable' } }, supplementRequests: [] }
      : { ...application, wb02Judgment: 'approved' };
    await withPostgresPortal(async () => {
      await assert.rejects(persistPortalProgramApplication(program.key, application, {
        ...application, status: program.key === 'collective' ? 'city_supplement_pending' : 'supplement_requested',
      }), { code: 'SCHOOL_CITY_EXPLANATION_EVIDENCE_LOCKED' });
      await assert.rejects(persistPortalProgramApplication(program.key, application, {
        ...application, requirements: { sample: { evidenceFiles: [{ id: 'foreign-evidence' }] } },
      }), { code: 'SCHOOL_CITY_EXPLANATION_EVIDENCE_LOCKED' });
      const explanation = await db.schoolCityExplanation.create({ data: {
        ...pending, track: program.track, applicationId: program.id, forwardingBatchId: batch.id,
        criterionCode: program.key === 'collective' ? 'TT02' : 'WB02', requestKey: randomUUID(),
      } });
      await persistPortalProgramApplication(program.key, application, graded);
      const finished = { ...graded, status: program.committeeStatus };
      await assert.rejects(persistPortalProgramApplication(program.key, graded, finished), blocked);
      await db.schoolCityExplanation.update({ where: { id: explanation.id }, data: { status: 'RESOLVED' } });
      await persistPortalProgramApplication(program.key, graded, finished);
    });
    const [saved] = await db.$queryRaw`
      SELECT payload FROM portal_persistent_records WHERE collection = ${program.collection} AND record_key = ${program.id}
    ` as Array<{ payload: unknown }>;
    assert.deepEqual(saved.payload, { ...graded, status: program.committeeStatus });
  }

  const ended = new Date(Date.now() - 60_000);
  await db.schoolCityExplanation.update({ where: { id: individual.id }, data: { closesAt: ended } });
  await assert.rejects(cityReview.completeIndividualReview(appId, userId), blocked);
  await db.schoolCityExplanation.update({ where: { id: individual.id }, data: { status: 'RESPONDED' } });
  await assert.rejects(cityReview.completeIndividualReview(appId, userId), blocked);
  await db.schoolCityExplanation.update({ where: { id: individual.id }, data: { status: 'RESOLVED' } });
  // An unresolved request on a different submission must not prevent grading the current submission.
  await db.schoolCityExplanation.create({ data: {
    ...pending, track: 'INDIVIDUAL', criterionCode: 'ETHICS', forwardingBatchId: batchId,
    applicationId: appId, submittedRevision: 99, requestKey: randomUUID(), evidenceKey: 'prior',
  } });
  await cityReview.completeIndividualReview(appId, userId);
  assert.equal((await committee.recordDecision(decision)).outcome, 'RECOGNIZED');
});
