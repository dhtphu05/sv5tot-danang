import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { INITIAL_DEMO_COLLECTIVE_APPLICATION } from '../staff/collective/collectiveFixtures';
import type { CollectiveApplication } from '../staff/collectiveTypes';
import { buildCollectiveListWorkbook, filterCollectiveList } from '../staff/export/collectiveListExport';
import { STAFF_DEMO_USERS } from '../staff/fixtures/staffDataset';
import { buildCollectiveTableColumns } from '../widgets/staff-backoffice/staffTableColumns';

const applications: CollectiveApplication[] = [
  {
    ...INITIAL_DEMO_COLLECTIVE_APPLICATION,
    id: 'collective-row-1',
    applicationCode: 'TT-CODE-001',
    collectiveName: 'Chi hội một',
    status: 'city_under_review',
  },
  {
    ...INITIAL_DEMO_COLLECTIVE_APPLICATION,
    id: 'collective-row-2',
    collectiveName: 'Chi hội hai',
    status: 'city_assigned',
    institutionId: 'inst-other',
  },
  {
    ...INITIAL_DEMO_COLLECTIVE_APPLICATION,
    id: 'collective-row-3',
    collectiveName: 'Chi hội ba',
    status: 'school_review',
    cityReviewReadOnly: true,
    submittedDirectlyToCityAt: '2026-12-15T06:28:00.000Z',
  },
];

test('exports only the collective rows matching the current search, institution and status', () => {
  const visible = filterCollectiveList(applications, {
    searchQuery: 'tt-code-001',
    institutionFilter: applications[0].institutionId,
    statusFilter: 'city_in_review',
  });
  assert.deepEqual(visible.map((app) => app.id), ['collective-row-1']);

  const workbook = buildCollectiveListWorkbook(visible, STAFF_DEMO_USERS.CITY_OFFICER, 'Đang thẩm định');
  assert.equal(new TextDecoder().decode(workbook.slice(0, 2)), 'PK');
  const sheets = new TextDecoder().decode(workbook);
  assert.match(sheets, /TT-CODE-001/);
  assert.match(sheets, /Chi hội một/);
  assert.doesNotMatch(sheets, /Chi hội hai|Chi hội ba/);
});

test('exports visible dossiers waiting for transfer with their read-only status', () => {
  const visible = filterCollectiveList(applications, {
    searchQuery: '',
    statusFilter: 'waiting_school_transfer',
  });
  assert.deepEqual(visible.map((app) => app.id), ['collective-row-3']);
  const workbook = buildCollectiveListWorkbook(visible, STAFF_DEMO_USERS.CITY_OFFICER, 'Chờ chuyển');
  const sheets = new TextDecoder().decode(workbook);
  assert.match(sheets, /Chờ Trường chuyển giao/);
  assert.match(sheets, /Chi hội ba/);
  assert.doesNotMatch(sheets, /Chi hội một|Chi hội hai/);
  assert.doesNotMatch(sheets, /13:28/);
});

test('an assigned collective with a judgment is in review in the table, filter and export', () => {
  const actor = STAFF_DEMO_USERS.CITY_OFFICER;
  const assignedWithJudgment: CollectiveApplication = {
    ...applications[1],
    submittedAt: '2026-12-16T18:00:00.000Z',
    cityRequirementReviews: {
      ...applications[1].cityRequirementReviews,
      TT01: { requirementId: 'TT01', judgment: 'suitable' },
    },
  };
  const filtered = filterCollectiveList([assignedWithJudgment], {
    searchQuery: '',
    statusFilter: 'city_in_review',
  });
  assert.deepEqual(filtered, [assignedWithJudgment]);
  const statusColumn = buildCollectiveTableColumns({
    currentUser: actor,
    isManager: false,
    onOpenCollectiveWorkspace: () => {},
  }).find(({ key }) => key === 'status');
  assert.ok(statusColumn);
  assert.match(renderToStaticMarkup(statusColumn.renderCell(assignedWithJudgment, 0)), /Đang xét/);
  const bytes = buildCollectiveListWorkbook(filtered, actor, 'Đang xét', '2030–2031');
  const sheets = new TextDecoder().decode(bytes);
  assert.match(sheets, />Đang xét</);
  assert.match(sheets, /2030–2031/);
  assert.match(sheets, /17\/12\/2026/);
});
