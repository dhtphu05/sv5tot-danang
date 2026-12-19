import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ApplicationCriterion, ApplicationEvidence, ApplicationRequirement } from '../demo/fixtures/studentApplication';
import { locateIndividualEvidence, locateProgramEvidence } from '../staff/components/review/reviewEvidenceLocation';

const file = (id: string): ApplicationEvidence => ({
  id, name: 'Xác nhận.pdf', fileType: 'pdf', size: '100 KB', uploadedAt: '2026-12-10', status: 'ready',
});
const a = file('a');
const b = file('b');
const declarations = [
  { id: 'first', value: 'Hoạt động A', evidenceFiles: [a] },
  { id: 'second', value: 'Hoạt động B', evidenceFiles: [b] },
];
const requirement: ApplicationRequirement = {
  id: 'activities', criterionId: 'volunteer', title: 'Hoạt động', ruleBadge: '', status: 'ready', declarations,
};
const criterion: ApplicationCriterion = {
  id: 'volunteer', name: 'Tình nguyện tốt', number: 4, shortSummary: '', statusLabel: '', requirements: [],
  groups: [{ id: 'group', criterionId: 'volunteer', title: '', groupType: 'OPTIONAL', ruleBadge: '', requirements: [requirement] }],
};
const app = { criteria: [criterion], otherAchievements: [{ ...declarations[0], evidenceFiles: [file('award')] }] };
const focus = { criterionCode: 'VOLUNTEER', requirementId: 'activities', declarationId: 'second', evidenceId: 'b' };

test('selecting a file updates its declaration even when the visible names match', () => {
  const first = locateIndividualEvidence(app, a);
  const second = locateIndividualEvidence(app, first!.evidenceList[1]);
  assert.equal(first?.scope.declarationId, 'first');
  assert.equal(second?.scope.declarationId, 'second');
  assert.equal(second?.declaration.value, 'Hoạt động B');
  assert.equal(second?.scope.requirementId, 'activities');
  assert.equal(second?.scope.criterionId, 'volunteer');
  assert.equal(second?.evidence, b);
  assert.deepEqual(locateIndividualEvidence(app, focus), second);
});

test('review deep links validate full location and support direct requirements and other achievements', () => {
  const direct = { criteria: [{ ...criterion, groups: [], requirements: [requirement] }] };
  assert.equal(locateIndividualEvidence(direct, focus)?.evidence, b);
  for (const field of ['criterionCode', 'requirementId', 'declarationId', 'evidenceId']) {
    assert.equal(locateIndividualEvidence(app, { ...focus, [field]: 'other' }), undefined);
  }
  const award = locateIndividualEvidence(app, {
    criterionCode: 'OTHER_ACHIEVEMENTS', requirementId: 'other-achievements-general', declarationId: 'first', evidenceId: 'award',
  });
  assert.equal(award?.scope.criterionId, 'other_achievements');
  assert.equal(award?.evidence.id, 'award');
});

test('two identical evidence IDs on separate declarations are selected via their exact occurrence', () => {
  const other = { ...a };
  const duplicate = { ...requirement, declarations: [declarations[0], { ...declarations[1], evidenceFiles: [other] }] };
  const direct = { criteria: [{ ...criterion, groups: [], requirements: [duplicate] }] };
  assert.equal(locateIndividualEvidence(direct, other)?.scope.declarationId, 'second');
  assert.equal(locateIndividualEvidence(direct, { ...a }), undefined);
  assert.equal(locateIndividualEvidence(direct, { ...focus, evidenceId: 'a' })?.evidence, other);
});

test('collective and 9/1 review deep links never fall back to a file under a different section', () => {
  for (const section of ['TT01', 'WB03']) {
    const sections = [{ id: section, evidence: [a, b] }, { id: 'other', evidence: [file('b')] }];
    const item = { criterionCode: section, evidenceId: 'b' };
    assert.equal(locateProgramEvidence(sections, item)?.file, b);
    assert.equal(locateProgramEvidence(sections, { ...item, criterionCode: 'unknown' }), undefined);
    assert.equal(locateProgramEvidence(sections, { ...item, evidenceId: 'unknown' }), undefined);
  }
});
