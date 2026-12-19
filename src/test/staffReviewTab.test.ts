import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { resolveInitialRouteAndSession } from '../app/routing/initialSessionResolver';
import { cacheWhiteBirdApplication, createWhiteBirdApplication, hydrateWhiteBirdStore } from '../components/white-bird/whiteBirdStore';
import { savePersistedDemoSession } from '../demo/prototypeDemoMode';
import { clearReplacedTabSession, getApiActorContext, setApiActorContext } from '../shared/api/httpClient';
import { resetExecutionModeOverride, setExecutionMode } from '../shared/config/executionMode';
import { INITIAL_DEMO_COLLECTIVE_APPLICATION } from '../staff/collective/collectiveFixtures';
import { STAFF_APPLICATIONS_DATASET, STAFF_DEMO_USERS } from '../staff/fixtures/staffDataset';
import { getPathForStaffRoute, parseStaffUrlPath } from '../staff/permissions';
import { buildCollectiveTableColumns, buildIndividualApplicationTableColumns } from '../widgets/staff-backoffice/staffTableColumns';
import { StaffWhiteBirdReviewRoute } from '../widgets/staff-backoffice/StaffWhiteBirdReviewRoute';

const currentUser = STAFF_DEMO_USERS.CITY_OFFICER;

function assertReviewLink(html: string, path: string) {
  const link = html.match(/<a [^>]*>/g)?.find((tag) => tag.includes('href="' + path + '"'));
  assert.ok(link, 'Missing review link to ' + path);
  assert.match(link, /target="_blank"/);
  assert.match(link, /rel="noopener noreferrer"/);
}

test('city review URLs round-trip the exact dossier ID and preserve list URLs', () => {
  const applicationId = 'QA 2/3?#';
  for (const routeId of ['application_review', 'collective_review', 'white_bird_review'] as const) {
    const path = getPathForStaffRoute(routeId, applicationId);
    assert.deepEqual(parseStaffUrlPath(path), { routeId, applicationId });
  }
  assert.equal(getPathForStaffRoute('collective_review'), '/staff/collective');
  assert.equal(getPathForStaffRoute('white_bird_review'), '/staff/white-bird');
  assert.deepEqual(parseStaffUrlPath('/staff/collective/%ZZ/review'), { routeId: 'collective_review' });
});

test('city individual and collective review actions open a new tab, read-only actions stay in place', () => {
  const action = buildIndividualApplicationTableColumns({
    isOfficer: true, isManager: false, onOpenApplicationReview: () => {},
  }).find((column) => column.key === 'action')!;
  const app = { ...STAFF_APPLICATIONS_DATASET[0], applicationId: 'QA-2', cityReviewReadOnly: false,
    schoolPreliminaryStatus: 'forwarded_to_city' as const, criteriaReview: [] };
  assertReviewLink(renderToStaticMarkup(action.renderCell(app, 1)), '/staff/applications/QA-2/review');
  assert.doesNotMatch(renderToStaticMarkup(action.renderCell({ ...app, cityReviewReadOnly: true }, 1)), /target="_blank"/);

  const collective = buildCollectiveTableColumns({
    currentUser, isManager: false, onOpenCollectiveWorkspace: () => {},
  }).find((column) => column.key === 'action')!;
  const team = { ...INITIAL_DEMO_COLLECTIVE_APPLICATION, id: 'TT-2', status: 'city_assigned' as const, schoolReview: undefined };
  assertReviewLink(renderToStaticMarkup(collective.renderCell(team, 1)), '/staff/collective/TT-2/review');
});

test('9/1 review link selects the requested nomination and never silently opens a different one', (t) => {
  setExecutionMode('DEMO');
  t.after(resetExecutionModeOverride);
  const nomination = createWhiteBirdApplication({
    category: 'TRUYEN_LUA', nomineeType: 'INDIVIDUAL', nomineeName: 'Đề cử mẫu',
  });
  for (const id of ['GT-2', 'GT-1']) cacheWhiteBirdApplication({ ...nomination, id, status: 'submitted' });
  const render = () => renderToStaticMarkup(createElement(StaffWhiteBirdReviewRoute, { currentUser, onSelectRoute: () => {} }));
  assertReviewLink(render(), '/staff/white-bird/GT-2/review');
  const location = { pathname: '/staff/white-bird/GT-2/review' };
  Object.assign(globalThis, { window: { location } });
  t.after(() => { Reflect.deleteProperty(globalThis, 'window'); });
  assert.match(render(), /Mã hồ sơ: GT-2/);
  location.pathname = '/staff/white-bird/GT-absent/review';
  assert.doesNotMatch(render(), /Mã hồ sơ: GT-/);
});

