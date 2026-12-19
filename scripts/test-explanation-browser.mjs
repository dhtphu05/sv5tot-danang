// Build with VITE_EXECUTION_MODE=BACKEND VITE_API_BASE_URL='' VITE_DEMO_MODE=false, then
// run with "node --import tsx scripts/test-explanation-browser.mjs".
// PLAYWRIGHT_CORE can point to an installed playwright-core/index.mjs. CHROME_PATH overrides Chromium.
// Every browser request is intercepted. Only local bundles, synthetic fixtures and simulated API responses are served.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { STAFF_APPLICATIONS_DATASET, STAFF_DEMO_USERS } from '../src/staff/fixtures/staffDataset.ts';
import { DEMO_ASSIGNED_COLLECTIVE_APPLICATION } from '../src/staff/collective/collectiveFixtures.ts';
import { createWhiteBirdApplication } from '../src/components/white-bird/whiteBirdStore.ts';
import { buildFallbackBundleForStaffRecord } from '../src/staff/fixtures/officer/scenarioBundles.ts';

const { chromium } = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const dist = process.env.TEST_DIST || 'dist';
const url = 'http://127.0.0.1:48721';
const index = readFileSync(join(dist, 'index.html'));
const api = '/api/v2/school-city-explanations';
const aiApi = '/api/v2/city-ai/';
const retryPath = aiApi + 'INDIVIDUAL/CN-1/retry';
const aiCases = {
  'CN-1': {
    track: 'INDIVIDUAL', criterionCode: 'ETHICS', evidenceId: 'file-cn-1',
    detail: '/portal/individual/applications/CN-1/review-workspace?view=compact',
  },
  'TT-1': {
    track: 'COLLECTIVE', criterionCode: 'TT01', evidenceId: 'file-tt',
    detail: '/portal/collective/applications/TT-1',
  },
  'TT-2': {
    track: 'COLLECTIVE', criterionCode: 'TT03', evidenceId: 'file-rel',
    detail: '/collective-applications/TT-2',
  },
  'GT-1': {
    track: 'WHITE_BIRD', criterionCode: 'WB03', evidenceId: 'file-gt',
    detail: '/portal/white-bird/applications/GT-1',
  },
};
const flags = { enabled: false, failOnce: false };
const paths = { 'CN-1': 'applications', 'TT-1': 'collective', 'TT-2': 'collective', 'GT-1': 'white-bird' };
const review = (id) => '/staff/' + paths[id] + '/' + id + '/review';
const proof = (id, name = id + '.png') => ({
  id,
  name,
  fileType: 'png',
  size: '1 KB',
  status: 'ready',
  uploadedAt: '10/12/2026',
});
const applicant = {
  ...STAFF_APPLICATIONS_DATASET[1],
  currentReviewStage: 'CITY',
  schoolPreliminaryStatus: 'forwarded_to_city',
  cityReviewReadOnly: false,
  workflowStatus: 'assigned_not_started',
  criteriaReview: [],
  reviewedCriteriaCount: 0,
  submittedRevision: 3,
  applicationId: 'CN-1',
  student: { ...STAFF_APPLICATIONS_DATASET[1].student, studentCode: 'QA1001', fullName: 'Cá nhân mẫu' },
};
const { studentApp, workspaceState } = buildFallbackBundleForStaffRecord(applicant);
studentApp.submittedRevision = applicant.submittedRevision;
studentApp.reviewStage = applicant.currentReviewStage;
const req = studentApp.criteria[0].requirements[0];
req.declarations = [1, 2].map((i) => ({
  ...req.declarations[0],
  id: 'decl-' + i,
  value: 'Kê khai thử ' + i,
  evidenceFiles: [proof('file-cn-' + i, 'Trung_ten.png')],
}));
studentApp.otherAchievements = [
  { id: 'extra', value: 'Thành tích bổ sung mẫu', evidenceFiles: [proof('file-extra')], status: 'ready' },
];
const team = {
  ...DEMO_ASSIGNED_COLLECTIVE_APPLICATION,
  submittedRevision: 3,
  id: 'TT-1',
  collectiveName: 'Chi hội mẫu',
  tt01: { ...DEMO_ASSIGNED_COLLECTIVE_APPLICATION.tt01, evidenceFiles: [proof('file-tt')] },
};
const award = {
  ...createWhiteBirdApplication({ nomineeName: 'Đề cử mẫu', nomineeType: 'INDIVIDUAL', category: 'TRUYEN_LUA' }),
  status: 'submitted',
  submittedRevision: 3,
  id: 'GT-1',
};
award.requirements.wb03.evidenceFiles = [proof('file-gt')];
const relational = {
  application: {
    id: 'TT-2',
    applicationCode: 'TT-2026-002',
    seasonId: 'season-2025-2026',
    institutionId: 'inst-dut',
    institutionName: 'Trường mẫu',
    schoolReviewUnitId: 'unit-udn',
    collectiveUnitId: 'chi-hoi-1',
    collectiveNameSnapshot: 'Chi hội hai',
    collectiveTypeSnapshot: 'CHI_HOI',
    preparerUserId: 'student',
    academicYear: '2025–2026',
    totalMembers: 30,
    participatingMembers: 30,
    recognizedMembers: 7,
    tt01IsSchoolRecognized: true,
    tt04ViolationStatus: 'NO_VIOLATIONS',
    workflowStatus: 'CITY_UNASSIGNED',
    version: 3,
    openSupplementCount: 0,
    createdAt: '2026-11-01T04:00:00.000Z',
    updatedAt: '2026-11-15T04:00:00.000Z',
    schoolReview: {
      seasonId: 'season-2025-2026',
      unitId: 'unit-udn',
      status: 'forwarded',
      version: 2,
      criteria: {},
      submittedAt: '2026-11-03T04:00:00.000Z',
      forwardedAt: '2026-11-15T04:00:00.000Z',
      forwardingBatchId: 'batch-1',
    },
  },
  requirements: [
    {
      requirementCode: 'TT03',
      evidenceLinks: [{ evidenceObjectId: 'file-rel', fileName: 'file-rel.png', mimeType: 'image/png' }],
    },
  ],
};
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6q0AAAAASUVORK5CYII=';
const now = () => new Date().toISOString();
const closesAt = new Date(Date.now() + 86400000).toISOString();
const items = [];
const writes = [];
const errors = [];
const calls = [];

