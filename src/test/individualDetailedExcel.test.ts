import assert from 'node:assert/strict';
import { test } from 'node:test';
import { STAFF_DEMO_USERS } from '../staff/fixtures/staffDataset';
import { setApiActorContext } from '../shared/api/httpClient';
import { buildIndividualDetailedWorkbook, downloadIndividualDetailedExcel, type IndividualExportDossier } from '../staff/export/individualDetailedExport';

const dossier: IndividualExportDossier = {
  applicationId: 'CN-MAU',
  schoolReviewUnitName: 'Đơn vị sơ tuyển',
  profile: {
    fullName: 'Họ tên mẫu', studentCode: '000123', gender: 'Nữ', dateOfBirth: '02/03/2004', ethnicity: 'Kinh',
    homeProvince: 'Quảng Nam', institutionName: 'Trường A', facultyName: 'Khoa A', className: '23B',
    academicYearNumber: 3, educationLevel: 'Đại học', unionPosition: 'Bí thư Chi đoàn',
    politicalStatus: 'Đoàn viên', phoneNumber: '0900123456', email: 'mau@example.test',
  },
  criteria: [
    { id: 'academic', requirements: [
      { id: 'academic-nckh', code: 'TC2.2', declarations: [
        { value: 'Đề tài A & B', detail: 'Giải nhất' }, { value: 'Đề tài C' },
      ] },
      { id: 'academic-gpa', code: 'TC2.1', declarations: [{ value: 'GPA 3,8' }] },
    ] },
    { id: 'ethics', requirements: [{ id: 'ethics-law', declarations: [{ value: 'Chấp hành tốt' }] }] },
    { id: 'physical', requirements: [{ id: 'physical-sport', declarations: [{ value: 'Bơi lội' }] }] },
    { id: 'volunteer', requirements: [{ id: 'volunteer-activities', declarations: [
      { value: 'Mùa hè xanh', organizer: 'Đoàn trường', duration: '5 ngày' },
    ] }] },
    { id: 'integration', requirements: [{ id: 'integration-contest', declarations: [{ value: 'Hùng biện' }] }] },
  ],
  otherAchievements: [{ value: 'Học bổng' }, { value: 'Giải <sáng tạo>' }],
};

const city = STAFF_DEMO_USERS.CITY_OFFICER;
const workbook = (rows: IndividualExportDossier[]) =>
  new TextDecoder().decode(buildIndividualDetailedWorkbook(rows, city, '2030–2031'));

test('detailed export groups numbered declarations per criterion across requirements, with no TC prefixes', () => {
  const xml = workbook([dossier]);
  assert.equal(xml.slice(0, 2), 'PK');
  for (const field of [...Object.values(dossier.profile), dossier.applicationId, dossier.schoolReviewUnitName]) {
    assert.ok(xml.includes('>' + field + '</t>'), 'Missing profile field ' + field);
  }
  assert.match(xml, /Đạo đức tốt.*Học tập tốt.*Thể lực tốt.*Tình nguyện tốt.*Hội nhập tốt.*Thành tích khác/);
  assert.match(xml, />1\. GPA 3,8\n2\. Đề tài A &amp; B \(Giải nhất\)\n3\. Đề tài C<\/t>/);
  assert.match(xml, />1\. Học bổng\n2\. Giải &lt;sáng tạo&gt;<\/t>/);
  for (const value of ['Chấp hành tốt', 'Bơi lội', 'Mùa hè xanh · Đoàn trường · 5 ngày', 'Hùng biện']) {
    assert.ok(xml.includes('>1. ' + value + '</t>'));
  }
  assert.doesNotMatch(xml, /TC2\.|academic-nckh|<row r="2" ht="22"[^>]*><c r="A2" t="n"/);
  assert.match(xml, /wrapText="1"/);
  assert.match(xml, /2030–2031/);
});

