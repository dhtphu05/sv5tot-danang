import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  completeRelationalCityReview,
  isRelationalCityCollective,
  loadRelationalCityCollectives,
  loadRelationalCityDetail,
  projectRelationalCityCollective,
  saveRelationalCityJudgment,
  type RelationalCityDetail,
} from '../staff/components/review/relationalCollectiveCity';
import { mergeCollectiveCityRows } from '../widgets/staff-backoffice/useWaitingProgramApplications';

const detail: RelationalCityDetail = {
  application: {
    id: 'relational-collective-id', applicationCode: 'TT-2026-001', seasonId: 'season-2025-2026',
    institutionId: 'inst-dut', institutionName: 'Đại học Bách khoa', schoolReviewUnitId: 'unit-udn',
    collectiveUnitId: 'chi-hoi-1', collectiveNameSnapshot: 'Chi hội 1', collectiveTypeSnapshot: 'CHI_HOI',
    preparerUserId: 'student', academicYear: '2025–2026', totalMembers: 30, participatingMembers: 30,
    recognizedMembers: 7, tt01IsSchoolRecognized: true, tt04ViolationStatus: 'NO_VIOLATIONS',
    workflowStatus: 'CITY_UNASSIGNED', version: 3, openSupplementCount: 0,
    createdAt: '2026-11-01T04:00:00.000Z', updatedAt: '2026-11-15T04:00:00.000Z',
    schoolReview: {
      seasonId: 'season-2025-2026', unitId: 'unit-udn', status: 'forwarded', version: 2, criteria: {},
      submittedAt: '2026-11-03T04:00:00.000Z', forwardedAt: '2026-11-15T04:00:00.000Z', forwardingBatchId: 'batch-1',
    },
  },
  requirements: [{ requirementCode: 'TT01', tt01DecisionNumber: '01/QĐ', evidenceLinks: [{ evidenceObjectId: 'file-id', fileName: 'qd.pdf', mimeType: 'application/pdf' }] }],
};

test('projects only City-eligible Prisma applications and preserves school and City dates', () => {
  assert.equal(projectRelationalCityCollective({ ...detail, application: { ...detail.application, workflowStatus: 'SCHOOL_REVIEW' } }), null);
  assert.equal(projectRelationalCityCollective({ ...detail, application: { ...detail.application, schoolReview: { ...detail.application.schoolReview!, status: 'recommended' } } }), null);
  const result = projectRelationalCityCollective(detail)!;
  assert.ok(isRelationalCityCollective(result));
  assert.equal(result.relationalCityRecord.applicationCode, 'TT-2026-001');
  assert.equal(result.submittedAt, '2026-11-15T04:00:00.000Z');
  assert.equal(result.schoolReview?.submittedAt, '2026-11-03T04:00:00.000Z');
  assert.equal(result.tt01.evidenceFiles[0].id, 'file-id');
});

test('projects a published non-recognition and the latest City judgment separately from school evaluation', () => {
  const result = projectRelationalCityCollective({
    ...detail,
    application: { ...detail.application, workflowStatus: 'PUBLISHED' },
    cityRequirementJudgments: [{ requirementCode: 'TT03', judgmentStatus: 'UNSUITABLE', reviewerNote: 'Nhận xét cấp Thành phố' }],
    finalResult: { outcome: 'NOT_RECOGNIZED', isPublished: true, decisionNumberSnapshot: '12/QĐ' },
  })!;
  assert.equal(result.status, 'published');
  assert.equal(result.cityRequirementReviews.TT03.judgment, 'unsuitable');
  assert.equal(result.committeeOutcome, 'not_recognized');
  assert.equal(result.finalResult?.decisionNumber, '12/QĐ');
  assert.deepEqual(result.schoolReview?.criteria, {});
});

test('a forwarded Collective supersedes a pending Portal copy keyed by its application code', () => {
  const forwarded = projectRelationalCityCollective(detail)!;
  const { relationalCityRecord, ...portalCopy } = forwarded;
  const pending = { ...portalCopy, id: relationalCityRecord.applicationCode, status: 'school_review' as const, cityReviewReadOnly: true };
  const unrelated = { ...pending, id: 'another-collective' };
  assert.deepEqual(mergeCollectiveCityRows([forwarded], [pending, unrelated]), [forwarded, unrelated]);
});

test('pending relational dossiers keep their school submission and load without judgment queries', async (context) => {
  const pending: RelationalCityDetail = {
    ...detail,
    application: {
      ...detail.application,
      cityReviewReadOnly: true,
      workflowStatus: 'SCHOOL_REVIEW',
      schoolReview: {
        ...detail.application.schoolReview!, status: 'recommended', forwardingBatchId: undefined, forwardedAt: undefined,
      },
    },
  };
  const calls: string[] = [];
  context.mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    const data = url.endsWith('/city-review?includeWaiting=true') ? [pending] : pending;
    return new Response(JSON.stringify({ success: true, data }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });

  const [app] = await loadRelationalCityCollectives(undefined, { includeWaiting: true });
  assert.equal(app.status, 'school_review');
  assert.equal(app.cityReviewReadOnly, true);
  assert.equal(app.submittedAt, '2026-11-03T04:00:00.000Z');
  assert.equal(app.tt01.evidenceFiles[0].id, 'file-id');
  await loadRelationalCityDetail(app.id);
  assert.deepEqual(calls, [
    '/api/v2/collective-applications/city-review?includeWaiting=true',
    '/api/v2/collective-applications/relational-collective-id',
  ]);
});

test('City intake and workspace use the relational routes with the collective track and expected version', async (context) => {
  const calls: Array<{ url: string; method?: string; body?: BodyInit | null }> = [];
  const judgments = [{ requirementCode: 'TT01', judgmentStatus: 'SUITABLE' }];
  context.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, method: init?.method, body: init?.body });
    const data = url.includes('/city-review?') ? [detail] : url.endsWith('/collective-judgments') ? { judgments } : url.includes('/result?') ? { result: null } : detail;
    return new Response(JSON.stringify({ success: true, data }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });

  const list = await loadRelationalCityCollectives('season-2025-2026');
  assert.equal(list[0].id, detail.application.id);
  const loaded = await loadRelationalCityDetail(list[0].id);
  assert.deepEqual(loaded.cityRequirementJudgments, judgments);
  await saveRelationalCityJudgment(list[0].id, 'TT01', 'SUITABLE', 'Phù hợp');
  await completeRelationalCityReview(list[0].id, loaded.application.version, 'Đủ thành phần');

  assert.ok(calls.some(({ url }) => url.endsWith('/api/v2/collective-applications/city-review?seasonId=season-2025-2026')));
  const save = calls.find(({ method }) => method === 'PUT');
  assert.ok(save?.url.endsWith('/collective-judgments/TT01'));
  assert.deepEqual(JSON.parse(String(save?.body)), { judgmentStatus: 'SUITABLE', reviewerNote: 'Phù hợp' });
  const completion = calls.find(({ method }) => method === 'POST');
  assert.ok(completion?.url.endsWith('/complete?track=COLLECTIVE'));
  assert.deepEqual(JSON.parse(String(completion?.body)), { expectedVersion: 3, summaryNote: 'Đủ thành phần' });
});
