import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cacheWhiteBirdApplication, createWhiteBirdApplication, getAllWhiteBirdApplications } from '../components/white-bird/whiteBirdStore';
import { returnDemoSchoolSupplement } from '../entities/application/programSchoolReview';
import {
  confirmProgramBatch,
  getProgramBatch,
  loadProgramReviews,
  saveProgramBatchDraft,
  saveProgramReview,
  uploadProgramDecisionFile,
} from '../staff/components/school/programReviewApi';
import { cacheCollectiveApplication, getAllCollectiveApplications } from '../staff/collectiveStore';
import {
  eligibleProgramSelection,
  normalizeWhiteBirdReview,
  type ProgramReviewApplication,
} from '../staff/components/school/programReviewData';

const schoolReview: ProgramReviewApplication['schoolReview'] = {
  seasonId: 'season-2025-2026',
  unitId: 'unit-udn',
  status: 'recommended',
  version: 1,
  criteria: {},
  submittedAt: '2026-10-10T01:00:00.000Z',
};

test('WB03 is optional for an Ươm mầm dossier and required for Truyền lửa', () => {
  const base = { id: 'WB-1', nominationTitle: 'Hồ sơ 9/1', schoolReview };
  const optional = normalizeWhiteBirdReview({ ...base, category: 'UOM_MAM' });
  const required = normalizeWhiteBirdReview({ ...base, category: 'TRUYEN_LUA' });

  assert.deepEqual(optional.criteria.map(({ id, optional }) => [id, optional]), [
    ['WB01', false], ['WB02', false], ['WB03', true],
  ]);
  assert.deepEqual(required.criteria.map(({ id, optional }) => [id, optional]), [
    ['WB01', false], ['WB02', false], ['WB03', false],
  ]);
});

test('batch selection retains only unique, still-recommended dossiers without an active supplement', () => {
  const createRecord = (id: string, status: typeof schoolReview.status): ProgramReviewApplication => ({
    id, code: id, title: id, institutionName: '', preparerName: '', source: 'portal', criteria: [],
    schoolReview: { ...schoolReview, status },
  });
  const records = [
    createRecord('a', 'recommended'),
    createRecord('b', 'supplement_requested'),
    createRecord('c', 'forwarded'),
    createRecord('d', 'not_recommended'),
    {
      ...createRecord('e', 'recommended'),
      schoolReview: {
        ...schoolReview,
        supplement: { criteria: ['WB01'], note: 'Bổ sung văn bản', requestedAt: schoolReview.submittedAt },
      },
    },
  ];

  assert.deepEqual(eligibleProgramSelection(records, ['a', 'a', 'b', 'c', 'd', 'e', 'unknown']), ['a']);
});

test('demo collective returns to the unit after supplementation and reaches the city once from its PDF batch', async () => {
  const scope = { track: 'COLLECTIVE' as const, unitId: 'unit-udn', seasonId: 'season-2025-2026' };
  const fixture = getAllCollectiveApplications()[0];
  const id = 'COL-PROGRAM-UI-REVIEW';
  const application = () => getAllCollectiveApplications().find((app) => app.id === id)!;
  cacheCollectiveApplication({ ...fixture, id, status: 'school_review', schoolReview: { ...schoolReview, status: 'pending' } });

  const pending = (await loadProgramReviews(scope)).find((app) => app.id === id)!;
  const supplement = await saveProgramReview(scope, pending, { action: 'request_supplement', criteria: ['TT01'], note: 'Bổ sung quyết định cấp Trường.' });
  assert.equal(supplement.status, 'supplement_requested');
  await assert.rejects(saveProgramReview(scope, pending, { action: 'criterion', criterion: 'TT01', judgment: 'met' }), /hồ sơ đã thay đổi/i);
  assert.equal((await loadProgramReviews({ ...scope, unitId: 'unit-dtu' })).some((app) => app.id === id), false);

  cacheCollectiveApplication({ ...application(), schoolReview: returnDemoSchoolSupplement(supplement, '2026-10-11T01:00:00.000Z') });
  let app = (await loadProgramReviews(scope)).find((record) => record.id === id)!;
  assert.equal(app.schoolReview.status, 'supplement_returned');
  for (const { id: criterion } of app.criteria) {
    const review = await saveProgramReview(scope, app, { action: 'criterion', criterion, judgment: 'met' });
    app = { ...app, schoolReview: review };
  }
  await saveProgramReview(scope, app, { action: 'complete', recommendation: 'recommended' });
  assert.equal(application().status, 'school_review');

  const draft = await saveProgramBatchDraft(scope, [id], 'Công văn tập thể');
  await assert.rejects(confirmProgramBatch(scope, draft, 'test-confirm'), /công văn đã thay đổi/i);
  const attached = await uploadProgramDecisionFile(scope, new File(['%PDF-1.7'], 'cong-van.pdf', { type: 'application/pdf' }), draft);
  await confirmProgramBatch(scope, attached, 'test-confirm');
  await confirmProgramBatch(scope, attached, 'test-confirm');
  assert.equal((await getProgramBatch(scope))?.status, 'FORWARDED');
  assert.equal((await getProgramBatch({ ...scope, track: 'WHITE_BIRD' })), null);
  assert.equal(application().status, 'city_unassigned');
  assert.equal(application().schoolReview?.forwardingBatchId, attached.id);
});

test('demo 9/1 batches can forward Ươm mầm independently after evaluating its two required components', async () => {
  const scope = { track: 'WHITE_BIRD' as const, unitId: 'unit-udn', seasonId: 'season-2025-2026' };
  const created = createWhiteBirdApplication({ category: 'UOM_MAM', nomineeType: 'INDIVIDUAL', nomineeName: 'Hồ sơ kiểm thử' });
  cacheWhiteBirdApplication({ ...created, status: 'school_review', schoolReview: { ...schoolReview, status: 'pending' } });
  let app = (await loadProgramReviews(scope)).find(({ id }) => id === created.id)!;
  for (const { id: criterion } of app.criteria.filter(({ optional }) => !optional)) {
    const review = await saveProgramReview(scope, app, { action: 'criterion', criterion, judgment: 'met' });
    app = { ...app, schoolReview: review };
  }
  await saveProgramReview(scope, app, { action: 'complete', recommendation: 'recommended' });

  const draft = await saveProgramBatchDraft(scope, [created.id], 'Công văn Giải thưởng 9/1');
  const attached = await uploadProgramDecisionFile(scope, new File(['%PDF-1.7'], 'cong-van-9-1.pdf', { type: 'application/pdf' }), draft);
  await confirmProgramBatch(scope, attached, 'test-confirm-9-1');

  const result = getAllWhiteBirdApplications().find(({ id }) => id === created.id);
  assert.equal(result?.status, 'submitted');
  assert.equal(result?.schoolReview?.status, 'forwarded');
  assert.equal(result?.schoolReview?.criteria.WB03, undefined);
});
