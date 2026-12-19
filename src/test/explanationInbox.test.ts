import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { StaffAppShell } from '../staff/components/shell/StaffAppShell';
import { SchoolCityExplanationQueue } from '../staff/components/school/SchoolCityExplanationQueue';
import { StaffNotificationsRouteView } from '../widgets/staff-backoffice/StaffQueueAndUtilityViews';
import { STAFF_DEMO_USERS } from '../staff/fixtures/staffDataset';
import { canAccessStaffRoute, getPathForStaffRoute, parseStaffUrlPath } from '../staff/permissions';
import { buildExplanationInbox, explanationNotifications, explanationReviewUrl, nextExplanationId } from '../staff/components/school/explanationInbox';
import type { SchoolCityExplanation } from '../staff/components/school/schoolCityExplanationApi';

const sample: SchoolCityExplanation = {
  id: 'one', track: 'INDIVIDUAL', applicationId: 'case-1', applicantLabel: 'Nguyễn An', studentCode: '00701',
  evidenceId: 'file-1', fileName: 'Bảng điểm.pdf', criterionCode: 'ACADEMIC', contextLabel: 'Điểm học kỳ',
  unitName: 'Đại học Đà Nẵng', submittedRevision: 1, forwardingBatchId: 'batch-1', question: 'Năm học nào?',
  status: 'REQUESTED', canRespond: true, canResolve: false, source: 'portal',
  requestedAt: '2026-12-19T10:00:00Z', closesAt: '2026-12-22T12:00:00Z',
};
const items: SchoolCityExplanation[] = [
  sample,
  { ...sample, id: 'two', track: 'COLLECTIVE', closesAt: '2026-12-20T13:00:00+07:00' },
  { ...sample, id: 'three', evidenceId: 'file-3', fileName: 'Học bổng.pdf' },
  { ...sample, id: 'four', status: 'RESPONDED', canRespond: false },
  { ...sample, id: 'five', track: 'WHITE_BIRD', status: 'EXPIRED', canRespond: false },
];

test('explanation inbox is isolated by active role even with composite capabilities', () => {
  for (const [route, role, path] of [
    ['school_city_explanations', 'SCHOOL_OFFICER', '/staff/school/explanations'],
    ['city_explanations', 'CITY_OFFICER', '/staff/explanations'],
  ] as const) {
    assert.equal(getPathForStaffRoute(route), path);
    assert.deepEqual(parseStaffUrlPath(path), { routeId: route });
    for (const user of Object.values(STAFF_DEMO_USERS)) {
      assert.equal(canAccessStaffRoute({ ...user, roles: [...user.roles, role] }, route), user.primaryRole === role);
    }
  }
});

test('inbox groups by track and dossier without merging multiple files of one criterion', () => {
  const { groups, counts, rows } = buildExplanationInbox(items, 'REQUESTED', '', '');
  assert.deepEqual(counts, { REQUESTED: 3, RESPONDED: 1, RESOLVED: 0, EXPIRED: 1 });
  assert.deepEqual(groups.map(group => group.map(item => item.id)), [['two'], ['one', 'three']]);
  assert.equal(nextExplanationId(rows, 'one'), 'three');
  assert.equal(nextExplanationId(rows, 'three'), 'two');
  assert.equal(nextExplanationId([sample], 'one'), undefined);
  assert.equal(items[0], sample);
});

test('a combined search preserves leading zeros and matches accented names and filenames', () => {
  for (const search of ['NGUYEN an', ' 00701 ', 'case-1', 'đại học đà nẵng']) {
    const { counts, rows } = buildExplanationInbox(items, 'REQUESTED', 'INDIVIDUAL', search);
    assert.equal(rows.length, 2);
    assert.equal(counts.RESPONDED, 1);
    assert.equal(counts.EXPIRED, 0);
  }
  assert.deepEqual(buildExplanationInbox(items, 'REQUESTED', '', 'hoc bong').rows.map(row => row.id), ['three']);
  assert.equal(buildExplanationInbox(items, 'EXPIRED', 'WHITE_BIRD', '').rows[0].id, 'five');
});

test('review links carry the correct dossier and exact explanation to all three viewers', () => {
  for (const [track, routeId] of [
    ['INDIVIDUAL', 'application_review'], ['WHITE_BIRD', 'white_bird_review'], ['COLLECTIVE', 'collective_review'],
  ] as const) {
    const applicationId = 'A/B#?';
    const id = 'Q &?';
    const url = new URL(explanationReviewUrl({ ...sample, track, applicationId, id }), 'http://localhost');
    assert.deepEqual(parseStaffUrlPath(url.pathname), { routeId, applicationId });
    assert.equal(url.searchParams.get('explanationId'), id);
    assert.equal(url.searchParams.size, 1);
  }
});