function aiSnapshot(applicationId) {
  if (!flags.aiStatus || !aiCases[applicationId]) return { enabled: false };
  const { track, criterionCode, evidenceId } = aiCases[applicationId];
  const status = flags.aiStatus;
  const fileName = applicationId === 'CN-1' ? 'Trung_ten.png' : evidenceId + '.png';
  const result = status === 'READY' ? {
    summary: 'Đã đối chiếu ' + evidenceId,
    preliminaryStatus: flags.risk?.preliminaryStatus ?? 'preliminary_meets',
    ocr: {
      evidenceId, fileName, isReadable: true, documentType: 'Chứng nhận', extractedValue: 'Kê khai thử 1',
      issuingAuthority: 'Trường mẫu', issueDate: '01/01/2026', hasRedStampOrSignature: 'verified',
      matchWithDeclaration: 'matched', extractedAt: now(), aiSource: 'openai', modelUsed: 'mock',
      ...flags.risk?.ocr,
    },
  } : undefined;
  const evidence = [{
    criterionCode, evidenceId, fileName, status, result,
    ...(applicationId === 'CN-1' && { requirementId: req.id, declarationId: 'decl-1' }),
  }];
  if (applicationId === 'CN-1' && flags.extraFailed) {
    evidence.push({ criterionCode, evidenceId: 'file-cn-2', fileName, status: 'FAILED',
      requirementId: req.id, declarationId: 'decl-2' });
  }
  const count = (state) => evidence.filter((file) => file.status === state).length;
  return {
    enabled: true, track, applicationId, submittedRevision: 3, pauseReason: flags.pauseReason,
    total: evidence.length, ready: count('READY'), pending: count('PENDING'), failed: count('FAILED'),
    retryable: flags.retryable ?? count('FAILED'), items: evidence,
  };
}

// The fake server exposes the same split between queue summaries and private dossier details as the API.
function command(path, input) {
  if (path === api) {
    const { applicationId, evidenceId } = input;
    const item = {
      ...input,
      id: randomUUID(),
      status: 'REQUESTED',
      closesAt,
      requestedAt: now(),
      unitName: 'Đại học Đà Nẵng',
      applicantLabel: { 'CN-1': 'Cá nhân mẫu', 'TT-1': 'Chi hội mẫu', 'TT-2': 'Chi hội hai', 'GT-1': 'Đề cử mẫu' }[
        applicationId
      ],
      fileName: evidenceId.startsWith('file-cn') ? 'Trung_ten.png' : evidenceId + '.png',
      studentCode: applicationId === 'CN-1' ? 'QA1001' : null,
      contextLabel: input.declarationId || input.criterionCode,
      evidenceObjectId: evidenceId === 'file-rel' ? evidenceId : null,
    };
    items.push(item);
    return item;
  }
  const item = items.find((x) => x.id === path.split('/').at(-2));
  if (path.endsWith('/response'))
    return Object.assign(item, {
      status: 'RESPONDED',
      responseText: input.text,
      respondedAt: now(),
      respondedByName: 'Đơn vị mẫu',
    });
  return Object.assign(item, { status: 'RESOLVED', resolutionNote: input.note, resolvedAt: now() });
}

