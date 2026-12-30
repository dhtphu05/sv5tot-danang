import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createWhiteBirdApplication } from '../components/white-bird/whiteBirdStore';
import type { WhiteBirdApplication } from '../components/white-bird/whiteBirdTypes';
import { setApiActorContext } from '../shared/api/httpClient';
import { INITIAL_DEMO_COLLECTIVE_APPLICATION as seed } from '../staff/collective/collectiveFixtures';
import type { CollectiveApplication } from '../staff/collectiveTypes';
import { STAFF_DEMO_USERS } from '../staff/fixtures/staffDataset';
import { buildCollectiveDetailedWorkbook, loadDetailedCollectives } from '../staff/export/collectiveDetailedExport';
import { buildWhiteBirdDetailedWorkbook, downloadWhiteBirdDetailedExcel } from '../staff/export/whiteBirdDetailedExport';

const city = STAFF_DEMO_USERS.CITY_OFFICER;
function sheets(bytes: Uint8Array) {
  const xml = new TextDecoder().decode(bytes);
  assert.doesNotMatch(xml, /<f>|undefined|\[object Object\]|PRIVATE/);
  const names = [...xml.matchAll(/<sheet name="([^"]+)"/g)].map(m => m[1]);
  return Object.fromEntries([...xml.matchAll(/<worksheet [\s\S]*?<\/worksheet>/g)].map((m, i) => [names[i], m[0]]));
}

const tt: CollectiveApplication = {
  ...seed, id: 'portal', applicationCode: 'TT-001', status: 'city_under_review', schoolReview: undefined,
  representative: { fullName: 'Người đại diện', studentCode: '00123', phone: '0909000000' },
  tt01: { ...seed.tt01, decisionNumber: 'QĐ 01', referenceNotes: 'Nội dung A & B' },
  tt02: { ...seed.tt02, totalMembers: 32, participatingCount: 32, notes: 'Đủ thành viên' },
  tt03: { ...seed.tt03, recognizedCount: 0 },
  tt04: { ...seed.tt04, violationStatus: 'no_violations', confirmationDocNumber: 'XN 02' },
  cityRequirementReviews: {
    TT01: { requirementId: 'TT01', judgment: 'passed', officerNotes: 'PRIVATE' },
    TT02: { requirementId: 'TT02', judgment: 'suitable' },
    TT03: { requirementId: 'TT03', judgment: 'unsuitable' },
    TT04: { requirementId: 'TT04', judgment: 'passed' },
  },
};
test('collective groups by four city conclusions and preserves numbered declarations and zero counts', () => {
  const tabs = sheets(buildCollectiveDetailedWorkbook([
    tt, { ...tt, applicationCode: 'TT-002', id: 'b', cityRequirementReviews: {
      ...tt.cityRequirementReviews, TT03: { requirementId: 'TT03', judgment: 'needs_consideration' },
    } }, { ...tt, id: 'c', applicationCode: 'TT-003', status: 'school_review', cityReviewReadOnly: true },
  ], city, '2026'));
  assert.equal(Object.keys(tabs).length, 9);
  assert.match(tabs['Đạt 3 trên 4'], /TT-001/);
  assert.match(tabs['Chưa xét đủ'], /TT-002/);
  assert.match(tabs['Chờ chuyển giao'], /TT-003/);
  assert.doesNotMatch(tabs['Chờ chuyển giao'], /Đạt 3\/4/);
  for (const text of ['Người đại diện', '00123', '0909000000', 'QĐ 01', 'Nội dung A &amp; B', 'Đủ thành viên', '0/32', 'XN 02']) {
    assert.ok(tabs['Tất cả'].includes(text), text);
  }
  assert.equal(tabs['Đạt 3 trên 4'].match(/>1\. /g)?.length, 4);
});

