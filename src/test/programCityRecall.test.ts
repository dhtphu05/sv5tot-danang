import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { setApiActorContext } from '../shared/api/httpClient';
import { resetExecutionModeOverride, setExecutionMode } from '../shared/config/executionMode';
import { DEMO_COMPLETED_COLLECTIVE_APPLICATION } from '../staff/collective/collectiveFixtures';
import { CollectiveOfficerReviewWorkspace } from '../staff/components/review/CollectiveOfficerReviewWorkspace';
import { RecallReviewDialog } from '../staff/components/review/RecallReviewDialog';
import { canRecallProgramReview, isProgramAtCommittee, recallProgramReview } from '../staff/programReviewRecall';
import { cacheCollectiveApplication, getCollectiveApplicationById } from '../staff/collective/collectiveStoreCore';
import { confirmCityRequirementJudgment, confirmCityReviewCompletion } from '../staff/collective/collectiveReviewOperations';
import { confirmCollectiveCommitteeDecision } from '../staff/collective/collectiveDecisionOperations';
import {
  cacheWhiteBirdApplication, createWhiteBirdApplication, confirmWhiteBirdCommitteeDecision, getAllWhiteBirdApplications,
  confirmWhiteBirdRequirementReview, confirmWhiteBirdCommitteeSubmission,
} from '../components/white-bird/whiteBirdStore';

const actor = { userId: 'officer-test', role: 'CITY_OFFICER' };
const schoolReview = {
  status: 'forwarded' as const, seasonId: 'season-2025-2026', unitId: 'unit-udn', forwardingBatchId: 'batch-1',
  version: 3, submittedRevision: 2, criteria: {}, submittedAt: '2026-12-09T08:00:00Z',
};
const team = { ...DEMO_COMPLETED_COLLECTIVE_APPLICATION, id: 'TT-TEST', schoolReview, submittedRevision: 2 };
function pendingAward() {
  setExecutionMode('DEMO');
  const app = createWhiteBirdApplication({ category: 'UOM_MAM', nomineeType: 'INDIVIDUAL', nomineeName: 'Ứng viên thử' });
  setExecutionMode('BACKEND');
  return { ...app, id: 'GT-TEST', status: 'awaiting_committee' as const, schoolReview,
    submittedRevision: 2, wb02Judgment: 'approved' as const, committeeSubmittedAt: app.updatedAt };
}

test('recall is limited to pending applications, not published or decided ones', t => {
  t.after(resetExecutionModeOverride);
  const award = pendingAward();
  assert.ok(canRecallProgramReview(team));
  assert.ok(canRecallProgramReview({ ...team, status: 'committee_pending' }));
  assert.ok(canRecallProgramReview(award));
  for (const locked of [
    { ...team, schoolReview: undefined }, { ...award, schoolReview: { ...schoolReview, forwardingBatchId: undefined } },
    { ...team, committeeOutcome: 'recognized' as const }, { ...team, status: 'published' as const },
    { ...team, cityReviewReadOnly: true }, { ...award, status: 'under_review' as const },
    { ...award, decisionDate: award.updatedAt }, { ...award, decidedByName: 'Hội đồng' },
    { ...award, status: 'not_recognized' as const },
  ]) assert.equal(canRecallProgramReview(locked), false);
  const markup = (canRecall: boolean) => renderToStaticMarkup(createElement(CollectiveOfficerReviewWorkspace, {
    application: { ...team, status: 'committee_pending' }, onBackToQueue() {}, canRecall,
  }));
  assert.match(markup(true), /Thu hồi và xét lại/);
  assert.doesNotMatch(markup(false), /Thu hồi và xét lại/);
  assert.doesNotMatch(markup(true), /Lưu kết quả xét TT01/);
  const form = renderToStaticMarkup(createElement(RecallReviewDialog, { onClose() {}, async onConfirm() {} }));
  assert.match(form, /Lý do thu hồi/);
  assert.match(form, /disabled=""[^>]*>.*Xác nhận thu hồi/);
});