test('a new 9/1 review requires confirmation from the server even when the dossier is cached', async (t) => {
  setExecutionMode('DEMO');
  t.after(resetExecutionModeOverride);
  const nomination = createWhiteBirdApplication({
    category: 'TRUYEN_LUA', nomineeType: 'INDIVIDUAL', nomineeName: 'Đề cử mẫu',
  });
  const cached = { ...nomination, id: 'GT-cached', status: 'submitted' as const };
  cacheWhiteBirdApplication(cached);
  setExecutionMode('BACKEND');
  const request = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 503 }));
  assert.deepEqual(await hydrateWhiteBirdStore({ requireRemote: true }), []);
  assert.ok((await hydrateWhiteBirdStore()).some((app) => app.id === cached.id));
  request.mock.mockImplementation(async () => Response.json({ success: true, data: [cached] }));
  const confirmed = await hydrateWhiteBirdStore({ requireRemote: true });
  assert.deepEqual(confirmed.map((app) => app.id), [cached.id]);
});

function storage() {
  const entries = new Map<string, string>();
  return {
    get length() { return entries.size; },
    key: (index: number) => [...entries.keys()][index] ?? null,
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => entries.set(key, value),
    removeItem: (key: string) => entries.delete(key),
  };
}

test('staff logout and account changes invalidate the old tab without clearing a new login', (t) => {
  const localStorage = storage();
  const sessionStorage = storage();
  Object.assign(globalThis, { window: { localStorage, sessionStorage } });
  t.after(() => {
    setApiActorContext(null);
    Reflect.deleteProperty(globalThis, 'window');
  });
  const officer = { userId: currentUser.id, role: currentUser.primaryRole };
  setApiActorContext(officer);
  const key = localStorage.key(0)!;
  const change = { key, storageArea: localStorage as unknown as Storage };
  assert.equal(clearReplacedTabSession({ ...change, newValue: JSON.stringify(officer) }), false);
  assert.equal(clearReplacedTabSession({ ...change, key: 'unrelated', newValue: null }), false);
  localStorage.removeItem(key);
  assert.equal(clearReplacedTabSession({ ...change, newValue: null }), true);
  assert.equal(getApiActorContext(), null);
  setApiActorContext(officer);
  const newValue = JSON.stringify({ userId: 'other', role: 'STUDENT' });
  localStorage.setItem(key, newValue);
  assert.equal(clearReplacedTabSession({ ...change, newValue }), true);
  assert.equal(sessionStorage.getItem(key), null);
  assert.equal(localStorage.getItem(key), newValue);
});

test('a new tab restores the authenticated officer, but still requires a valid session', (t) => {
  setExecutionMode('BACKEND');
  const localStorage = storage();
  const location = { pathname: '/staff/applications/QA-2/review', search: '' };
  const tab = { localStorage, sessionStorage: storage(), location,
    history: { replaceState: (_: unknown, _title: string, path: string) => { location.pathname = path; } } };
  Object.assign(globalThis, { window: tab });
  t.after(() => {
    setApiActorContext(null);
    Reflect.deleteProperty(globalThis, 'window');
    resetExecutionModeOverride();
  });
  setApiActorContext({ userId: currentUser.id, role: currentUser.primaryRole });
  savePersistedDemoSession({ staffRole: currentUser.primaryRole, staffUserOverride: currentUser, staffRouteId: 'attention' });
  localStorage.setItem('5tot_demo_mutated_app_v3', 'legacy');
  tab.sessionStorage = storage();
  const resolved = resolveInitialRouteAndSession();
  assert.equal(resolved.viewMode, 'staff_app');
  assert.equal(resolved.staffRouteId, 'application_review');
  assert.equal(resolved.staffUserOverride?.id, currentUser.id);
  assert.equal(getApiActorContext()?.userId, currentUser.id);
  assert.equal(localStorage.getItem('5tot_demo_mutated_app_v3'), null);
  location.pathname = '/staff/white-bird/GT-2/review';
  setApiActorContext({ userId: 'other', role: 'STUDENT' });
  assert.equal(resolveInitialRouteAndSession().publicRoute, 'login');
  location.pathname = '/staff/collective/TT-2/review';
  const school = STAFF_DEMO_USERS.SCHOOL_OFFICER;
  setApiActorContext({ userId: school.id, role: school.primaryRole });
  savePersistedDemoSession({ staffRole: school.primaryRole, staffUserOverride: school });
  assert.equal(resolveInitialRouteAndSession().publicRoute, 'login');
  location.pathname = '/staff/applications/QA-2/review';
  setApiActorContext(null);
  assert.equal(resolveInitialRouteAndSession().publicRoute, 'login');
});