test('notifications are generated only for actionable items and carry no private messages or filename', () => {
  const alerts = [
    { ...sample, question: 'Nội dung riêng' },
    { ...sample, id: 'xyz', status: 'RESPONDED' as const, canResolve: true, canRespond: false, responseText: 'Giải trình riêng' },
    { ...sample, id: 'resolved', status: 'RESOLVED' as const, canRespond: false },
  ];
  const school = explanationNotifications(alerts, 'SCHOOL_OFFICER');
  assert.deepEqual(school.map(row => row.targetExplanationId), ['one']);
  assert.equal(school[0].targetRoute, 'school_city_explanations');
  assert.equal(school[0].targetApplicationId, undefined);
  const city = explanationNotifications(alerts, 'CITY_OFFICER');
  assert.deepEqual(city.map(row => row.targetExplanationId), ['xyz']);
  assert.equal(city[0].targetRoute, 'application_review');
  assert.equal(city[0].targetApplicationId, 'case-1');
  assert.doesNotMatch(JSON.stringify([...school, ...city]), /riêng|Nguyễn An|Bảng điểm|00701/);
  for (const role of ['CITY_MANAGER', 'CITY_COMMITTEE', 'ADMIN'] as const) {
    assert.deepEqual(explanationNotifications(alerts, role), []);
  }
});


test('the menu appears only for eligible roles in an enabled scope', () => {
  for (const user of Object.values(STAFF_DEMO_USERS)) {
    const render = (explanationCount?: number) => renderToStaticMarkup(createElement(StaffAppShell, {
      currentUser: user, activeRouteId: 'overview', onSelectRoute() {}, explanationCount, children: null,
    }));
    assert.doesNotMatch(render(), />Giải trình</);
    const enabled = ['SCHOOL_OFFICER', 'CITY_OFFICER'].includes(user.primaryRole);
    assert.equal(render(0).includes('>Giải trình<'), enabled);
    assert.equal(render(3).includes('>Giải trình<'), enabled);
  }
});

test('city queue and role notifications link directly to the requested evidence only', () => {
  const item: SchoolCityExplanation = { ...sample, status: 'RESPONDED', canResolve: true, canRespond: false };
  const city = renderToStaticMarkup(createElement(SchoolCityExplanationQueue, {
    actorId: 'city', school: false, queue: { items: [item], drafts: new Map(), loading: false, visible: true, error: undefined, reload() {} },
  }));
  const renderNotifications = (role: 'SCHOOL_OFFICER' | 'CITY_OFFICER') =>
    renderToStaticMarkup(createElement(StaffNotificationsRouteView, {
      currentUser: STAFF_DEMO_USERS[role], notifications: explanationNotifications([sample, item], role),
      onOpenApplicationReview() {}, onSelectRoute() {},
    }));
  for (const html of [city, renderNotifications('CITY_OFFICER')]) {
    assert.ok(html.includes('href="/staff/applications/case-1/review?explanationId=one"'));
    assert.match(html, /target="_blank" rel="noopener noreferrer"/);
    assert.doesNotMatch(html, /Năm học nào|textarea/);
  }
  assert.ok(renderNotifications('SCHOOL_OFFICER').includes('href="/staff/school/explanations?explanationId=one"'));
});

test('an unavailable notification never opens the first unrelated request', t => {
  Object.assign(globalThis, { window: { location: { search: '?explanationId=no-longer-in-scope' } } });
  t.after(() => { Reflect.deleteProperty(globalThis, 'window'); });
  const html = renderToStaticMarkup(createElement(SchoolCityExplanationQueue, {
    actorId: 'school', school: true, queue: { items, drafts: new Map(), loading: false, visible: true, error: undefined, reload() {} },
  }));
  assert.match(html, /Không tìm thấy yêu cầu/);
  assert.doesNotMatch(html, /Đang tải nội dung giải trình/);
});

test('school original preview requests the authorized explanation rather than an arbitrary file', async (t) => {
  const { resolveExplanationEvidence } = await import('../staff/components/school/programReviewApi');
  const endpoint = '/api/v2/school-city-explanations/abc%2F%3F/evidence';
  const request = t.mock.method(globalThis, 'fetch', async (url: string) => {
    assert.equal(url, endpoint);
    return Response.json({ success: true, data: { name: 'tệp.pdf', fileType: 'pdf', viewUrl: 'https://example.test/one' } });
  });
  assert.equal(await resolveExplanationEvidence('abc/?'), 'https://example.test/one');
  request.mock.mockImplementation(async () => Response.json({ success: false, error: 'Không có quyền xem.' }, { status: 403 }));
  await assert.rejects(resolveExplanationEvidence('abc/?'), /Không có quyền xem/);
  request.mock.mockImplementation(async () => Response.json({ success: true, data: { viewUrl: 'javascript:void(0)' } }));
  await assert.rejects(resolveExplanationEvidence('abc/?'), /Không mở được/);
  assert.equal(request.mock.callCount(), 3);
});
