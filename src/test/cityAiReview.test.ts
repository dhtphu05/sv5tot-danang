import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { setApiActorContext } from '../shared/api/httpClient';
import { resetExecutionModeOverride, setExecutionMode } from '../shared/config/executionMode';
import {
  buildLocalFallbackOcr, evaluateCriterionHolisticConditions, evaluateDeclarationQuickInsight, extractVolunteerDaysFromDeclaration, getExactEvidenceOcrResult, subscribeCopilotOcrUpdates,
} from '../shared/api/copilotApi';
import { evaluateApplicationPreliminaryVerdict } from '../features/ai-review-copilot/copilotAggregation';
import { STAFF_DEMO_USERS } from '../staff/fixtures/staffDataset';
import { buildCollectiveTableColumns, buildIndividualApplicationTableColumns } from '../widgets/staff-backoffice/staffTableColumns';
import { OfficerReviewAiQuietSection } from '../widgets/officer-review/OfficerReviewAiQuietSection';
import { CityAiPanel, CityAiFile } from '../staff/components/review/CityAiPanel';
import { CityAiContext, getCityAiReview, indexCityAiReview, watchCityAiReview, type CityAiReviewData } from '../staff/components/review/CityAiReview';

const actor = { role: 'CITY_OFFICER', userId: 'city', token: 'mock' };
const location = { evidenceId: 'f', fileName: 'file.pdf', criterionCode: 'ETHICS', requirementId: 'r', declarationId: 'd' };
const ocr = { ...buildLocalFallbackOcr(location), discrepancyNote: '', isReadable: true, extractedStudentName: 'Mẫu', numericMetric: 2, extractedValue: 'Kiểm tra dữ liệu mẫu',
  aiSource: 'openai', matchWithDeclaration: 'matched', hasRedStampOrSignature: 'verified' } as const;
const request = { actorId: 'city', track: 'INDIVIDUAL', applicationId: 'APP/1', submittedRevision: 3 } as const;
const data: CityAiReviewData = {
  enabled: true, track: request.track, applicationId: request.applicationId, submittedRevision: 3,
  total: 3, ready: 1, failed: 1, pending: 1, items: [
    { ...location, status: 'READY', result: { ocr, preliminaryStatus: 'preliminary_meets', summary: 'Kết quả <b>mẫu</b>' } },
    { ...location, declarationId: 'd2', status: 'PENDING' },
    { ...location, declarationId: 'd3', status: 'FAILED' },
  ],
};

test('real city review loads one authenticated dossier, retries only explicitly and never hydrates the global cache', async (t) => {
  setExecutionMode('BACKEND');
  setApiActorContext(actor);
  t.after(() => { setApiActorContext(null); resetExecutionModeOverride(); });
  const calls: string[] = [];
  let response: unknown = data;
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    calls.push([options.method, url].join(' '));
    assert.equal(new Headers(options.headers).get('authorization'), 'Bearer mock');
    return Response.json({ success: true, data: response });
  });
  subscribeCopilotOcrUpdates(() => {})();
  assert.deepEqual(await getCityAiReview(request), data);
  await getCityAiReview(request, true);
  assert.deepEqual(calls, ['GET /api/v2/city-ai/INDIVIDUAL/APP%2F1', 'POST /api/v2/city-ai/INDIVIDUAL/APP%2F1/retry']);
  assert.equal(getExactEvidenceOcrResult('f'), undefined);
  for (const track of ['COLLECTIVE', 'WHITE_BIRD'] as const) {
    response = { ...data, track };
    assert.deepEqual(await getCityAiReview({ ...request, track }), response);
    assert.match(calls.at(-1)!, new RegExp(track));
  }
  response = { enabled: false };
  assert.equal(await getCityAiReview(request), undefined);
  const before = calls.length;
  setApiActorContext({ ...actor, role: 'SCHOOL_OFFICER' });
  assert.equal(await getCityAiReview(request), undefined);
  setApiActorContext({ ...actor, userId: 'other' });
  assert.equal(await getCityAiReview(request, true), undefined);
  setApiActorContext(actor);
  setExecutionMode('DEMO');
  assert.equal(await getCityAiReview(request), undefined);
  assert.equal(calls.length, before);
});