function list(params, school) {
  const track = params.get('track');
  const app = params.get('applicationId');
  const selected = items
    .filter((x) => (!track || x.track === track) && (!app || x.applicationId === app))
    .map(({ question, responseText, resolutionNote, ...summary }) =>
      app ? { ...summary, question, responseText, resolutionNote } : summary,
    );
  if (!flags.enabled) return { items: [], capabilities: { enabled: false } };
  return {
    items: selected.map((x) => ({
      ...x,
      canRespond: school && x.status === 'REQUESTED',
      canResolve: !school && ['RESPONDED', 'EXPIRED'].includes(x.status),
    })),
    capabilities: {
      enabled: flags.enabled,
      legacySupplementsLocked: flags.enabled,
      canRequest: flags.enabled && !school,
      canAdvance: !selected.some((x) => x.status !== 'RESOLVED'),
      opensAt: '2026-01-01T00:00:00.000Z',
      closesAt,
      submittedRevision: flags.revision ?? 3,
      forwardingBatchId: 'batch-1',
      unitName: 'Đại học Đà Nẵng',
    },
  };
}

async function mockRoute(route, school) {
  const request = route.request();
  const uri = new URL(request.url());
  const path = uri.pathname;
  if (uri.origin !== url) return route.abort();
  if (path.startsWith('/staff') || path === '/init')
    return route.fulfill({ contentType: 'text/html; charset=utf-8', body: path === '/init' ? '<html></html>' : index });
  if (/^\/assets\/[a-zA-Z0-9_.-]+\.(js|css)$/.test(path)) return route.fulfill({ path: join(dist, path) });
  if (path === '/preview.png') return route.fulfill({ contentType: 'image/png', body: Buffer.from(png, 'base64') });
  if (!path.startsWith('/api/')) return route.fulfill({ status: 204 });
  calls.push([school ? 'school' : 'city', path + uri.search]);
  let data = [];
  if (path.endsWith('/individual/applications')) data = [applicant];
  if (path.endsWith('/collective/applications') && !uri.search) data = [team];
  if (path.endsWith('/white-bird/applications') && !uri.search) data = [award];
  if (path.endsWith('/portal/collective/applications/TT-1')) data = team;
  if (path.endsWith('/portal/collective/applications/TT-2'))
    return route.fulfill({ status: 404, json: { success: false, error: { code: 'NOT_FOUND' } } });
  if (path.endsWith('/portal/white-bird/applications/GT-1')) data = award;
  if (path.startsWith(aiApi)) {
    if (flags.slowResponse) await flags.slowResponse.promise;
    if (flags.aiStatus === 'UNAVAILABLE')
      return route.fulfill({ status: 503, json: { success: false, error: { code: 'UNAVAILABLE' } } });
    if (path === retryPath && request.method() === 'POST') flags.aiStatus = 'PENDING';
    data = aiSnapshot(path.slice(aiApi.length).split('/')[1]);
  }
  if (path.endsWith('/review-workspace'))
    data = { record: applicant, workspace: workspaceState, studentApplication: studentApp };
  if (path.endsWith('/student-view')) data = studentApp;
  if (path.endsWith('/student-view') && uri.searchParams.get('view') === 'review-profile') {
    const { applicationId, submittedRevision, reviewStage, updatedAt, student,
      applicantProfileSnapshot, trainingInstitutionName, supplementRequests } = studentApp;
    data = { applicationId, submittedRevision, reviewStage, updatedAt, student,
      applicantProfileSnapshot, trainingInstitutionName, supplementRequests };
  }
  if (path.endsWith('/collective-applications/city-review')) data = [relational];
  if (path.endsWith('/collective-applications/TT-2')) data = relational;
  if (path.endsWith('/collective-judgments')) data = { judgments: [] };
  if (path.endsWith('/result')) data = { result: null };
  if (path.includes('/portal/evidence/') || path.endsWith('/view-url'))
    data = { name: 'preview.png', fileType: 'image/png', viewUrl: url + '/preview.png' };
  if (request.method() !== 'GET') writes.push([path, request.postDataJSON()]);
  if (path.startsWith(api)) {
    if (path.endsWith('/evidence'))
      data = { name: 'preview.png', fileType: 'image/png', viewUrl: url + '/preview.png' };
    else if (request.method() === 'GET') data = list(uri.searchParams, school);
    else if (flags.failOnce) {
      flags.failOnce = false;
      return route.fulfill({
        status: 503,
        json: { success: false, error: { code: 'OFFLINE', message: 'Lỗi giả lập' } },
      });
    } else if (flags.conflict) {
      const item = items.find((x) => x.id === path.split('/').at(-2));
      Object.assign(item, flags.conflict);
      flags.conflict = null;
      return route.fulfill({
        status: 409,
        json: { success: false, error: { code: 'STATE_CHANGED', message: 'Yêu cầu đã thay đổi' } },
      });
    } else data = command(path, request.postDataJSON());
  }
  return route.fulfill({ json: { success: true, data } });
}