test('collective combines both sources by id and public code, preserves relational fields and ignores drafts', async t => {
  const relational = {
    application: { id: 'rel', applicationCode: 'TT-REL', workflowStatus: 'CITY_IN_REVIEW',
      collectiveNameSnapshot: 'Chi hội mẫu', tt04ViolationStatus: 'NO_VIOLATIONS' },
    requirements: [
      { requirementCode: 'TT01', tt01RecognitionStatus: 'RECOGNIZED', tt01RecognizedCollectiveName: 'Tên ghi quyết định',
        tt01RecognizedAcademicYear: '2024–2025' },
      { requirementCode: 'TT04', tt04ScopeYear: 'Phạm vi 2025' },
    ],
  };
  const mock = t.mock.method(globalThis, 'fetch', async (url: string) => {
    assert.match(url, /includeWaiting=true/);
    if (url.includes('city-review')) return Response.json({ success: true, data: [
      relational, { ...relational, application: { ...relational.application, id: 'dup', applicationCode: tt.applicationCode } },
    ] });
    const { tt01, ...rest } = tt;
    return Response.json({ success: true, count: 2, data: [
      { ...rest, requirements: { tt01 } }, { ...tt, id: 'draft', applicationCode: 'TT-XXX', status: 'draft' },
    ] });
  });
  const rows = await loadDetailedCollectives();
  assert.equal(mock.mock.callCount(), 2);
  assert.equal(rows.length, 2);
  const all = sheets(buildCollectiveDetailedWorkbook(rows, city, '2026'))['Tất cả'];
  assert.match(all, /QĐ 01/);
  assert.match(all, /TT-REL/);
  assert.match(all, /Tên ghi quyết định/);
  assert.match(all, /2024–2025/);
  assert.match(all, /Phạm vi 2025/);
  mock.mock.mockImplementation(async (url: string) => url.includes('city-review')
    ? Response.json({ success: false }, { status: 500 }) : Response.json({ success: true, count: 1, data: [tt] }));
  await assert.rejects(loadDetailedCollectives());
});

const original = createWhiteBirdApplication({
  category: 'TRUYEN_LUA', nomineeType: 'INDIVIDUAL', nomineeName: 'Người được đề cử',
  studentId: '0012345', institutionName: 'Trường mẫu', academicYear: '2025–2026',
});
const wb: WhiteBirdApplication = {
  ...original, id: 'WB-01', status: 'awaiting_committee', wb01Judgment: 'approved', wb02Judgment: 'approved',
  wb03Judgment: 'rejected', wb01ReviewerNote: 'PRIVATE',
  requirements: {
    wb01: { ...original.requirements.wb01, nominatingUnitName: 'Đơn vị đề cử', nominatingDocumentNumber: 'VB 01' },
    wb02: {
      ...original.requirements.wb02, nomineeEmail: 'a@example.test', nomineeCurrentRole: 'Bí thư', nomineeGender: 'NU',
      nomineeDateOfBirth: '02/01/2003', nomineePoliticalStatus: 'DANG_VIEN', nomineePhone: '0901234567',
      officerTerms: [{ id: '1', position: 'Chi hội trưởng', unit: 'Khoa A', unitType: 'WITH_HOI',
        startMonthYear: '2024-11', endMonthYear: '', isCurrent: true }],
      annualAchievements: [{ id: '2', academicYear: '2025', achievementSummary: 'Giải A', roleOrPosition: 'Đại diện',
        awardLevel: 'TRUONG', documentReference: 'QĐ X' }],
      academicAndPriority: { otherAwards: 'Học bổng', gpaText: '3,8', scientificResearch: 'Đề tài B' },
    },
    wb03: { ...original.requirements.wb03, awardOrRecognitionSummary: 'Ghi nhận', decisionNumbersAndDates: 'QĐ 03' },
  },
};
test('9/1 groups by the required components for each category, keeps historical and waiting records', () => {
  const tabs = sheets(buildWhiteBirdDetailedWorkbook([
    wb,
    { ...wb, id: 'WB-02', category: 'UOM_MAM', nomineeType: 'COLLECTIVE', requirements: {
      ...wb.requirements, wb03: undefined as unknown as WhiteBirdApplication['requirements']['wb03'],
      wb02: { ...wb.requirements.wb02, leadRepresentative: 'Trưởng nhóm', solutionAndExecution: 'Giải pháp A' },
    } },
    { ...wb, id: 'WB-03', category: 'SANG_TAO', wb03Judgment: 'needs_supplement' },
    { ...wb, id: 'WB-04', status: 'school_review', cityReviewReadOnly: true },
  ], city, '2026'));
  assert.match(tabs['Đạt 2 trên 3'], /WB-01/);
  assert.match(tabs['Đạt 2 trên 2'], /WB-02/);
  assert.match(tabs['Đạt 2 trên 2'], /Giải pháp A/);
  assert.match(tabs['Đạt 2 trên 2'], /Trưởng nhóm/);
  assert.match(tabs['Chưa xét đủ'], /WB-03/);
  assert.match(tabs['Chờ chuyển giao'], /WB-04/);
  assert.doesNotMatch(tabs['Chờ chuyển giao'], /Đạt 2\/3/);
  assert.equal(tabs['Đạt 2 trên 3'].match(/>1\. /g)?.length, 3);
  for (const text of ['0012345', 'Bí thư', 'a@example.test', '0901234567', 'Đảng viên', 'Nữ', '02/01/2003',
    'Đơn vị đề cử', 'VB 01', 'Chi hội trưởng', '2024-11', 'Giải A', 'QĐ X', 'Đề tài B', 'Học bổng', 'Ghi nhận', 'QĐ 03']) {
    assert.ok(tabs['Đạt 2 trên 3'].includes(text), text);
  }
});

