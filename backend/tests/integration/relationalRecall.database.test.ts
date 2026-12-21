import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PrismaCityWorkflowRepository } from '../../src/modules/cityWorkflow/prismaCityWorkflow.repository';
import { PrismaCommitteeRepository } from '../../src/modules/committee/prismaCommittee.repository';
import { forwardedDossiers } from './forwardedDossiers.fixture';

test('officers and committee cannot both win a recall on the same relational dossier', {
  skip: process.env.RUN_SCHOOL_CITY_EXPLANATIONS_DB_TESTS !== '1',
}, async t => {
  const { db, seasonId, unitId, institutionId, student, staff, city, school, request, ids, relationalId, original, snapshot } =
    await forwardedDossiers(t, '/api/v2/city-workflow');
  process.env.SCHOOL_CITY_EXPLANATIONS = '[]';
  const review = new PrismaCityWorkflowRepository();
  const committee = new PrismaCommitteeRepository();
  const where = { id: ids.INDIVIDUAL };
  await review.completeIndividualReview(ids.INDIVIDUAL, 'staff');
  const before = await snapshot();
  await assert.rejects(review.reopenIndividualReview(ids.INDIVIDUAL, 'staff'), { code: 'PORTAL_RECALL_REQUIRED' });
  assert.deepEqual(await snapshot(), before);
  // A pure relational dossier has no matching record under its application code.
  await db.individualApplication.update({ where, data: { applicationCode: 'HS-' + ids.INDIVIDUAL } });
  await db.collectiveUnit.create({ data: {
    id: relationalId, code: relationalId, officialName: 'Chi hội mẫu', collectiveType: 'CHI_HOI',
    schoolReviewUnitId: unitId, institutionId, facultyOrParentName: 'Khoa mẫu',
  } });
  await db.collectiveApplication.create({ data: {
    id: relationalId, applicationCode: relationalId, seasonId, institutionId, schoolReviewUnitId: unitId,
    collectiveUnitId: relationalId, preparerUserId: student.id, collectiveNameSnapshot: 'Chi hội mẫu',
    collectiveTypeSnapshot: 'CHI_HOI', academicYear: '2025–2026', workflowStatus: 'COMMITTEE_PENDING',
    forwardingBatchId: original.batches.find((b: { track: string }) => b.track === 'COLLECTIVE')!.id,
    submittedToCityAt: new Date(), cityReviewCompletedAt: new Date(),
  } });

  for (const track of ['INDIVIDUAL', 'COLLECTIVE'] as const) {
    const individual = track === 'INDIVIDUAL';
    const applicationId = individual ? ids.INDIVIDUAL : relationalId;
    const currentVersion = async () => individual ? undefined
      : (await db.collectiveApplication.findUniqueOrThrow({ where: { id: applicationId } })).version;
    let expectedVersion = await currentVersion();
    const recall = () => individual
      ? review.reopenIndividualReview(applicationId, 'staff')
      : review.reopenCollectiveReview(applicationId, staff[0].id, 'Rà soát kết quả', expectedVersion, 'CITY_OFFICER');
    const decide = () => committee.recordDecision({
      track, applicationId, expectedVersion, decidedByNameSnapshot: 'Hội đồng', decidedByUserId: 'member', outcome: 'RECOGNIZED',
    });
    const undoDecision = () => committee.reopenDecision({ track, applicationId, expectedVersion, reopenedByUserId: 'member' });

    if (individual) await recall();
    else {
      const path = `/${applicationId}/reopen?track=COLLECTIVE`;
      const input = { reason: 'Rà soát kết quả', expectedVersion };
      assert.equal((await request(school, path, input)).status, 403);
      assert.equal((await request(city, path, { reason: input.reason })).status, 400);
      assert.equal((await request(city, path, input)).status, 200);
    }
    await assert.rejects(decide(), { code: 'COMMITTEE_STATE_CHANGED' });
    await assert.rejects(undoDecision(), { code: 'COMMITTEE_STATE_CHANGED' });
    assert.equal(await committee.getFinalResult(track, applicationId), null);
    assert.equal(await committee.getActiveDecision(track, applicationId), null);
    assert.equal((await committee.listCommitteeQueue({ seasonId, track })).data.length, 0);

    if (individual) await review.completeIndividualReview(applicationId, 'staff');
    else {
      const audit = await db.auditLogEvent.findFirstOrThrow({ where: { applicationId, actionCode: 'RECALL_PROGRAM_CITY_REVIEW' } });
      assert.equal(audit.actorUserId, staff[0].id);
      assert.equal(audit.actorRole, 'CITY_OFFICER');
      assert.deepEqual(audit.metadata, { reason: 'Rà soát kết quả', track });
      await db.collectiveApplication.update({
        where: { id: applicationId }, data: { workflowStatus: 'COMMITTEE_PENDING', cityReviewCompletedAt: new Date(), version: { increment: 1 } },
      });
      await assert.rejects(decide(), { code: 'COMMITTEE_STATE_CHANGED' });
      await assert.rejects(recall(), { code: 'VERSION_CONFLICT' });
      expectedVersion = await currentVersion();
    }
    await decide();
    await assert.rejects(recall(), { code: 'APPLICATION_ALREADY_COMPLETED' });
    if (!individual) await assert.rejects(undoDecision(), { code: 'COMMITTEE_STATE_CHANGED' });
    expectedVersion = await currentVersion();
    await undoDecision();
    expectedVersion = await currentVersion();
    const outcomes = await Promise.allSettled([recall(), decide()]);
    assert.equal(outcomes.filter(result => result.status === 'fulfilled').length, 1);
    const decided = outcomes[1].status === 'fulfilled';
    assert.equal(Boolean(await committee.getFinalResult(track, applicationId)), decided);
    assert.equal(Boolean(await committee.getActiveDecision(track, applicationId)), decided);
    assert.equal((await committee.listCommitteeQueue({ seasonId, track })).data.length, Number(decided));
  }
});