const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH });
async function staff(role) {
  const currentUser = STAFF_DEMO_USERS[role];
  const school = role === 'SCHOOL_OFFICER';
  const context = await browser.newContext({ viewport: { width: 1480, height: 900 }, serviceWorkers: 'block' });
  context.setDefaultTimeout(8000);
  context.on('page', (p) => p.on('pageerror', (e) => errors.push(e.message)));
  await context.route('**/*', (route) => mockRoute(route, school));
  const page = await context.newPage();
  await page.goto(url + '/init');
  await page.evaluate(
    ({ role, currentUser, token }) => {
      localStorage.setItem(
        '5tot_auth_actor_context_v1',
        JSON.stringify({ role, userId: currentUser.id, token, unitId: currentUser.schoolReviewUnitId }),
      );
      localStorage.setItem('5tot_staff_role_v4', role);
      localStorage.setItem('5tot_staff_user_v4', JSON.stringify(currentUser));
      localStorage.setItem('5tot_demo_view_mode_v4', 'staff_app');
      localStorage.setItem('5tot_staff_route_id_v4', role === 'SCHOOL_OFFICER' ? 'school_overview' : 'attention');
    },
    { role, currentUser, token: randomUUID() },
  );
  return page;
}

const button = (page, name) => page.getByRole('button', { name, exact: true });
const questionField = (page) => page.getByLabel('Yêu cầu giải trình', { exact: true });
const answerField = (page) => page.getByRole('textbox', { name: 'Nội dung giải trình', exact: true });
const studentFile = (page, i) => page.locator('button[title="Trung_ten.png (1 KB)"]:visible').nth(i);
const text = (page, value) => page.getByText(value, { exact: true }).first();
async function ask(page, applicationId, evidenceId, criterionCode, declarationId) {
  const question = 'Đơn vị làm rõ ' + evidenceId + ' theo quy chế?';
  const previous = items.length;
  const evaluated = aiCases[applicationId].evidenceId;
  const result = page.getByText('Đã đối chiếu ' + evaluated).filter({ visible: true });
  if (evidenceId === evaluated) await result.waitFor();
  else assert.equal(await result.count(), 0, 'AI assessment followed a similarly named file');
  await questionField(page).fill(question);
  await button(page, 'Gửi yêu cầu').click();
  await page.locator('section[aria-label="Trao đổi về minh chứng"]').getByText(question, { exact: true }).waitFor();
  assert.equal(items.length, previous + 1);
  const item = items.at(-1);
  assert.equal(item.applicationId, applicationId);
  assert.equal(item.track, aiCases[applicationId].track);
  assert.equal(item.criterionCode, criterionCode);
  assert.equal(item.evidenceId, evidenceId);
  if (declarationId) {
    assert.equal(item.declarationId, declarationId);
    assert.equal(item.requirementId, declarationId === 'extra' ? 'other-achievements-general' : req.id);
  }
  assert.equal(item.submittedRevision, 3);
  assert.equal(item.forwardingBatchId, 'batch-1');
  assert.equal(await button(page, 'Gửi yêu cầu').count(), 0);
  console.log('PASS correct request', applicationId, criterionCode, evidenceId);
}

function assertNoLists(requests) {
  const listPath = /\/(?:portal\/(?:individual|collective|white-bird)\/applications|collective-applications\/city-review)(?:\?|$)/;
  assert.deepEqual(requests.filter(([, path]) => listPath.test(path)), [], 'Direct review fetched a dossier list');
}

async function assertAdvisoryOnly(page) {
  assert.equal(await page.getByRole('button', { name: /Áp dụng Đạt/ }).count(), 0, 'AI cannot approve records');
  assert.equal(await page.getByTitle(/Tự động đánh dấu Đạt|Quét lại .* bằng OpenAI/).count(), 0);
}