test('recall sends only the selected version and reason, rejects conflicts and invalid acknowledgements', async t => {
  t.after(() => { setApiActorContext(null); resetExecutionModeOverride(); });
  const award = pendingAward();
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ success: false, error: 'Tải lại hồ sơ' }, { status: 409 }));
  setApiActorContext({ ...actor, role: 'SCHOOL_OFFICER' });
  await assert.rejects(recallProgramReview(team, 'Cần đối chiếu lại'));
  setApiActorContext(actor);
  await assert.rejects(recallProgramReview(team, '   '));
  await assert.rejects(recallProgramReview({ ...award, decisionNumber: 'QĐ' }, 'Cần đối chiếu lại'));
  assert.equal(fetch.mock.callCount(), 0);
  await assert.rejects(recallProgramReview(team, 'Cần đối chiếu lại'), /Tải lại hồ sơ/);
  fetch.mock.mockImplementation(async () => { throw new Error('offline'); });
  await assert.rejects(recallProgramReview(team, 'Cần đối chiếu lại'), /offline/);
  for (const app of [team, award]) {
    const isTeam = 'tt01' in app;
    fetch.mock.mockImplementation(async () => Response.json({ success: true, data: app }));
    await assert.rejects(recallProgramReview(app, 'Cần đối chiếu lại'), /chưa xác nhận/);
    const result = { ...app, status: isTeam ? 'city_in_review' : 'under_review', cityRecallId: 'recall-1',
      cityReviewCompletedAt: undefined, committeeSubmittedAt: undefined };
    fetch.mock.mockImplementation(async () => Response.json({ success: true, data: { ...result, cityRecallId: undefined } }));
    await assert.rejects(recallProgramReview(app, 'Cần đối chiếu lại'), /chưa xác nhận/);
    fetch.mock.mockImplementation(async (path: RequestInfo | URL, init?: RequestInit) => {
      assert.ok(init);
      assert.equal(path, '/api/v2/portal/' + (isTeam ? 'collective' : 'white-bird') + '/applications/' + app.id + '/recall');
      assert.equal(init.method, 'POST');
      assert.deepEqual(JSON.parse(String(init.body)), {
        expectedUpdatedAt: app.updatedAt, expectedSubmittedRevision: 2, reason: 'Cần đối chiếu lại',
      });
      return Response.json({ success: true, data: result });
    });
    const saved = await recallProgramReview(app, ' Cần đối chiếu lại ');
    assert.deepEqual(saved, JSON.parse(JSON.stringify(result)));
  }
});

test('recalled programs retain evidence and carry the new token through regrading and resubmission', async t => {
  t.after(() => { setApiActorContext(null); resetExecutionModeOverride(); });
  const pending = pendingAward();
  const award = { ...pending, status: 'under_review' as const, cityRecallId: 'recall-9',
    requirements: { ...pending.requirements, wb02: { ...pending.requirements.wb02, evidenceFiles: team.tt01.evidenceFiles } } };
  const collective = { ...team, status: 'city_in_review' as const, cityRecallId: 'recall-TT' };
  assert.equal(isProgramAtCommittee(award), false);
  assert.equal(isProgramAtCommittee(collective), false);
  setApiActorContext(actor);
  cacheWhiteBirdApplication(award);
  cacheCollectiveApplication(collective);
  t.mock.method(globalThis, 'fetch', async (_: RequestInfo | URL, init?: RequestInit) => {
    const { application } = JSON.parse(String(init?.body));
    assert.equal(application.cityRecallId, application.id === team.id ? 'recall-TT' : 'recall-9');
    return Response.json({ success: true, data: application });
  });
  const officer = { name: 'Cán bộ', role: 'Thành phố' };
  await confirmCityRequirementJudgment(team.id, 'TT01', 'unsuitable', 'Đã đối chiếu', officer);
  await confirmWhiteBirdRequirementReview(award.id, 'WB02', 'rejected', 'Đã đối chiếu', officer.name);
  const teamResult = await confirmCityReviewCompletion(team.id, 'Trình lại', officer);
  const awardResult = await confirmWhiteBirdCommitteeSubmission(award.id, 'Trình lại', officer.name);
  assert.ok(teamResult.application && isProgramAtCommittee(teamResult.application));
  assert.ok(awardResult && isProgramAtCommittee(awardResult));
  assert.equal(teamResult.application.cityRequirementReviews?.TT01.judgment, 'unsuitable');
  assert.equal(awardResult.wb02Judgment, 'rejected');
  assert.deepEqual(teamResult.application.tt01.evidenceFiles, JSON.parse(JSON.stringify(team.tt01.evidenceFiles)));
  assert.deepEqual(awardResult.requirements.wb02.evidenceFiles, JSON.parse(JSON.stringify(award.requirements.wb02.evidenceFiles)));
});

test('a stale committee cannot record a local decision when the server rejects the recalled file', async t => {
  t.after(() => { setApiActorContext(null); resetExecutionModeOverride(); });
  const award = pendingAward();
  setApiActorContext({ ...actor, role: 'CITY_COMMITTEE' });
  cacheWhiteBirdApplication(award);
  cacheCollectiveApplication(team);
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ success: false, error: 'Đã thu hồi' }, { status: 409 }));
  const submitTeam = () => confirmCollectiveCommitteeDecision(team.id, 'recognized', 'Xét', { name: 'Hội đồng', role: 'Hội đồng' });
  const submitAward = () => confirmWhiteBirdCommitteeDecision(award.id, 'recognized', 'QĐ', 'Xét', 'Hội đồng');
  await assert.rejects(submitTeam(), /Đã thu hồi/);
  await assert.rejects(submitAward(), /Đã thu hồi/);
  assert.equal(getCollectiveApplicationById(team.id)?.status, 'city_review_completed');
  assert.equal(getAllWhiteBirdApplications().find(x => x.id === award.id)?.status, 'awaiting_committee');
  fetch.mock.mockImplementation(async (_: RequestInfo | URL, init?: RequestInit) => Response.json({
    success: true, data: JSON.parse(String(init?.body)).application,
  }));
  await submitTeam();
  await submitAward();
  assert.equal(getCollectiveApplicationById(team.id)?.status, 'finalized');
  assert.equal(getAllWhiteBirdApplications().find(x => x.id === award.id)?.status, 'recognized');
});
