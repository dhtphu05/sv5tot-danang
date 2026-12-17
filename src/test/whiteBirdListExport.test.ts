import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createWhiteBirdApplication } from '../components/white-bird/whiteBirdStore';
import type { WhiteBirdApplication } from '../components/white-bird/whiteBirdTypes';
import { STAFF_DEMO_USERS } from '../staff/fixtures/staffDataset';
import {
  filterWhiteBirdReviewList,
  generateWhiteBirdReviewListXlsx,
} from '../widgets/staff-backoffice/whiteBirdReviewList';

const submittedAt = '2026-10-10T02:00:00Z';
const forwardedAt = '2026-10-11T04:30:00Z';
const seed = createWhiteBirdApplication({
  category: 'TRUYEN_LUA',
  nomineeType: 'INDIVIDUAL',
  nomineeName: 'Nguyễn Ánh',
  institutionName: 'Trường Kiểm thử',
  studentId: '0012345',
  academicYear: '2025–2026',
});
const applications: WhiteBirdApplication[] = [
  {
    ...seed,
    id: 'WB-SELECTED',
    nominationTitle: 'Đề cử Ánh',
    status: 'submitted',
    submittedAt,
    schoolReview: {
      seasonId: '2025-2026',
      unitId: 'unit-test',
      status: 'forwarded',
      version: 1,
      criteria: {},
      submittedAt,
      forwardedAt,
    },
    reviewedByOfficerName: 'Cán bộ kiểm thử',
    wb01Judgment: 'approved',
  },
  { ...seed, id: 'WB-OTHER-CATEGORY', category: 'UOM_MAM', status: 'submitted' },
  { ...seed, id: 'WB-OTHER-NOMINEE', nominationTitle: 'Đề cử Bình', nomineeName: 'Trần Bình', status: 'submitted' },
  {
    ...seed,
    id: 'WB-WAITING',
    status: 'school_review',
    cityReviewReadOnly: true,
    schoolReview: {
      seasonId: '2025-2026',
      unitId: 'unit-test',
      status: 'recommended',
      version: 1,
      criteria: {},
      submittedAt,
      forwardedAt,
    },
  },
];

const exportOptions = {
  exporter: STAFF_DEMO_USERS.CITY_OFFICER,
  exportedAt: new Date('2026-10-12T03:00:00Z'),
  schoolYear: '2025–2026',
};

test('9/1 Excel uses the same filtered applications as the visible list', () => {
  const filters = { searchQuery: '  NGUYỄN ÁNH ', category: 'TRUYEN_LUA', status: 'submitted' } as const;
  const filtered = filterWhiteBirdReviewList(applications, filters);
  assert.deepEqual(filtered.map(({ id }) => id), ['WB-SELECTED']);

  const file = generateWhiteBirdReviewListXlsx({ ...exportOptions, applications: filtered, filters });
  assert.deepEqual(Array.from(file.slice(0, 4)), [0x50, 0x4b, 0x03, 0x04]);
  const xml = new TextDecoder().decode(file);
  for (const expected of ['WB-SELECTED', '0012345', 'Đề cử Ánh', 'Thành phố mới tiếp nhận', 'Cán bộ kiểm thử', '11/10/2026 · 11:30']) {
    assert.ok(xml.includes(expected), expected);
  }
  for (const excluded of ['WB-OTHER-CATEGORY', 'WB-OTHER-NOMINEE', 'WB-WAITING']) {
    assert.ok(!xml.includes(excluded), excluded);
  }
});

test('9/1 Excel labels read-only preview rows as waiting for the school to transfer', () => {
  const filters = { searchQuery: '', category: 'ALL', status: 'waiting_for_transfer' } as const;
  const filtered = filterWhiteBirdReviewList(applications, filters);
  assert.deepEqual(filtered.map(({ id }) => id), ['WB-WAITING']);

  const file = generateWhiteBirdReviewListXlsx({ ...exportOptions, applications: filtered, filters });
  const xml = new TextDecoder().decode(file);
  assert.ok(xml.includes('WB-WAITING'));
  assert.ok(xml.includes('Chờ Trường chuyển giao'));
  assert.ok(!xml.includes('WB-SELECTED'));
  assert.ok(!xml.includes('11/10/2026 · 11:30'));
});