test('keeps one row per dossier, correct STT, literal text and no stale or missing-cell placeholders', () => {
  const rows = Array.from({ length: 26 }, (_, index) => ({
    applicationId: 'CN-' + index, profile: { fullName: '=2+3', studentCode: '00' + index },
    criteria: [], otherAchievements: [{ value: 'A\u0001B' }],
  }));
  const xml = workbook(rows);
  assert.match(xml, /<c r="A27" t="n"[^>]*><v>26<\/v>/);
  assert.match(xml, /autoFilter ref="A1:[A-Z]+27"/);
  assert.match(xml, /1\. AB/);
  assert.doesNotMatch(xml, /<f>|undefined|null|GPA|Nguyễn Minh Anh/);
  assert.equal((xml.match(/1\. AB/g) || []).length, 52);
});

test('each dossier appears in the overview and exactly one city outcome or unfinished tab', () => {
  const ids = ['ethics', 'academic', 'physical', 'volunteer', 'integration'];
  const complete = [5, 4, 3, 2, 1, 0].map((met) => ({
    ...dossier, applicationId: 'DONE-' + met,
    criteriaReview: ids.map((criterionId, index) => ({
      criterionId, status: 'reviewed' as const, conclusion: index < met ? 'pass' as const : 'fail' as const,
      noteSummary: 'Không đạt',
    })),
  }));
  const xml = workbook([
    ...complete,
    { ...complete[0], applicationId: 'PENDING', criteriaReview: complete[0].criteriaReview.slice(0, 4) },
    { ...complete[0], applicationId: 'SCHOOL', cityReviewReadOnly: true },
  ]);
  const tabs = [...xml.matchAll(/<sheet name="([^"]+)"/g)].map(match => match[1]);
  const sheets = [...xml.matchAll(/<worksheet [\s\S]*?<\/worksheet>/g)].map(match => match[0]);
  assert.deepEqual(tabs, ['Tất cả', ...[5, 4, 3, 2, 1, 0].map(n => 'Đạt ' + n + ' trên 5'),
    'Chưa xét đủ', 'Chờ chuyển giao', 'Thông tin xuất']);
  const keys = [...complete.map(row => row.applicationId), 'PENDING', 'SCHOOL'];
  assert.equal(sheets.length, tabs.length);
  keys.forEach((key, index) => {
    assert.ok(sheets[0].includes('>' + key + '<'));
    assert.deepEqual(keys.filter(id => sheets[index + 1].includes('>' + id + '<')), [key]);
    assert.match(sheets[index + 1], /<c r="A2" t="n"[^>]*><v>1<\/v>/);
  });
  assert.match(sheets[7], /Đã xét 4\/5 · 4 đạt/);
  assert.match(sheets[8], /Chờ trường chuyển giao/);
  assert.doesNotMatch(sheets[8], /Đạt 5\/5/);
});

test('rejects other roles and oversize cells without silently truncating a declaration', () => {
  assert.throws(() => buildIndividualDetailedWorkbook([dossier], STAFF_DEMO_USERS.CITY_MANAGER, ''), /quyền/);
  assert.throws(() => workbook([{ ...dossier, otherAchievements: [{ value: 'a'.repeat(32767) }] }]), /CN-MAU.*Thành tích khác/);
});

test('prevents export under a different officer or replaced session and refuses incomplete responses', async t => {
  const actor = { userId: city.id, role: city.primaryRole };
  t.after(() => setApiActorContext(null));
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ success: true, count: 1, data: [] }));
  setApiActorContext({ ...actor, userId: 'other' });
  await assert.rejects(downloadIndividualDetailedExcel(city, '2030'), /quyền/);
  assert.equal(fetch.mock.callCount(), 0);
  setApiActorContext(actor);
  await assert.rejects(downloadIndividualDetailedExcel(city, '2030'), /Chưa tải đủ/);
  fetch.mock.mockImplementation(async () => {
    setApiActorContext(null);
    return Response.json({ success: true, count: 1, data: [dossier] });
  });
  await assert.rejects(downloadIndividualDetailedExcel(city, '2030'), /đã thay đổi/);
});