test('rejects non-officers, oversized disclosures and session changes before download', async t => {
  assert.throws(() => buildCollectiveDetailedWorkbook([tt], STAFF_DEMO_USERS.CITY_MANAGER, '2026'), /quyền/);
  assert.throws(() => buildWhiteBirdDetailedWorkbook([{ ...wb, requirements: {
    ...wb.requirements, wb02: { ...wb.requirements.wb02, impactAndResults: 'a'.repeat(32768) },
  } }], city, '2026'), /WB-01.*32.767/);
  t.after(() => setApiActorContext(null));
  setApiActorContext({ userId: city.id, role: 'CITY_OFFICER' });
  const request = t.mock.method(globalThis, 'fetch', async (url: string) => {
    assert.match(url, /white-bird\/applications\?includeWaiting=true/);
    setApiActorContext(null);
    return Response.json({ success: true, count: 1, data: [wb] });
  });
  await assert.rejects(downloadWhiteBirdDetailedExcel(city, '2026'), /đã thay đổi/);
  assert.equal(request.mock.callCount(), 1);
});

test('includes every listed collective member, beyond the relational preview, and rejects incomplete rosters', async t => {
  const members = Array.from({ length: 21 }, (_, i) => ({
    id: String(i), fullName: 'Hội viên ' + i, studentCode: '000' + i, isSchoolSv5tRecognized: i === 20,
    recognitionDecisionNumber: i === 20 ? 'QĐ cuối' : '', isParticipatingMovement: true,
  }));
  const item = {
    application: { id: 'rel', applicationCode: 'TT-REL', workflowStatus: 'CITY_IN_REVIEW',
      collectiveNameSnapshot: 'Chi hội mẫu', tt04ViolationStatus: 'NO_VIOLATIONS' },
    requirements: [],
    memberRosterPreview: { data: members.slice(0, 20), pagination: { hasMore: true, totalCount: 21 } },
  };
  let missing = false;
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.includes('city-review')) return Response.json({ success: true, data: [item] });
    if (url.includes('/rel/roster?page=1&limit=100')) return Response.json({ success: true, data: {
      data: missing ? members.slice(0, 20) : members, pagination: { hasMore: false, totalCount: 21 },
    } });
    return Response.json({ success: true, count: 0, data: [] });
  });
  const tabs = sheets(buildCollectiveDetailedWorkbook(await loadDetailedCollectives(), city, '2026'));
  assert.equal(tabs['Tất cả'].match(/Hội viên 20/g)?.length, 2);
  assert.match(tabs['Tất cả'], /QĐ cuối/);
  missing = true;
  await assert.rejects(loadDetailedCollectives(), /thành viên/);
});

test('preserves manual summaries and tolerates old records with malformed optional fields', () => {
  const legacy = {
    ...wb, id: 'WB-OLD', category: 'UOM_MAM', requirements: {
      wb02: { officerTerms: 'old', annualAchievements: [null], reportTitle: 'Nội dung cũ' },
      wb03: { awardOrRecognitionSummary: '1. [A] vb.pdf – ghi chú bổ sung', evidenceFiles: [
        null, { name: 'vb.pdf', customCategoryLabel: 'Giải cấp khoa', notes: 'Vòng chung kết' },
      ] },
    },
  } as unknown as WhiteBirdApplication;
  const tabs = sheets(buildWhiteBirdDetailedWorkbook([legacy, wb], city, '2026'));
  assert.match(tabs['Tất cả'], /Nội dung cũ/);
  assert.match(tabs['Tất cả'], /ghi chú bổ sung/);
  assert.match(tabs['Tất cả'], /Vòng chung kết/);
  assert.match(tabs['Tất cả'], /Giải cấp khoa/);
  assert.match(tabs['Tất cả'], /WB-01/);
  const oldTT = { ...tt, tt02: { notes: 42, structuredMembers: [null] } } as unknown as CollectiveApplication;
  assert.match(sheets(buildCollectiveDetailedWorkbook([oldTT], city, '2026'))['Tất cả'], /TT-001/);
});