test('stale, mismatched or inaccessible records cannot display OCR from another dossier', async (t) => {
  setExecutionMode('BACKEND');
  setApiActorContext(actor);
  t.after(() => { setApiActorContext(null); resetExecutionModeOverride(); });
  let response = data;
  t.mock.method(globalThis, 'fetch', async () => Response.json({ success: true, data: response }));
  for (const diff of [{ applicationId: 'other' }, { submittedRevision: 4 }, { track: 'COLLECTIVE' as const }]) {
    response = { ...data, ...diff };
    await assert.rejects(getCityAiReview(request));
  }
  response = { ...data, items: [{ ...data.items[0], evidenceId: 'another' }] };
  await assert.rejects(getCityAiReview(request));
  t.mock.method(globalThis, 'fetch', async () => Response.json({ success: false }, { status: 404 }));
  assert.equal(await getCityAiReview(request), undefined);
});

test('one reused file is matched by criterion, requirement, declaration and file ID in AI and in review', () => {
  const lookup = indexCityAiReview(data.items);
  const params = { criterionId: 'ethics', requirementId: 'r', declarationId: 'd', requirementTitle: 'Yêu cầu',
    declaredValue: 'Kê khai', evidenceFiles: [{ id: 'f', name: 'file.pdf' }], lookup };
  assert.equal(evaluateDeclarationQuickInsight(params).aiSource, 'openai');
  for (const diff of [{ declarationId: 'd2' }, { declarationId: 'd3' }, { requirementId: 'other' },
    { criterionId: 'academic' }, { evidenceFiles: [{ id: 'other', name: 'file.pdf' }] }]) {
    assert.equal(evaluateDeclarationQuickInsight({ ...params, ...diff }).aiSource, 'rule_engine');
  }
  assert.equal(getExactEvidenceOcrResult('f'), undefined);
});

test('panel shows advisory results, pending and failed files, escapes text, supports retry without grading', () => {
  const render = (status: Partial<Parameters<typeof CityAiPanel>[0]['review']>) => renderToStaticMarkup(createElement(CityAiPanel, {
    review: { refresh() {}, ...status },
  }));
  assert.equal(render({}), '');
  assert.match(render({ loading: true }), /Đang tải/);
  assert.match(render({ error: true }), /Tải lại/);
  const html = render({ data });
  assert.match(html, /Đã phân tích 1\/3 minh chứng/);
  assert.match(html, /Kết quả &lt;b&gt;mẫu&lt;\/b&gt;/);
  assert.match(html, /1 đang xử lý/);
  assert.match(html, /Thử lại tệp lỗi/);
  assert.doesNotMatch(html, /type="submit"|type="file"/);
  assert.doesNotMatch(render({ data: { ...data, retryable: 0 } }), /Thử lại tệp lỗi/);
  const ready = render({ data: { ...data, items: [data.items[0]], ready: 1, failed: 0, pending: 0, total: 1 } });
  assert.doesNotMatch(ready, /Thử lại tệp lỗi|đang xử lý/);
});

test('visible pending reviews back off until progress resumes, pause in hidden tabs and cancel on navigation', async (t) => {
  setExecutionMode('BACKEND');
  setApiActorContext(actor);
  const doc = Object.assign(new EventTarget(), { hidden: false });
  const timers = new Map<number, () => void>();
  const windowMock = {
    setTimeout(callback: () => void, delay: number) { timers.set(delay, callback); return delay; },
    clearTimeout(id: number) { timers.delete(id); },
  };
  // getApiActorContext falls back to its in-memory value if storage is unavailable.
  Object.assign(globalThis, { document: doc, window: windowMock });
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'window');
    Reflect.deleteProperty(globalThis, 'document');
    setApiActorContext(null);
    resetExecutionModeOverride();
  });
  let pending = 3;
  let pauseReason: string | undefined;
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    requests++;
    return Response.json({ success: true, data: { ...data, pending, pauseReason } });
  });
  const tick = () => new Promise(resolve => setImmediate(resolve));
  let refresh!: (retry?: boolean) => void;
  const stop = watchCityAiReview(request, state => { refresh = state.refresh; });
  await tick();
  for (const delay of [15_000, 30_000, 60_000, 60_000]) {
    assert.deepEqual([...timers.keys()], [delay]);
    timers.get(delay)!();
    await tick();
  }
  doc.hidden = true;
  doc.dispatchEvent(new Event('visibilitychange'));
  assert.equal(timers.size, 0);
  assert.equal(requests, 5);
  pending = 2;
  doc.hidden = false;
  doc.dispatchEvent(new Event('visibilitychange'));
  await tick();
  assert.equal(requests, 6);
  assert.deepEqual([...timers.keys()], [15_000]);
  pauseReason = 'BUDGET';
  timers.get(15_000)!();
  await tick();
  assert.deepEqual([...timers.keys()], [300_000]);
  refresh(true);
  await tick();
  assert.equal(requests, 7);
  stop();
  assert.equal(timers.size, 0);
  doc.dispatchEvent(new Event('visibilitychange'));
  await tick();
  assert.equal(requests, 7);
});