async function checkAiRisks(page, panel) {
  // An old positive classification alone is not enough to present an evidence match.
  flags.aiStatus = 'READY';
  const risks = [
    ['CN-1', { ocr: { isReadable: false } }],
    ['TT-1', { ocr: { hasRedStampOrSignature: 'missing' } }],
    ['GT-1', { ocr: { matchWithDeclaration: 'mismatch' } }],
    ['TT-2', { ocr: { aiSource: 'rule_engine' } }],
    ['CN-1', { ocr: { extractedValue: '   ' } }],
    ['GT-1', { preliminaryStatus: 'insufficient_evidence' }],
    ['TT-1', { preliminaryStatus: 'preliminary_not_meets' }],
  ];
  for (const [id, risk] of risks) {
    flags.risk = risk;
    await page.goto(url + review(id));
    await panel.getByText('Xem kết quả từng minh chứng').click();
    await panel.getByText('Cần kiểm tra thêm').waitFor();
    assert.equal(await panel.getByText('Khớp sơ bộ').count(), 0);
    if (risk.ocr) assert.equal(await panel.getByText(/Đã đối chiếu/).count(), 0, 'Contradictory summary leaked');
    await assertAdvisoryOnly(page);
  }
  flags.risk = undefined;
  console.log('PASS', risks.length, 'incomplete or contradictory AI results require human review');
}

async function checkPausedWorker(page, panel) {
  flags.aiStatus = 'PENDING';
  flags.pauseReason = 'WORKER';
  flags.extraFailed = true;
  const start = calls.length;
  await page.goto(url + review('CN-1'));
  await panel.getByText('tiến trình nền chưa hoạt động').waitFor();
  assert.equal(await panel.getByText('đang xử lý').count(), 0);
  assert.equal(await button(panel, 'Thử lại tệp lỗi').count(), 0);
  assert.ok(await button(page, 'Bắt đầu xét hồ sơ').first().isEnabled());
  await studentFile(page, 0).click();
  await button(page, 'Đóng trình xem minh chứng').click();
  await page.clock.fastForward(4 * 60_000);
  const snapshots = () => calls.slice(start).filter(([, path]) => path.startsWith(aiApi));
  assert.equal(snapshots().length, 1, 'Paused workers must not be polled at the active rate');
  flags.pauseReason = undefined;
  flags.aiStatus = 'READY';
  await page.clock.fastForward(61_000);
  await panel.getByText(/Đã phân tích 1\/2 minh chứng/).waitFor();
  await button(panel, 'Thử lại tệp lỗi').waitFor();
  assert.equal(snapshots().length, 2);
  flags.retryable = 0;
  await page.reload();
  await panel.getByText(/1 tệp lỗi/).waitFor();
  assert.equal(await button(panel, 'Thử lại tệp lỗi').count(), 0, 'Exhausted retries must stay disabled');
  flags.retryable = undefined;
  flags.extraFailed = false;
  console.log('PASS manual review during pause, backoff and background recovery');
}

async function checkBackgroundReviews() {
  const page = await staff('CITY_OFFICER');
  await page.clock.install();
  const panel = page.getByRole('region', { name: 'Đánh giá AI sơ bộ' });
  // Keep the first AI request in flight until the officer can already access the dossier.
  flags.slowResponse = Promise.withResolvers();
  for (const [id, { track, evidenceId, detail }] of Object.entries(aiCases)) {
    const start = calls.length;
    flags.aiStatus = id === 'CN-1' ? 'FAILED' : 'READY';
    await page.goto(url + review(id));
    if (id === 'CN-1') {
      await panel.getByText(/Đang tải kết quả/).waitFor();
      await studentFile(page, 0).waitFor();
      flags.slowResponse.resolve();
      flags.slowResponse = undefined;
      await panel.getByText(/1 tệp lỗi/).waitFor();
      assert.equal(writes.length, 0, 'AI errors must not trigger writes on page load');
      await button(panel, 'Thử lại tệp lỗi').click();
      await panel.getByText(/1 đang xử lý/).waitFor();
      flags.aiStatus = 'READY';
      await page.clock.fastForward(16_000);
    }
    await panel.getByText(/Đã phân tích 1\/1 minh chứng/).waitFor();
    await panel.getByText('Xem kết quả từng minh chứng').click();
    await panel.getByText('Đã đối chiếu ' + evidenceId).waitFor();
    await panel.getByText('Khớp sơ bộ').waitFor();
    await assertAdvisoryOnly(page);
    assert.equal(await page.evaluate(() => localStorage.getItem('5tot_ocr_extractions_v2')), null);
    await page.clock.fastForward(16_000);
    const requests = calls.slice(start);
    assertNoLists(requests);
    assert.equal(requests.filter(([, path]) => path === '/api/v2' + detail).length, 1, detail);
    if (id === 'CN-1') {
      assert.deepEqual(requests.filter(([, path]) => path.includes('/student-view')), [
        ['city', '/api/v2/portal/individual/applications/CN-1/student-view?view=review-profile'],
      ]);
    }
    const snapshot = aiApi + track + '/' + id;
    assert.deepEqual(
      requests.filter(([, path]) => path.startsWith(aiApi)).map(([, path]) => path),
      id === 'CN-1' ? [snapshot, retryPath, snapshot] : [snapshot],
    );
    console.log('PASS direct review, precomputed AI and no list downloads', id);
  }
  await checkAiRisks(page, panel);
  await checkPausedWorker(page, panel);
  await page.context().close();
  flags.aiStatus = undefined;
}

