import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkCityReviewCycle, isPendingCommittee, recallIndividualCityReview } from '../../src/modules/domainPortal/individualCityRecall';

test('legacy handoffs can be recalled, but a remaining submission date cannot reopen a decision', () => {
  const pending = { workflowStatus: 'under_review', committeeSummary: { submittedToCommitteeAt: 'before' } };
  assert.equal(isPendingCommittee(pending), true);
  assert.equal(isPendingCommittee({ ...pending, finalResultSummary: { outcome: null, isPublished: false } }), true);
  assert.equal(isPendingCommittee({ workflowStatus: 'under_review', reviewedCriteriaCount: 5 }), false);
  assert.equal(isPendingCommittee({ submittedToCommitteeAt: 'before' }), true);
  for (const workflowStatus of ['ready_for_finalization', 'finalized_recognized', 'finalized_not_recognized']) {
    assert.equal(isPendingCommittee({ ...pending, workflowStatus }), false);
  }
  for (const finalResultSummary of [{ outcome: 'recognized' }, { outcome: 'not_recognized' }, { isPublished: true }]) {
    assert.equal(isPendingCommittee({ ...pending, finalResultSummary }), false);
  }
  for (const app of [{ awardedAt: 'before' }, { decisionCode: 'signed' }, { reviewStage: 'COMPLETED' },
    { status: 'recognized' }, { status: 'not_recognized' }, { status: 'result_published' }]) {
    assert.equal(isPendingCommittee(pending, app), false);
  }
});

test('only legacy dossiers accept clients without a review cycle', () => {
  assert.doesNotThrow(() => checkCityReviewCycle({}, undefined));
  assert.throws(() => checkCityReviewCycle({ cityReviewCycle: 1 }, undefined), { code: 'CITY_REVIEW_CHANGED' });
});

test('an anonymous officer cannot recall a pending case', async () => {
  await assert.rejects(recallIndividualCityReview('one', {
    authenticated: false, id: 'no-session', role: 'CITY_OFFICER', name: 'Officer', email: '',
  }, {}), { status: 403 });
});
