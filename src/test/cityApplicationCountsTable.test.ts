import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { test } from 'node:test';
import { resetExecutionModeOverride, setExecutionMode } from '../shared/config/executionMode';
import { STAFF_DEMO_USERS } from '../staff/fixtures/staffDataset';
import { StaffOverviewDashboard } from '../widgets/staff-backoffice/StaffOverviewAndWorkload';
import { CityApplicationCountsTable, CityUnitApplicationCountsTable } from '../widgets/staff-backoffice/CityApplicationCounts';

test('shows the three dossier types and totals without links or row actions', () => {
  const markup = renderToStaticMarkup(createElement(CityApplicationCountsTable, {
    counts: {
      individual: { created: 68, draft: 61, submitted: 7 },
      whiteBird: { created: 9, draft: 9, submitted: 0 },
      collective: { created: 1, draft: 1, submitted: 0 },
    },
  }));

  assert.match(markup, /Đã tạo<\/th>.*Bản nháp<\/th>.*Đã nộp<\/th>/);
  assert.match(markup, /Sinh viên 5 tốt – Cá nhân<\/th><td>68<\/td><td>61<\/td><td>7<\/td>/);
  assert.match(markup, /Giải thưởng 9\/1<\/th><td>9<\/td><td>9<\/td><td>0<\/td>/);
  assert.match(markup, /Tập thể Sinh viên 5 tốt<\/th><td>1<\/td><td>1<\/td><td>0<\/td>/);
  assert.match(markup, /Tổng<\/th><td>78<\/td><td>71<\/td><td>7<\/td>/);
  assert.doesNotMatch(markup, /<(a|button)\b/);
});

test('shows unit totals including zero and unassigned, and counts the selected dossier type separately', () => {
  const zero = { created: 0, draft: 0, submitted: 0 };
  const units = [
    {
      unitId: 'unit-udn',
      unitName: 'Đại học Đà Nẵng',
      individual: { created: 5, draft: 3, submitted: 2 },
      collective: { created: 2, draft: 1, submitted: 1 },
      whiteBird: { created: 1, draft: 1, submitted: 0 },
    },
    {
      unitId: 'unit-others',
      unitName: 'Đơn vị chưa nhận hồ sơ',
      individual: zero,
      collective: zero,
      whiteBird: zero,
    },
    {
      unitId: null,
      unitName: 'Chưa xác định đơn vị',
      individual: { created: 1, draft: 1, submitted: 0 },
      collective: zero,
      whiteBird: zero,
    },
  ];
  const renderFor = (track: 'all' | 'whiteBird') =>
    renderToStaticMarkup(createElement(CityUnitApplicationCountsTable, { units, track }));

  const all = renderFor('all');
  assert.match(all, /Đại học Đà Nẵng<\/th><td>8<\/td><td>5<\/td><td>3<\/td>/);
  assert.match(all, /Đơn vị chưa nhận hồ sơ<\/th><td>0<\/td><td>0<\/td><td>0<\/td>/);
  assert.match(all, /Chưa xác định đơn vị<\/th><td>1<\/td><td>1<\/td><td>0<\/td>/);
  assert.match(all, /Tổng<\/th><td>9<\/td><td>6<\/td><td>3<\/td>/);
  const award = renderFor('whiteBird');
  assert.match(award, /Đại học Đà Nẵng<\/th><td>1<\/td><td>1<\/td><td>0<\/td>/);
  assert.match(award, /Tổng<\/th><td>1<\/td><td>1<\/td><td>0<\/td>/);
});

test('adds the counts section only to the City Officer dashboard in backend mode', () => {
  const noop = () => {};
  const renderDashboard = (role: 'CITY_OFFICER' | 'CITY_MANAGER') =>
    renderToStaticMarkup(createElement(StaffOverviewDashboard, {
      currentUser: STAFF_DEMO_USERS[role],
      officerAssignedApps: [],
      officerMetrics: {
        totalAssigned: 0,
        notStarted: 0,
        supplementReturned: 0,
        needsRecheck: 0,
        underReview: 0,
        waitingSupplement: 0,
        completed: 0,
      },
      applicationTableColumns: [],
      selectedRowKey: null,
      onSelectRowKey: noop,
      onSelectRoute: noop,
      onSetStatusFilter: noop,
      onOpenApplicationReview: noop,
    }));

  try {
    setExecutionMode('BACKEND');
    assert.match(renderDashboard('CITY_OFFICER'), /Thống kê hồ sơ toàn hệ thống/);
    assert.doesNotMatch(renderDashboard('CITY_MANAGER'), /Thống kê hồ sơ toàn hệ thống/);
    setExecutionMode('DEMO');
    assert.doesNotMatch(renderDashboard('CITY_OFFICER'), /Thống kê hồ sơ toàn hệ thống/);
  } finally {
    resetExecutionModeOverride();
  }
});
