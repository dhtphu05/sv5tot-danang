import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { cacheWhiteBirdApplication, createWhiteBirdApplication } from '../components/white-bird/whiteBirdStore';
import { resetExecutionModeOverride, setExecutionMode } from '../shared/config/executionMode';
import { INITIAL_DEMO_COLLECTIVE_APPLICATION } from '../staff/collective/collectiveFixtures';
import { STAFF_APPLICATIONS_DATASET, STAFF_DEMO_USERS } from '../staff/fixtures/staffDataset';
import { buildCollectiveTableColumns, buildIndividualApplicationTableColumns } from '../widgets/staff-backoffice/staffTableColumns';
import { StaffWhiteBirdReviewRoute } from '../widgets/staff-backoffice/StaffWhiteBirdReviewRoute';

const currentUser = STAFF_DEMO_USERS.CITY_OFFICER;

test('staff lists use the absolute filtered row index for STT on every page', () => {
  const individual = buildIndividualApplicationTableColumns({
    isManager: false, isOfficer: true, onOpenApplicationReview: () => {},
  });
  const collective = buildCollectiveTableColumns({
    isManager: false, currentUser, onOpenCollectiveWorkspace: () => {},
  });
  for (const columns of [individual, collective]) {
    assert.equal(columns[0].header, 'STT');
    assert.equal(columns.filter(({ header }) => header === 'STT').length, 1);
  }
  assert.equal(individual[0].renderCell(STAFF_APPLICATIONS_DATASET[0], 20), 21);
  assert.equal(individual[0].renderCell(STAFF_APPLICATIONS_DATASET[0], 0), 1);
  assert.equal(collective[0].renderCell(INITIAL_DEMO_COLLECTIVE_APPLICATION, 10), 11);
});

test('9/1 numbers only visible dossiers, skipping drafts', (t) => {
  setExecutionMode('DEMO');
  t.after(resetExecutionModeOverride);
  for (const status of ['submitted', 'draft', 'under_review'] as const) {
    const app = createWhiteBirdApplication({
      category: 'TRUYEN_LUA', nomineeType: 'INDIVIDUAL', nomineeName: 'Hồ sơ ' + status,
    });
    cacheWhiteBirdApplication({ ...app, status });
  }
  const html = renderToStaticMarkup(createElement(StaffWhiteBirdReviewRoute, { currentUser, onSelectRoute: () => {} }));
  assert.match(html, /<thead[^>]*><tr[^>]*><th[^>]*>STT<\/th>/);
  assert.deepEqual(Array.from(html.matchAll(/<tr[^>]*><td[^>]*>(\d+)<\/td>/g), (match) => match[1]), ['1', '2']);
});
