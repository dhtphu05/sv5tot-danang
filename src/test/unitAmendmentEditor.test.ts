import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { UnitAmendmentConfirmation } from '../staff/components/school/UnitAmendmentEditor';
import { UnitAmendmentFields } from '../staff/components/school/UnitAmendmentFields';
import { getProgramSection, rebaseUnitAmendment, updateProgramSection } from '../staff/components/school/unitAmendmentEditorModel';

test('gives the officer one publication action and shows every criterion in the request before closure', () => {
  const html = renderToStaticMarkup(createElement(UnitAmendmentConfirmation, {
    track: 'collective', reason: '', onReasonChange: () => {},
    openRequests: [{ id: 'request-1', criteria: ['TT02', 'TT03'] }],
    closedRequestIds: [], onChangeClosedRequests: () => {}, canSave: false, busy: false,
  }));
  assert.match(html, /Lý do bổ sung/);
  assert.match(html, /TT02/);
  assert.match(html, /TT03/);
  assert.match(html, /Đóng yêu cầu này/);
  assert.equal((html.match(/Lưu bổ sung/g) ?? []).length, 1);
  const submit = html.match(/<button\b[^>]*type="submit"[^>]*>/)?.[0] ?? '';
  assert.match(submit, /\bdisabled=""/);
});

test('updates the authoritative Tập thể criterion and its duplicate projection without modifying the prior object', () => {
  const group = { totalMembers: 32, notes: 'Bản đã nộp', evidenceFiles: [{ id: 'original.pdf', name: 'Bản gốc.pdf' }] };
  const original = { id: 'case-1', tt02: group, requirements: { tt02: group, tt03: { recognizedCount: 20 } } };
  const updated = updateProgramSection(original, 'collective', 'TT02', (section) => ({ ...section, notes: 'Đã điều chỉnh' }));
  assert.equal(getProgramSection(updated, 'collective', 'TT02').notes, 'Đã điều chỉnh');
  assert.equal((updated.requirements as typeof original.requirements).tt02.notes, 'Đã điều chỉnh');
  assert.deepEqual(original.tt02, group);
  assert.deepEqual(updated.requirements && (updated.requirements as typeof original.requirements).tt03, { recognizedCount: 20 });
});

test('rebases untouched changes and blocks reusing a stale value when another editor changed the same field', () => {
  const base = { requirements: { wb01: { note: 'Trước', date: '10/12' }, wb02: { reportTitle: 'Cũ' } }, review: { version: 1 } };
  const working = { ...base, requirements: { ...base.requirements, wb01: { ...base.requirements.wb01, note: 'Tôi bổ sung' } } };
  const next = { ...base, requirements: { ...base.requirements, wb02: { reportTitle: 'Cán bộ khác bổ sung' } }, review: { version: 2 } };
  assert.deepEqual(rebaseUnitAmendment(base, working, next), {
    ...next,
    requirements: { wb01: working.requirements.wb01, wb02: next.requirements.wb02 },
  });
  const conflict = { ...next, requirements: { ...next.requirements, wb01: { ...base.requirements.wb01, note: 'Người khác sửa' } } };
  assert.equal(rebaseUnitAmendment(base, working, conflict), null);
  assert.equal(working.requirements.wb01.note, 'Tôi bổ sung');
});


test('shows the saved TT04 confirmation date when staff open the criterion', () => {
  const html = renderToStaticMarkup(createElement(UnitAmendmentFields, {
    track: 'collective', criterion: 'TT04', source: 'relational',
    draft: { tt04: { confirmationDate: '2026-11-22' } },
    update: () => {}, upload: async () => [], onError: () => {},
  }));
  assert.match(html, /Ngày xác nhận<\/span><input[^>]*value="2026-11-22"/);
});