async function createCityRequests(page) {
  const start = calls.length;
  await page.goto(url + review('CN-1'));
  await studentFile(page, 0).click();
  await button(page, 'Bổ sung').last().waitFor();
  await assertAdvisoryOnly(page);
  assert.equal(await page.getByRole('region', { name: 'Đánh giá AI sơ bộ' }).count(), 0);
  assert.equal(await questionField(page).count(), 0);
  flags.enabled = true;
  flags.aiStatus = 'READY';
  await page.reload();
  await studentFile(page, 0).click();
  await questionField(page).fill('  ');
  assert.ok(await button(page, 'Gửi yêu cầu').isDisabled());
  await questionField(page).fill('Đang soạn tệp 1');
  assert.equal(await button(page, 'Bổ sung').count(), 0);
  assert.equal(await page.getByTitle('Yêu cầu sinh viên bổ sung minh chứng hoặc cập nhật kê khai').count(), 0);
  await button(page, 'Tệp minh chứng tiếp theo').click();
  assert.equal(await questionField(page).inputValue(), '');
  await ask(page, 'CN-1', 'file-cn-2', 'ETHICS', 'decl-2');
  await button(page, 'Tệp minh chứng trước').click();
  assert.equal(await questionField(page).inputValue(), 'Đang soạn tệp 1');
  await ask(page, 'CN-1', 'file-cn-1', 'ETHICS', 'decl-1');
  await button(page, 'Đóng trình xem minh chứng').click();
  await page.locator('button[title^="file-extra.png"]:visible').first().click();
  await ask(page, 'CN-1', 'file-extra', 'OTHER_ACHIEVEMENTS', 'extra');
  await page.goto(url + review('TT-1'));
  await page.getByTitle('Xem chi tiết minh chứng').first().click();
  await ask(page, 'TT-1', 'file-tt', 'TT01');
  await page.goto(url + review('GT-1'));
  await button(page, 'Xem').first().click();
  await ask(page, 'GT-1', 'file-gt', 'WB03');
  await page.goto(url + review('TT-2'));
  await button(page, 'file-rel.png').click();
  await ask(page, 'TT-2', 'file-rel', 'TT03');
  assertNoLists(calls.slice(start));
}

