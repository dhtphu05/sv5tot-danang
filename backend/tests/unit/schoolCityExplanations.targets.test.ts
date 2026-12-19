import assert from 'node:assert/strict';
import test from 'node:test';
import type { RevisionTx } from '../../src/modules/applicationRevisions/revisionTypes';
import { findSchoolCityTarget, findSchoolCityTargets, indexSchoolCityTargets } from '../../src/modules/schoolCityExplanations/targets';

const batch = {
  id: 'batch', schoolReviewUnitId: 'unit-udn', selectedApplicationIds: ['APP1'],
  schoolReviewUnit: { officialName: 'Đại học Đà Nẵng' }, season: { id: 'season', isActive: true },
};
const individual = {
  id: 'row1', code: 'APP1', seasonId: 'season', unitId: 'unit-dut', batchId: 'batch', studentCode: 'sv',
  label: 'Sinh viên', stage: 'CITY_REVIEW', status: 'CITY_IN_REVIEW', completed: false, version: 2,
};

function mockTx(...results: unknown[]): RevisionTx {
  return {
    $queryRaw: async () => results.shift(),
    schoolForwardingBatch: { findMany: async () => [batch] },
  };
}

test('Batch lookup checks membership and canonical unit for each application, including UDN aliases', async () => {
  const rows = [
    individual,
    { ...individual, id: 'row2', code: 'APP2' },
    { ...individual, unitId: 'unit-tyd' },
    { ...individual, batchId: 'other-batch' },
    { ...individual, seasonId: 'other-season' },
  ];
  const targets = await findSchoolCityTargets(mockTx([{ hasPortal: false }], rows), 'INDIVIDUAL', ['APP1', 'APP2']);
  assert.equal(targets.length, 1);
  assert.equal(targets[0].unitId, 'unit-udn');
  assert.equal(targets[0].applicationId, 'APP1');
  assert.equal(targets[0].submittedRevision, 2);
  assert.equal(targets[0].isCityReview, true);
});

test('An outdated portal record cannot be mistaken for the last submitted individual revision', async () => {
  const app = { collection: 'student_application', key: 'APP1', payload: { submittedRevision: 1 } };
  const target = await findSchoolCityTarget(mockTx([{ hasPortal: true }], [individual], [app]), 'INDIVIDUAL', 'APP1');
  assert.equal(target, null);
});

test('Portal completion stops new requests even before the relational projection refreshes', async () => {
  const record = {
    collection: 'staff_record', key: 'APP1', payload: { currentReviewStage: 'CITY', workflowStatus: 'review_completed' },
  };
  const target = await findSchoolCityTarget(mockTx([{ hasPortal: true }], [individual], [record]), 'INDIVIDUAL', 'APP1');
  assert.equal(target?.isCityReview, false);
});

test('Collective and 9/1 inboxes reject a mismatched school snapshot or unforwarded batch', async () => {
  const review = { status: 'forwarded', seasonId: 'season', unitId: 'unit-udn', forwardingBatchId: 'batch' };
  for (const track of ['COLLECTIVE', 'WHITE_BIRD'] as const) {
    const status = track === 'COLLECTIVE' ? 'city_in_review' : 'submitted';
    const query = (overrides: Record<string, unknown>) => {
      const row = { key: 'APP1', payload: { id: 'APP1', status, schoolReview: review, ...overrides } };
      const db = mockTx([{ hasPortal: true }], ...(track === 'COLLECTIVE' ? [[]] : []), [row]);
      return findSchoolCityTarget(db, track, 'APP1');
    };
    assert.equal((await query({}))?.isCityReview, true);
    assert.equal(await query({ schoolReview: { ...review, status: 'recommended' } }), null);
    assert.equal(await query({ schoolReview: { ...review, unitId: 'unit-tyd' } }), null);
    assert.equal(await query({ schoolReviewUnitId: 'unit-tyd' }), null);
    assert.equal((await query({ status: 'awaiting_committee' }))?.isCityReview, false);
  }
});

test('Two backing stores sharing a key must not select an arbitrary collective even in the queue', async () => {
  const review = { status: 'forwarded', seasonId: 'season', unitId: 'unit-udn', forwardingBatchId: 'batch' };
  const collective = { ...individual, review, id: 'APP1', code: 'COL1', unitId: 'unit-udn' };
  const portal = { key: 'APP1', payload: { id: 'APP1', schoolReview: review, status: 'city_in_review' } };
  const db = () => mockTx([{ hasPortal: true }], [collective], [portal]);
  assert.equal(await findSchoolCityTarget(db(), 'COLLECTIVE', 'APP1'), null);
  const both = await findSchoolCityTargets(db(), 'COLLECTIVE', ['APP1']);
  assert.equal(both.length, 2);
  assert.equal(indexSchoolCityTargets(both).get('APP1'), null);
});
