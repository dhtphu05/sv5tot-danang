import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { AuthenticatedActor } from '../../src/modules/authorization/authorization.types';
import { PrismaCityWorkflowRepository } from '../../src/modules/cityWorkflow/prismaCityWorkflow.repository';
import { PrismaCollectiveApplicationRepository } from '../../src/modules/collectiveApplications/prismaCollectiveApplication.repository';
import { PrismaSchoolForwardingBatchRepository } from '../../src/modules/schoolReviews/prismaSchoolForwardingBatch.repository';
import { SchoolForwardingBatchService } from '../../src/modules/schoolReviews/schoolForwardingBatch.service';
import type { ProgramSchoolReview } from '../../src/modules/schoolReviews/programSchoolReview.policy';
import { dbManager } from '../../src/shared/database/prismaClient';

test('program forwarding persists Portal, relational, PDF, and audit changes atomically', {
  skip: process.env.RUN_PROGRAM_WORKFLOW_DB_TESTS !== '1',
}, async () => {
  const db = await dbManager.getClient();
  const suffix = randomUUID();
  const institutionId = `inst-${suffix}`;
  const unitId = `unit-${suffix}`;
  const seasonId = `season-${suffix}`;
  const collectiveUnitId = `team-${suffix}`;
  const portalCollectiveId = `COL-${suffix}`;
  const relationalCollectiveId = `collective-${suffix}`;
  const awardId = `GT91-${suffix}`;
  const actor: AuthenticatedActor = {
    userId: `officer-${suffix}`,
    email: `${suffix}@example.test`,
    fullName: 'Cán bộ kiểm thử',
    roles: ['SCHOOL_OFFICER'],
    activeRole: 'SCHOOL_OFFICER',
    institutionId,
    schoolReviewUnitId: unitId,
    sessionId: suffix,
  };
  const now = Date.now();
  const beforeSubmissionClose = new Date(now + 3_600_000);
  const afterSubmissionClose = new Date(now - 3_600_000);
  const service = new SchoolForwardingBatchService(new PrismaSchoolForwardingBatchRepository());
  const collectives = new PrismaCollectiveApplicationRepository();
  const cityWorkflow = new PrismaCityWorkflowRepository();
  const judgment = {
    applicationId: relationalCollectiveId, judgmentStatus: 'SUITABLE' as const,
    reviewerUserId: actor.userId, reviewerNameSnapshot: actor.fullName,
  };
  const recommended: ProgramSchoolReview = {
    seasonId, unitId, status: 'recommended', version: 5, submittedAt: new Date(now - 86_400_000).toISOString(),
    criteria: Object.fromEntries(['TT01', 'TT02', 'TT03', 'TT04'].map((code) => [code, { status: 'met' }])),
  };
  const pdf = Buffer.from('%PDF-1.4\n%%EOF');

  async function setPortalReview(collection: string, id: string, schoolReview: ProgramSchoolReview) {
    const record = JSON.stringify({ id, status: 'school_review', institutionId, schoolReview });
    await db.$executeRawUnsafe(
      `INSERT INTO "portal_persistent_records" ("collection", "record_key", "payload") VALUES ($1, $2, $3::jsonb)
       ON CONFLICT ("collection", "record_key") DO UPDATE SET "payload" = EXCLUDED."payload"`,
      collection, id, record
    );
  }
  async function loadPortalRecord(id: string) {
    const rows = await db.$queryRawUnsafe(
      'SELECT "payload" FROM "portal_persistent_records" WHERE "record_key" = $1', id
    ) as Array<{ payload: { status: string; schoolReview: ProgramSchoolReview } }>;
    return rows[0]?.payload;
  }

  try {
    await db.institution.create({ data: {
      id: institutionId, code: institutionId, officialName: 'Trường kiểm thử', shortName: 'TK',
      group: 'AFFILIATED_UNIVERSITY',
    } });
    await db.schoolReviewUnit.create({ data: {
      id: unitId, code: unitId, institutionId, officialName: 'Đơn vị kiểm thử', shortName: 'ĐV',
      unitType: 'HSV_TRUONG',
    } });
    await db.awardSeason.create({ data: {
      id: seasonId, code: seasonId, name: 'Mùa kiểm thử', isActive: true,
      individualSubmissionStart: new Date(now - 172_800_000), individualSubmissionEnd: afterSubmissionClose,
      collectiveSubmissionStart: new Date(now - 172_800_000), collectiveSubmissionEnd: beforeSubmissionClose,
      schoolForwardingDeadline: new Date(now + 86_400_000),
    } });
    await db.user.create({
      data: { id: actor.userId, email: actor.email, fullName: actor.fullName },
      select: { id: true },
    });
    await db.collectiveUnit.create({ data: {
      id: collectiveUnitId, code: collectiveUnitId, officialName: 'Chi hội kiểm thử', collectiveType: 'CHI_HOI',
      institutionId, schoolReviewUnitId: unitId, facultyOrParentName: 'Khoa kiểm thử',
    } });
    await db.collectiveApplication.create({ data: {
      id: relationalCollectiveId, applicationCode: relationalCollectiveId, seasonId, collectiveUnitId,
      institutionId, schoolReviewUnitId: unitId, preparerUserId: actor.userId,
      collectiveNameSnapshot: 'Chi hội kiểm thử', collectiveTypeSnapshot: 'CHI_HOI', academicYear: '2025–2026',
      workflowStatus: 'SCHOOL_REVIEW', schoolReview: recommended,
    } });
    await db.schoolForwardingBatch.create({ data: { seasonId, schoolReviewUnitId: unitId, selectedApplicationIds: [] } });
    assert.deepEqual(await collectives.listCityApplicationDetails(seasonId), []);
    assert.deepEqual(
      (await collectives.listCityApplicationDetails(seasonId, true)).map(({ application }) => application.id),
      [relationalCollectiveId],
    );
    await assert.rejects(cityWorkflow.saveCityCollectiveJudgment({ ...judgment, requirementCode: 'TT01' }), {
      code: 'APPLICATION_NOT_AT_CITY',
    });
    await db.collectiveApplication.update({
      where: { id: relationalCollectiveId },
      data: { workflowStatus: 'CITY_UNASSIGNED', schoolReview: { ...recommended, status: 'forwarded' } },
    });
    assert.deepEqual(await collectives.listCityApplicationDetails(seasonId), []);
    await assert.rejects(cityWorkflow.saveCityCollectiveJudgment({ ...judgment, requirementCode: 'TT01' }), {
      code: 'APPLICATION_NOT_AT_CITY',
    });
    await db.collectiveApplication.update({
      where: { id: relationalCollectiveId }, data: { workflowStatus: 'SCHOOL_REVIEW', schoolReview: recommended },
    });
    await setPortalReview('collective_application', portalCollectiveId, recommended);
    await setPortalReview('white_bird_application', awardId, {
      ...recommended, criteria: { WB01: { status: 'met' }, WB02: { status: 'met' } },
    });

    const collectiveDraft = { seasonId, track: 'COLLECTIVE' as const, selectedApplicationIds: [portalCollectiveId, relationalCollectiveId] };
    const awardDraft = { seasonId, track: 'WHITE_BIRD' as const, selectedApplicationIds: [awardId] };
    await assert.rejects(service.saveBatchDraft(actor, { ...collectiveDraft, selectedApplicationIds: [awardId] }), { code: 'INVALID_SELECTED_APPLICATIONS' });
    await assert.rejects(service.saveBatchDraft({ ...actor, schoolReviewUnitId: `other-unit-${suffix}` }, collectiveDraft), {
      code: 'INVALID_SELECTED_APPLICATIONS',
    });
    await assert.rejects(service.saveBatchDraft(actor, { ...collectiveDraft, seasonId: `other-season-${suffix}` }), {
      code: 'SEASON_NOT_FOUND',
    });
    const noPdf = await service.saveBatchDraft(actor, collectiveDraft);
    await assert.rejects(service.confirmBatchForwarding(actor, {
      ...collectiveDraft, expectedVersion: noPdf.version, idempotencyKey: suffix,
    }), { code: 'MISSING_DECISION_DOCUMENT' });
    const savedAwardDraft = await service.saveBatchDraft(actor, awardDraft);

    const document = { fileName: 'cong-van.pdf', fileSize: pdf.length, fileBase64: pdf.toString('base64') };
    const collective = await service.attachDecisionDocument(actor, { ...collectiveDraft, ...document });
    let signalDraftLocked!: () => void;
    const draftLocked = new Promise<void>((resolve) => { signalDraftLocked = resolve; });
    const lock = db.$transaction(async (tx) => {
      await tx.$queryRawUnsafe('SELECT id FROM "SchoolForwardingBatch" WHERE id = $1 FOR UPDATE', savedAwardDraft.id);
      signalDraftLocked();
      await delay(5_750);
    }, { timeout: 15_000 });

    // Exercise an upload whose database write outlasts the default transaction timeout.
    const [award] = await Promise.all([
      draftLocked.then(() => service.attachDecisionDocument(actor, { ...awardDraft, ...document })),
      lock,
    ]);
    assert.equal(award.id, savedAwardDraft.id);
    assert.deepEqual(award.selectedApplicationIds, awardDraft.selectedApplicationIds);
    assert.deepEqual((await service.readDecisionDocument(actor, award.id)).content, pdf);
    const request = { ...collectiveDraft, expectedVersion: collective.version, idempotencyKey: suffix };
    await assert.rejects(service.confirmBatchForwarding(actor, request), { code: 'PROGRAM_SUBMISSION_WINDOW_OPEN' });
    await db.awardSeason.update({
      where: { id: seasonId },
      data: { collectiveSubmissionEnd: afterSubmissionClose, schoolForwardingDeadline: new Date(now - 60_000) },
    });
    await assert.rejects(service.confirmBatchForwarding(actor, request), { code: 'SCHOOL_FORWARDING_WINDOW_CLOSED' });
    await db.awardSeason.update({ where: { id: seasonId }, data: { schoolForwardingDeadline: new Date(now + 86_400_000) } });

    await setPortalReview('collective_application', portalCollectiveId, { ...recommended, status: 'not_recommended' });
    await assert.rejects(service.confirmBatchForwarding(actor, request), { code: 'ELIGIBILITY_VALIDATION_FAILED' });
    assert.equal((await service.getBatch(actor, seasonId, 'COLLECTIVE'))?.status, 'DRAFT');
    assert.equal((await db.collectiveApplication.findUnique({ where: { id: relationalCollectiveId } }))?.workflowStatus, 'SCHOOL_REVIEW');
    await setPortalReview('collective_application', portalCollectiveId, recommended);

    const concurrent = await Promise.all([
      service.confirmBatchForwarding(actor, request),
      service.confirmBatchForwarding(actor, request),
    ]);
    assert.deepEqual(concurrent.map((result) => Boolean(result.isDuplicateCallIdempotent)).sort(), [false, true]);
    assert.equal(concurrent[0].batchId, collective.id);
    assert.equal((await loadPortalRecord(portalCollectiveId))?.schoolReview.forwardingBatchId, collective.id);
    assert.equal((await loadPortalRecord(portalCollectiveId))?.status, 'city_unassigned');
    const relational = await db.collectiveApplication.findUnique({ where: { id: relationalCollectiveId } });
    assert.equal(relational?.workflowStatus, 'CITY_UNASSIGNED');
    assert.equal(relational?.forwardingBatchId, collective.id);
    const cityQueue = await collectives.listCityApplicationDetails(seasonId);
    assert.deepEqual(cityQueue.map((detail) => detail.application.id), [relationalCollectiveId]);
    for (const requirementCode of ['TT01', 'TT02', 'TT03', 'TT04'] as const) {
      await cityWorkflow.saveCityCollectiveJudgment({ ...judgment, requirementCode });
    }
    const reviewed = await collectives.findById(relationalCollectiveId);
    await cityWorkflow.completeCollectiveReview(relationalCollectiveId, actor.userId, 'Hoàn tất kiểm thử', reviewed?.version);
    assert.equal((await collectives.findById(relationalCollectiveId))?.workflowStatus, 'COMMITTEE_PENDING');
    await assert.rejects(cityWorkflow.saveCityCollectiveJudgment({ ...judgment, requirementCode: 'TT01' }), {
      code: 'APPLICATION_ALREADY_COMPLETED',
    });
    assert.equal((await loadPortalRecord(awardId))?.status, 'school_review');
    assert.equal((await service.getBatch(actor, seasonId))?.track ?? 'INDIVIDUAL', 'INDIVIDUAL');

    const city: AuthenticatedActor = { ...actor, roles: ['CITY_MANAGER'], activeRole: 'CITY_MANAGER' };
    await assert.rejects(service.readDecisionDocument(city, award.id), { status: 404 });
    await service.confirmBatchForwarding(actor, { ...awardDraft, expectedVersion: award.version, idempotencyKey: `${suffix}-award` });
    assert.equal((await loadPortalRecord(awardId))?.status, 'submitted');
    assert.deepEqual((await service.readDecisionDocument(city, award.id)).content, pdf);
    assert.equal(await db.auditLogEvent.count({ where: {
      actorUserId: actor.userId, actionCode: 'CONFIRM_ONE_TIME_SCHOOL_FORWARDING_BATCH',
    } }), 2);
  } finally {
    await db.$executeRawUnsafe('DELETE FROM "portal_persistent_records" WHERE "record_key" IN ($1, $2)', portalCollectiveId, awardId);
    await db.auditLogEvent.deleteMany({ where: { actorUserId: actor.userId } });
    await db.collectiveApplication.deleteMany({ where: { id: relationalCollectiveId } });
    await db.schoolForwardingBatch.deleteMany({ where: { seasonId } });
    await db.collectiveUnit.deleteMany({ where: { id: collectiveUnitId } });
    await db.user.deleteMany({ where: { id: actor.userId } });
    await db.awardSeason.deleteMany({ where: { id: seasonId } });
    await db.schoolReviewUnit.deleteMany({ where: { id: unitId } });
    await db.institution.deleteMany({ where: { id: institutionId } });
    await dbManager.disconnect();
  }
});
