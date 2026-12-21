import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import jwt from 'jsonwebtoken';
import { getEnvironment } from '../../src/config/environment';
import { portalState } from '../../src/modules/domainPortal/domainPortal.state';
import { readIndividualRevisionRecords } from '../../src/modules/applicationRevisions/individualRevisionAdapter';
import { copyAuthoritativeRevision } from '../../src/modules/applicationRevisions/individualRevisionProtection';
import { forwardedDossiers } from './forwardedDossiers.fixture';

const options = { skip: process.env.RUN_SCHOOL_CITY_EXPLANATIONS_DB_TESTS !== '1' };

async function pendingDossier(t: TestContext, explanations: boolean) {
  const { db, base, ids, city, school, applicant, seasonId, unitId, opens, closes, original, staff } =
    await forwardedDossiers(t, '/api/v2/portal');
  const id = ids.INDIVIDUAL;
  const vars = ['NODE_ENV', 'NODE_TEST_CONTEXT', 'npm_lifecycle_event'];
  const previous = new Map(vars.map(key => [key, process.env[key]]));
  t.after(() => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    delete portalState.studentApplications[id];
    portalState.individualStaffRecords = portalState.individualStaffRecords.filter(r => r.applicationId !== id);
  });
  for (const key of vars) delete process.env[key];
  process.env.NODE_ENV = 'development';
  process.env.SCHOOL_CITY_EXPLANATIONS = !explanations ? '[]' : JSON.stringify([{
    seasonId, track: 'INDIVIDUAL', unitIds: [unitId], opensAt: opens, closesAt: closes,
  }]);
  const student = { ...(await readIndividualRevisionRecords(db, id)).application, applicationId: id,
    submittedToSchoolAt: original.individual.submittedToSchoolAt!.toISOString(), status: 'under_review' };
  await db.$executeRaw`UPDATE portal_persistent_records SET payload = ${JSON.stringify(student)}::jsonb
    WHERE collection = 'student_application' AND record_key = ${id}`;
  const schoolReviewSummary = { isForwardedToCity: true, reviewedCriteriaCount: 5 };
  portalState.studentApplications[id] = student;
  portalState.individualStaffRecords.push({
    applicationId: id, currentReviewStage: 'CITY', schoolReviewUnitId: unitId, schoolPreliminaryStatus: 'forwarded_to_city',
    schoolReviewSummary, workflowStatus: 'under_review', studentApplication: student,
  });
  const committee = jwt.sign({ sub: 'committee', activeRole: 'CITY_COMMITTEE' }, getEnvironment().JWT_ACCESS_SECRET);
  async function api(action: string, body?: object, token = city) {
    const response = await fetch(base + '/api/v2/portal/individual/applications/' + id + '/' + action, {
      method: !body ? 'GET' : action === 'review-workspace' ? 'PUT' : 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    const result = await response.json();
    return { ...result, status: response.status };
  }
  const workspace = {
    applicationId: id, reviewStage: 'CITY', hasStartedReview: true, completedAt: 'before',
    criterionCompletedMap: { ethics: true, academic: true, physical: true, volunteer: true, integration: true },
    criterionConclusions: { ethics: { conclusion: 'pass' } },
    evidenceRecords: { document: { status: 'suitable', internalNote: 'Giữ nguyên' } },
    historyEvents: [{ id: 'before' }],
  };
  const finish = { expectedSubmittedRevision: 1, workflowStatus: 'review_completed', workspaceState: workspace };
  const recall = { reason: 'Đối chiếu lại tiêu chí', expectedSubmittedRevision: 1, expectedCityReviewCycle: 0 };
  const decision = { outcome: 'recognized', expectedCityReviewCycle: 0 };
  const closed = await api('review-workspace', finish);
  assert.equal(closed.status, 200, JSON.stringify(closed));
  assert.ok(closed.data.committeeSummary);
  return { api, db, id, school, applicant, staff, committee, original, workspace, finish, recall, decision };
}

test('a first decision and recall cannot both commit with explanations disabled', options, async t => {
  const { api, db, id, recall, committee, decision } = await pendingDossier(t, false);
  const forwarded = await db.individualApplication.findUniqueOrThrow({ where: { id } });
  assert.equal(forwarded.cityWorkflowStatus, 'COMMITTEE_PENDING');
  const results = await Promise.all([api('recall', recall), api('committee-decision', decision, committee)]);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409], JSON.stringify(results));
  const saved = await readIndividualRevisionRecords(db, id);
  if (results[0].status === 200) {
    assert.equal(saved.staff?.workflowStatus, 'under_review');
    assert.equal(saved.staff?.finalResultSummary?.outcome, undefined);
  } else {
    assert.equal(saved.staff?.finalResultSummary?.outcome, 'recognized');
    assert.equal(saved.application?.reviewStage, 'COMPLETED');
  }
});

