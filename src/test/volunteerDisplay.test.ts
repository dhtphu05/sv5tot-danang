import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { test } from 'node:test';
import { CriterionSection } from '../components/application/CriterionSection';
import { DECLARATION_CATALOG_INDEX } from '../components/application/FindDeclarationSearchBar';
import { computeDynamicPreSubmitAdvisories } from '../entities/application/studentApplicationMutators';
import { REGULATION_DATA } from '../demo/fixtures/regulationData';
import { buildCriteriaFromDefinitions, type ApplicationDeclaration } from '../demo/fixtures/studentApplication';

function declaration(value: string, days?: string, withFile = true): ApplicationDeclaration {
  return {
    id: value, value, metadata: { days: days ?? '' },
    evidenceFiles: withFile ? [{
      id: value, name: value + '.pdf', status: 'ready', fileType: 'pdf', size: '1 KB', uploadedAt: '01/05/2026',
    }] : [],
  };
}

const fiveDays = declaration('Mùa hè xanh', '5');
const award = declaration('Giấy khen cấp khoa');

function renderVolunteer(activities: ApplicationDeclaration[], awards: ApplicationDeclaration[], readOnly = true) {
  const volunteer = buildCriteriaFromDefinitions().find(c => c.id === 'volunteer')!;
  const requirements = volunteer.requirements.map(r => ({
    ...r, code: undefined, declarations: r.id === 'volunteer-activities' ? activities : awards,
  }));
  const group = { ...volunteer.groups[0], groupType: 'AT_LEAST_N' as const, minSelections: 1, requirements };
  const criterion = { ...volunteer, requirements, groups: [group] };
  const before = structuredClone(criterion);
  const html = renderToStaticMarkup(createElement(CriterionSection, {
    criterion, readOnly, isExpanded: true, customStatusLabel: readOnly ? 'Không đạt' : undefined,
    onToggleExpand() {}, onToggleRowExpand() {}, onOpenRegulation() {}, onInspectEvidence() {},
  }));
  assert.deepEqual(criterion, before);
  if (readOnly) assert.match(html, /Không đạt/);
  return html;
}

test('TC4 shows both requirements on existing dossiers and never treats either row as optional', () => {
  for (const readOnly of [true, false]) {
    const onlyActivities = renderVolunteer([fiveDays], [], readOnly);
    const onlyAward = renderVolunteer([], [award], readOnly);
    assert.match(onlyActivities, /1\/2 điều kiện · Chưa đủ TC4\.2/);
    assert.match(onlyAward, /1\/2 điều kiện · Chưa đủ TC4\.1</);
    for (const html of [onlyActivities, onlyAward]) {
      assert.match(html, /đạt đồng thời cả 02 điều kiện/);
      assert.match(html, />TC4\.1\.</);
      assert.match(html, />TC4\.2\.</);
      assert.match(html, /1\/2/);
      assert.doesNotMatch(html, /Đã hoàn thiện|ít nhất 01 trong 02|Tùy chọn khác/);
    }
  }
});

test('TC4 needs five documented days and a documented award, including one day per donation', () => {
  const fourDays = declaration('Chiến dịch', '4');
  const donation = declaration('Hiến máu', '7');
  assert.match(renderVolunteer([], []), /0\/2/);
  for (const html of [
    renderVolunteer([fourDays], [award]),
    renderVolunteer([fourDays, declaration('Chủ nhật xanh', '1', false)], [award]),
    renderVolunteer([donation], [award]),
    renderVolunteer([fiveDays], [declaration('Khen thưởng', undefined, false)]),
  ]) {
    assert.match(html, /1\/2/);
    assert.doesNotMatch(html, /Đã hoàn thiện/);
  }
  const complete = renderVolunteer([fourDays, donation], [award]);
  assert.match(complete, /5\/5 ngày TN/);
  assert.match(complete, /Đã hoàn thiện 2\/2 điều kiện bắt buộc/);
});

test('TC4 counts only documented days and does not read a campaign year as a duration', () => {
  const activity = { ...declaration('Mùa hè xanh 2026'), detail: 'Ngày 12/05 (3 ngày)' };
  const html = renderVolunteer([activity, declaration('Tiếp sức mùa thi', '2', false)], [award]);
  assert.match(html, /3\/5 ngày TN/);
  assert.match(html, /Chưa đủ TC4\.1/);
  assert.doesNotMatch(html, /Đã hoàn thiện/);
});

test('TC4 supports legacy evidence, text durations and the existing one-day default', () => {
  const legacy = declaration('Mùa hè xanh (3 ngày)');
  const { evidenceFiles, ...fields } = legacy;
  const html = renderVolunteer([
    JSON.parse(JSON.stringify({ ...fields, evidence: evidenceFiles })),
    declaration('Chủ nhật xanh'),
    { ...declaration('Hiến máu'), metadata: { volActivityType: 'blood_donation' } },
  ], [award]);
  assert.match(html, /Đã hoàn thiện 2\/2/);
});

test('TC4 guidance and search describe both mandatory items', () => {
  const rules = REGULATION_DATA.volunteer;
  const volunteer = buildCriteriaFromDefinitions().find(c => c.id === 'volunteer')!;
  const requirements = volunteer.requirements.map(r => r.id === 'volunteer-activities'
    ? { ...r, declarations: [declaration('Chủ nhật xanh', '1')] } : r);
  const guidance = computeDynamicPreSubmitAdvisories([{ ...volunteer, requirements }])
    .find(item => item.id === 'adv-volunteer-days-insufficient');
  assert.ok(guidance);
  assert.doesNotMatch(guidance.message, /hoặc/);
  assert.deepEqual(rules.sections.map(section => section.ruleType), ['mandatory', 'mandatory']);
  assert.doesNotMatch([rules.summary, ...rules.importantNotes].join(' '), /hoặc|ít nhất 01 trong 02/i);
  for (const item of DECLARATION_CATALOG_INDEX.filter(row => row.criterionId === 'volunteer')) {
    assert.doesNotMatch(item.groupTitle, /hoặc/i);
  }
});