async function replyAsSchool(page) {
  const start = calls.length;
  await page.goto(url + '/staff/school/explanations');
  await text(page, '6 yêu cầu · 4 hồ sơ').waitFor();
  await text(page, items[0].question).waitFor();
  const requests = calls.slice(start).filter(([role, path]) => role === 'school' && path.startsWith(api));
  assert.equal(
    requests.filter(([, path]) => path.includes('applicationId')).length,
    1,
    'Load only the selected dossier',
  );
  assert.equal(requests.filter(([, path]) => path.endsWith('/evidence')).length, 0, 'Fetch documents only on demand');
  assert.equal(await page.locator('input[type=file]').count(), 0);
  const search = page.getByLabel('Tìm yêu cầu');
  await search.fill('QA1001');
  await text(page, '3 yêu cầu · 1 hồ sơ').waitFor();
  await search.clear();
  const track = page.getByLabel('Loại hồ sơ');
  await track.selectOption('WHITE_BIRD');
  await text(page, '1 yêu cầu · 1 hồ sơ').waitFor();
  await track.selectOption('');
  const field = answerField(page);
  const list = page.getByRole('region', { name: 'Danh sách yêu cầu' });
  await text(page, items[0].question).waitFor();
  await field.fill('Câu trả lời đang soạn');
  await list.getByRole('button').nth(1).click();
  assert.equal(await field.inputValue(), '');
  await list.getByRole('button').first().click();
  assert.equal(await field.inputValue(), 'Câu trả lời đang soạn');
  // The inbox groups individual, collective and 9/1 items in a stable order.
  const ordered = ['INDIVIDUAL', 'COLLECTIVE', 'WHITE_BIRD'].flatMap((track) => items.filter((x) => x.track === track));
  for (const [i, item] of ordered.entries()) {
    await text(page, item.question).waitFor();
    if (i === 0 || item.evidenceObjectId || item.track === 'WHITE_BIRD') {
      const [original] = await Promise.all([
        page.context().waitForEvent('page'),
        page.getByRole('button', { name: /Xem bản gốc/ }).click(),
      ]);
      await original.waitForURL(url + '/preview.png');
      await original.close();
      assert.ok(calls.some(([who, path]) => who === 'school' && path === api + '/' + item.id + '/evidence'));
    }
    const reply = 'Theo bản gốc <b>' + item.evidenceId + '</b>';
    await field.fill(reply);
    if (!i) {
      flags.failOnce = true;
      await button(page, 'Gửi giải trình').click();
      await button(page, 'Thử lại').waitFor();
      assert.equal(await field.inputValue(), reply);
      await button(page, 'Thử lại').click();
      assert.equal(writes.at(-1)[1].requestId, writes.at(-2)[1].requestId);
    } else await button(page, 'Gửi giải trình').click();
    await page
      .getByText('Đã gửi giải trình cho ' + item.fileName)
      .first()
      .waitFor();
    assert.equal(item.responseText, reply);
    if (!i) {
      await page.getByRole('button', { name: /^Đã gửi 1/ }).click();
      await text(page, reply).waitFor();
      await page.getByRole('button', { name: /^Cần giải trình 5/ }).click();
    }
    assert.deepEqual(Object.keys(writes.at(-1)[1]).sort(), ['requestId', 'text']);
  }
  await page.reload();
  await page.getByRole('button', { name: /^Đã gửi 6/ }).click();
  await text(page, items[0].responseText).waitFor();
  assert.equal(await field.count(), 0);
  console.log('PASS text-only, drafts, retry key, original file, filters, subsequent item and reload');
}

async function resolveAsCity(page) {
  // An unavailable analysis must never block an officer from acting on the original file.
  const pauses = {
    'file-cn-1': ['BUDGET', 'đã hết ngân sách'],
    'file-tt': ['PROVIDER', 'dịch vụ chưa sẵn sàng'],
    'file-gt': ['WORKER', 'tiến trình nền chưa hoạt động'],
  };
  await page.goto(url + '/staff/explanations');
  await text(page, '6 yêu cầu · 4 hồ sơ').waitFor();
  for (const item of items) {
    const [reason, message] = pauses[item.evidenceId] ?? [];
    flags.pauseReason = reason;
    flags.aiStatus = reason ? 'PENDING' : item.evidenceId === 'file-rel' ? 'UNAVAILABLE' : 'READY';
    if (item.evidenceId === 'file-cn-2') flags.slowResponse = Promise.withResolvers();
    const start = calls.length;
    const source = page.locator('a[href*="' + item.id + '"]');
    const [tab] = await Promise.all([page.context().waitForEvent('page'), source.click()]);
    await tab.waitForURL(url + review(item.applicationId) + '?explanationId=' + item.id);
    assert.equal(await tab.evaluate(() => window.opener === null), true);
    await text(tab, item.responseText).waitFor();
    const panel = tab.locator('section[aria-label="Đánh giá AI sơ bộ"]');
    if (reason) {
      await panel.getByText(message).waitFor();
      await panel.getByText('Bạn vẫn có thể thẩm định.').waitFor();
      assert.equal(await button(panel, 'Thử lại tệp lỗi').count(), 0);
    }
    if (flags.aiStatus === 'UNAVAILABLE') await panel.getByText('Chưa tải được kết quả AI').waitFor();
    if (flags.slowResponse) await panel.getByText('Đang tải kết quả').waitFor();
    await assertAdvisoryOnly(tab);
    await tab.getByLabel('Ghi nhận xử lý', { exact: true }).fill('Đã đối chiếu ' + item.evidenceId);
    await button(tab, 'Đánh dấu đã xử lý').click();
    await tab
      .getByText(/Hỏi thêm về minh chứng này/)
      .first()
      .waitFor();
    assert.equal(item.status, 'RESOLVED');
    if (flags.slowResponse) {
      flags.slowResponse.resolve();
      flags.slowResponse = undefined;
      await panel.getByText(/Đã phân tích 1\/1 minh chứng/).waitFor();
    }
    await tab.close();
    assertNoLists(calls.slice(start));
    console.log('PASS new tab targets matching evidence, answer and resolution', item.evidenceId);
  }
  flags.aiStatus = 'READY';
  flags.pauseReason = undefined;
  console.log('PASS resolution while AI is paused, unavailable or slow');
}