test('recall, regrade and resubmit are distinct actions on the same forwarded individual dossier', options, async t => {
  const { api, db, id, school, applicant, staff, committee, original, workspace, finish, recall, decision } =
    await pendingDossier(t, true);
  assert.equal((await api('review-workspace', { ...finish, workflowStatus: 'under_review' })).code, 'CITY_REVIEW_CLOSED');
  for (const token of [school, applicant, committee]) assert.equal((await api('recall', recall, token)).status, 403);
  assert.equal((await api('recall', { ...recall, reason: '   ' })).status, 400);
  assert.equal((await api('recall', { ...recall, expectedSubmittedRevision: 2 })).status, 409);
  assert.equal((await api('recall', { ...recall, workspaceState: {} })).status, 400);
  const inactive = jwt.sign({ sub: 'no-active-role', activeRole: 'CITY_OFFICER' }, getEnvironment().JWT_ACCESS_SECRET);
  assert.equal((await api('recall', recall, inactive)).status, 403);
  const old = await readIndividualRevisionRecords(db, id);
  const attempts = await Promise.all([api('recall', recall), api('recall', recall)]);
  assert.deepEqual(attempts.map(r => r.status).sort(), [200, 409], JSON.stringify(attempts));
  const current = await readIndividualRevisionRecords(db, id);
  assert.equal(current.staff?.committeeSummary, null);
  assert.equal(current.staff?.cityReviewCycle, 1);
  assert.equal(current.application?.reviewStage, 'CITY');
  assert.equal(current.application?.status, 'under_review');
  assert.deepEqual(current.application?.criteria, old.application?.criteria);
  assert.deepEqual(current.staff?.schoolReviewSummary, old.staff?.schoolReviewSummary);
  const ws = current.staff?.workspaceState;
  assert.equal(ws.completedAt, undefined);
  assert.deepEqual(ws.evidenceRecords, workspace.evidenceRecords);
  assert.deepEqual(ws.criterionConclusions, workspace.criterionConclusions);
  assert.deepEqual(ws.criterionCompletedMap, workspace.criterionCompletedMap);
  assert.ok(ws.historyEvents[0].description.includes(recall.reason));
  assert.equal(ws.historyEvents[1].id, 'before');
  assert.equal(await db.auditLogEvent.count({ where: { applicationId: id, actorUserId: staff[0].id,
    actionCode: 'RECALL_INDIVIDUAL_CITY_REVIEW' } }), 1);
  const row = await db.individualApplication.findUniqueOrThrow({ where: { id } });
  assert.equal(row.currentReviewStage, 'CITY_REVIEW');
  assert.equal(row.cityWorkflowStatus, 'CITY_IN_REVIEW');
  assert.equal(row.cityReviewCompletedAt, null);
  assert.equal(row.forwardingBatchId, original.individual.forwardingBatchId);
  assert.deepEqual(row.submittedToSchoolAt, original.individual.submittedToSchoolAt);
  // A different server process can still have the old committee view in its cache.
  portalState.studentApplications[id] = old.application!;
  copyAuthoritativeRevision(id, current.application, current.staff);
  assert.equal(portalState.studentApplications[id].reviewStage, 'CITY');
  assert.equal((await api('review-workspace')).data.record.workflowStatus, 'under_review');
  assert.equal((await api('committee-decision', decision, committee)).status, 409);
  assert.equal((await api('committee-decision', { ...decision, expectedCityReviewCycle: 1 }, committee)).status, 409);
  assert.equal((await api('review-workspace', finish)).status, 409);
  // Even if the explanations pilot is turned off, recall must be durable.
  process.env.SCHOOL_CITY_EXPLANATIONS = '[]';
  const editing = { ...finish, expectedCityReviewCycle: 1, workflowStatus: 'under_review', workspaceState: ws };
  const failed = { ...ws, criterionConclusions: { ...ws.criterionConclusions,
    ethics: { conclusion: 'fail', reason: 'Đã đối chiếu' } } };
  const regraded = await api('review-workspace', { ...editing, workspaceState: failed });
  assert.equal(regraded.status, 200);
  assert.equal(regraded.data.committeeSummary, null);
  assert.equal(regraded.data.studentApplication.reviewStage, 'CITY');
  assert.equal(regraded.data.criteriaReview[0].status, 'needs_discussion');
  const corrected = await api('review-workspace', editing);
  assert.equal(corrected.data.criteriaReview[0].status, 'reviewed');
  assert.doesNotMatch(corrected.data.criteriaReview[0].noteSummary, /Không đạt/);
  const invalidMap = { ...ws.criterionCompletedMap, ethics: false, other: true };
  assert.equal((await api('review-workspace', { ...editing, workflowStatus: 'review_completed',
    workspaceState: { ...ws, criterionCompletedMap: invalidMap } })).status, 409);
  const resent = await api('review-workspace', { ...editing, workflowStatus: 'review_completed',
    workspaceState: { ...failed, completedAt: 'after' } });
  assert.equal(resent.status, 200);
  assert.equal(resent.data.workflowStatus, 'needs_committee_review');
  assert.equal(resent.data.committeeSummary.queueCategory, 'needs_committee_review');
  assert.equal(resent.data.criteriaReview.filter((item: {status: string}) => item.status === 'reviewed').length, 4);
  assert.equal((await api('recall', recall)).status, 409);
  assert.equal((await api('committee-decision', decision, committee)).status, 409);
  assert.equal((await api('committee-decision', { ...decision, expectedCityReviewCycle: 1 }, committee)).status, 200);
  assert.equal((await api('recall', { ...recall, expectedCityReviewCycle: 1 })).status, 409);
  assert.equal((await readIndividualRevisionRecords(db, id)).staff?.finalResultSummary?.outcome, 'recognized');
});