test('the viewer and declaration respect server warnings even if the OCR fields appear to match', () => {
  const item = { ...data.items[0], result: {
    ocr, preliminaryStatus: 'insufficient_evidence' as const, summary: 'Mã sinh viên không khớp.',
  } };
  const lookup = indexCityAiReview([item]);
  const decision = evaluateDeclarationQuickInsight({
    criterionId: 'ethics', requirementId: 'r', declarationId: 'd', requirementTitle: 'Yêu cầu',
    declaredValue: 'Kê khai', evidenceFiles: [{ id: 'f', name: 'file.pdf' }], lookup,
  });
  assert.equal(decision.status, 'insufficient_evidence');
  assert.match(decision.reasonText, /không khớp/);
  assert.equal(ocr.matchWithDeclaration, 'matched');
  const render = (declarationId: string) => renderToStaticMarkup(createElement(CityAiContext.Provider, {
    value: { data: { ...data, items: [item, ...data.items.slice(1)] }, lookup, refresh() {} },
  }, createElement(CityAiFile, { ...location, declarationId })));
  assert.match(render('d'), /không khớp/);
  assert.match(render('d2'), /Đang xử lý/);
  assert.equal(render('missing'), '');
});

test('a delayed result is discarded after changing officer accounts', async (t) => {
  setExecutionMode('BACKEND');
  setApiActorContext(actor);
  t.after(() => { setApiActorContext(null); resetExecutionModeOverride(); });
  let respond!: (response: Response) => void;
  t.mock.method(globalThis, 'fetch', () => new Promise<Response>(resolve => { respond = resolve; }));
  const pending = getCityAiReview(request);
  setApiActorContext({ ...actor, userId: 'next' });
  respond(Response.json({ success: true, data }));
  assert.equal(await pending, undefined);
});

test('paused reviews explain the cause and allow manual review without offering retries or claiming work is running', () => {
  for (const [pauseReason, label] of [
    ['BUDGET', 'ngân sách'], ['PROVIDER', 'dịch vụ'], ['WORKER', 'tiến trình nền'],
  ] as const) {
    const html = renderToStaticMarkup(createElement(CityAiPanel, { review: { data: { ...data, pauseReason }, refresh() {} } }));
    assert.ok(html.includes(label));
    assert.match(html, /Bạn vẫn có thể thẩm định/);
    assert.match(html, /Kết quả &lt;b&gt;mẫu/);
    assert.doesNotMatch(html, /Thử lại tệp lỗi|đang xử lý/i);
  }
});

test('real reviews show file progress without unsupported criterion scores, day totals or bulk approvals', (t) => {
  setExecutionMode('BACKEND');
  t.after(resetExecutionModeOverride);
  const verdict = evaluateApplicationPreliminaryVerdict({ applicationId: request.applicationId, studentApp: { criteria: [] } });
  const render = () => renderToStaticMarkup(createElement(OfficerReviewAiQuietSection, {
    verdict, onOpenDetailedSummary() {}, completedCriteriaCount: 0, validUnreviewedDeclarationsCount: 4,
    onBatchAcceptValidDeclarations() {}, onReanalyzeAllEvidence() {},
  }));
  const panel = renderToStaticMarkup(createElement(CityAiPanel, { review: { data, refresh() {} } }));
  assert.match(panel, /tham khảo/i);
  assert.match(panel, /Đã phân tích 1\/3/);
  assert.doesNotMatch(panel + render(), /[0-5]\/5|0 ngày|Áp dụng Đạt|Phân tích lại|Tự động đánh dấu|Báo cáo chi tiết/);
  setExecutionMode('DEMO');
  assert.match(render(), /0\/5/);
});