async function simultaneousAndExpired(page, city) {
  const conflict = {
    ...items[0],
    id: randomUUID(),
    status: 'REQUESTED',
    question: 'Giải trình cùng lúc',
    responseText: null,
    resolutionNote: null,
  };
  const expiring = {
    ...conflict,
    id: randomUUID(),
    question: 'Sắp hết hạn',
    evidenceId: 'file-cn-1',
    declarationId: 'decl-1',
  };
  items.unshift(conflict, expiring);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.reload();
  await text(page, conflict.question).waitFor();
  assert.equal(await page.evaluate(() => document.body.scrollWidth <= innerWidth), true);
  flags.conflict = { status: 'RESPONDED', responseText: 'Nội dung của đồng nghiệp' };
  await answerField(page).fill('Nội dung chưa gửi');
  await button(page, 'Gửi giải trình').click();
  await text(page, 'Nội dung của đồng nghiệp').waitFor();
  await text(page, 'Nội dung chưa gửi').waitFor();
  assert.equal(await answerField(page).count(), 0);
  await page.reload();
  await text(page, expiring.question).waitFor();
  flags.conflict = { status: 'EXPIRED', closesAt: new Date(Date.now() - 1000).toISOString() };
  await answerField(page).fill('Đã quá giờ gửi');
  await button(page, 'Gửi giải trình').click();
  await text(page, 'Đã hết hạn. Đơn vị chưa gửi giải trình.').waitFor();
  await text(page, 'Đã quá giờ gửi').waitFor();
  assert.equal(await answerField(page).count(), 0);
  await page.reload();
  await page.getByRole('button', { name: /^Quá hạn 1/ }).click();
  await text(page, expiring.question).waitFor();
  assert.equal(await button(page, 'Gửi giải trình').count(), 0);
  await city.goto(url + review('CN-1') + '?explanationId=' + expiring.id);
  await text(city, expiring.question).waitFor();
  await city.getByLabel('Ghi nhận xử lý', { exact: true }).fill('Đã hết hạn, đối chiếu với bản gốc.');
  await button(city, 'Đánh dấu đã xử lý').click();
  await city
    .getByText(/Hỏi thêm về minh chứng này/)
    .first()
    .waitFor();
  assert.equal(expiring.status, 'RESOLVED');
  console.log('PASS mobile, simultaneous reply conflict and expiry');
}

async function checkStaleAndScope(city) {
  flags.revision = 4;
  await city.goto(url + review('CN-1'));
  await city.getByText('Hồ sơ đã có phiên bản khác.', { exact: false }).waitFor();
  await studentFile(city, 0).click();
  await button(city, 'Đóng trình xem minh chứng').waitFor();
  assert.equal(await questionField(city).count(), 0);
  flags.revision = 3;
  const manager = await staff('CITY_MANAGER');
  const start = calls.length;
  await manager.goto(url + '/staff/explanations');
  await manager.waitForURL(url + '/login');
  assert.equal(await manager.getByText('Giải trình', { exact: true }).count(), 0);
  assert.equal(calls.slice(start).filter(([, path]) => path.startsWith(api)).length, 0);
  console.log('PASS stale version and manager without access');
}

try {
  await checkBackgroundReviews();
  const city = await staff('CITY_OFFICER');
  await createCityRequests(city);
  const school = await staff('SCHOOL_OFFICER');
  await replyAsSchool(school);
  await resolveAsCity(city);
  await simultaneousAndExpired(school, city);
  await checkStaleAndScope(city);
  assert.deepEqual(errors, []);
  assert.deepEqual(calls.filter(([, path]) => path.startsWith('/api/v2/copilot/')), []);
  assert.deepEqual(calls.filter(([role, path]) => role === 'school' && path.startsWith(aiApi)), []);
  assert.deepEqual(writes.filter(([path]) => !path.startsWith(api)).map(([path]) => path), [retryPath]);
} catch (error) {
  for (const ctx of browser.contexts())
    for (const p of ctx.pages()) console.log(p.url(), (await p.locator('body').innerText()).slice(-1700));
  console.log({ errors, requests: calls.slice(-12) });
  throw error;
} finally {
  await browser.close();
}
