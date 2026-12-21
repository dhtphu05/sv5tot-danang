import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PrismaCityWorkflowRepository } from '../../src/modules/cityWorkflow/prismaCityWorkflow.repository';
import { reopenCollectiveCityReviewSchema } from '../../src/modules/cityWorkflow/cityWorkflow.schemas';
import { recordDecisionSchema, reopenDecisionSchema } from '../../src/modules/committee/committee.schemas';
import { PrismaCommitteeRepository } from '../../src/modules/committee/prismaCommittee.repository';

test('relational collective recall and decisions require the version shown on screen', () => {
  for (const schema of [recordDecisionSchema, reopenDecisionSchema]) {
    const input = { applicationId: 'TT', track: 'COLLECTIVE', outcome: 'RECOGNIZED' };
    assert.equal(schema.safeParse(input).success, false);
    assert.equal(schema.safeParse({ ...input, track: 'INDIVIDUAL' }).success, true);
    const parsed = schema.parse({ ...input, expectedVersion: 3 });
    assert.ok(parsed.track === 'COLLECTIVE' && parsed.expectedVersion === 3);
  }
  const input = { reason: 'Rà soát kết quả', expectedVersion: 2 };
  assert.deepEqual(reopenCollectiveCityReviewSchema.parse(input), input);
  assert.equal(reopenCollectiveCityReviewSchema.safeParse({ ...input, reason: ' ' }).success, false);
  assert.equal(reopenCollectiveCityReviewSchema.safeParse({ reason: input.reason }).success, false);
});

test('individual officer cannot undo a decision, a published result or a previous recall', async t => {
  for (const [status, code] of [
    ['FINALIZED_RECOGNIZED', 'APPLICATION_ALREADY_COMPLETED'],
    ['FINALIZED_NOT_RECOGNIZED', 'APPLICATION_ALREADY_COMPLETED'],
    ['PUBLISHED', 'ALREADY_PUBLISHED'],
    ['CITY_IN_REVIEW', 'INVALID_WORKFLOW_STATE'],
  ]) {
    const app = { schoolForwardedAt: new Date(), currentReviewStage: 'COMMITTEE_FINALIZATION', cityWorkflowStatus: status };
    const db = { individualApplication: { findUnique: async () => app } };
    const service = new PrismaCityWorkflowRepository();
    t.mock.method(service as unknown as { getPrisma(): Promise<typeof db> }, 'getPrisma', async () => db);
    await assert.rejects(service.reopenIndividualReview('individual', 'officer'), { code });
  }
});

for (const track of ['INDIVIDUAL', 'COLLECTIVE'] as const) {
  test(track + ' stale committee actions stop before any decision writes when a recall wins', async t => {
    const update = t.mock.fn(async () => ({ count: 0 }));
    const tx = {
      individualApplication: { updateMany: update },
      collectiveApplication: { updateMany: update, findUnique: async () => ({ workflowStatus: 'CITY_IN_REVIEW' }) },
    };
    const db = { $transaction: (action: (client: typeof tx) => Promise<void>) => action(tx) };
    const service = new PrismaCommitteeRepository();
    t.mock.method(service as unknown as { getPrisma(): Promise<typeof db> }, 'getPrisma', async () => db);
    t.mock.method(service, 'getFinalResult', async () => null);
    const expected = { code: 'COMMITTEE_STATE_CHANGED' };
    await assert.rejects(service.recordDecision({
      track, applicationId: 'file', expectedVersion: 1, outcome: 'RECOGNIZED', decidedByUserId: 'user', decidedByNameSnapshot: 'Hội đồng',
    }), expected);
    await assert.rejects(service.reopenDecision({ track, applicationId: 'file', expectedVersion: 1, reopenedByUserId: 'user' }), expected);
    assert.equal(update.mock.callCount(), 2);
  });
}