test('the three programs never show a positive advisory when raw evidence contradicts a positive flag', (t) => {
  setExecutionMode('BACKEND');
  t.after(resetExecutionModeOverride);
  for (const track of ['INDIVIDUAL', 'COLLECTIVE', 'WHITE_BIRD'] as const) {
    for (const fields of [
      { aiSource: 'rule_engine' }, { isReadable: false }, { extractedValue: ' ' },
      { matchWithDeclaration: 'mismatch' }, { hasRedStampOrSignature: 'unclear' }, { discrepancyNote: 'Sai mã sinh viên' },
    ] as const) {
      const item = { ...data.items[0], result: { ...data.items[0].result!, ocr: { ...ocr, ...fields } } };
      const html = renderToStaticMarkup(createElement(CityAiPanel, {
        review: { data: { ...data, items: [item], track }, refresh() {} },
      }));
      assert.match(html, /Cần kiểm tra thêm/);
      assert.doesNotMatch(html, /Khớp sơ bộ|Đạt sơ bộ/);
      const insight = evaluateDeclarationQuickInsight({
        criterionId: 'ethics', requirementId: 'r', declarationId: 'd', requirementTitle: 'Yêu cầu',
        declaredValue: 'Kê khai', evidenceFiles: [{ id: 'f', name: 'file.pdf' }], lookup: indexCityAiReview([item]),
      });
      assert.equal(insight.status, 'insufficient_evidence');
    }
  }
});

test('declarations cannot substitute for OCR or inflate volunteer days by counting one proof twice', (t) => {
  setExecutionMode('BACKEND');
  t.after(resetExecutionModeOverride);
  const decl = { id: 'd', value: 'Hiến máu 5 ngày', metadata: { days: 5 }, evidenceFiles: [{ id: 'f', name: 'activity.pdf' }] };
  const result = extractVolunteerDaysFromDeclaration(decl, undefined, () => ({ ...ocr, numericMetric: undefined }));
  assert.equal(result.days, 0);
  assert.equal(result.isEvidenceValid, false);
  const app = { criteria: [{ id: 'volunteer', requirements: [{
    id: 'volunteer-activities', declarations: [decl, { ...decl, id: 'd2' }],
  }] }] };
  const criterion = evaluateCriterionHolisticConditions('volunteer', app, () => ({ ...ocr, numericMetric: 3 }));
  assert.equal(criterion.verdict, 'insufficient_evidence');
});

test('the declaration uses only the server assessment for the exact file and ignores misleading declared numbers', () => {
  const input = {
    criterionId: 'academic', requirementId: 'academic-gpa', declarationId: 'd', requirementTitle: 'GPA',
    declaredValue: '3.99/4', evidenceFiles: [{ id: 'f', name: 'file.pdf' }],
  };
  const foreign = evaluateDeclarationQuickInsight({ ...input, lookup: () => ({ ...ocr, evidenceId: 'other' }) });
  assert.equal(foreign.status, 'insufficient_evidence');
  assert.doesNotMatch(foreign.extractedText, /Kiểm tra dữ liệu mẫu/);
  const flagged = evaluateDeclarationQuickInsight({ ...input, lookup: () => ({ ...ocr, discrepancyNote: 'Sai họ tên' }) });
  assert.equal(flagged.status, 'insufficient_evidence');
  assert.equal(flagged.reasonText, 'Sai họ tên');
  const valid = evaluateDeclarationQuickInsight({ ...input, lookup: () => ({ ...ocr, numericMetric: 3.5 }) });
  assert.equal(valid.status, 'preliminary_meets');
});

test('real city lists keep every manual review column and omit the simulated AI rollup without requesting data', (t) => {
  t.after(resetExecutionModeOverride);
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('Unexpected list request'); });
  const columns = () => [
    buildIndividualApplicationTableColumns({ isManager: false, isOfficer: true, onOpenApplicationReview() {} }),
    buildCollectiveTableColumns({ isManager: false, currentUser: STAFF_DEMO_USERS.CITY_OFFICER, onOpenCollectiveWorkspace() {} }),
  ].map(list => list.map(column => column.key));
  setExecutionMode('DEMO');
  const demo = columns();
  assert.ok(demo.every(list => list.includes('aiPreliminary')));
  setExecutionMode('BACKEND');
  assert.deepEqual(columns(), demo.map(list => list.filter(key => key !== 'aiPreliminary')));
  assert.equal(fetch.mock.callCount(), 0);
});
