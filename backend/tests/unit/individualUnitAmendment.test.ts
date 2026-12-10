import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  assertIndividualUnitAmendmentRequestsRemainActionable,
  isIndividualUnitAmendmentEligible,
  prepareIndividualUnitAmendment,
  projectIndividualUnitAmendmentReview,
} from '../../src/modules/unitAmendments/individualUnitAmendmentAdapter';
import { selectIndividualStudentSupplementRequests } from '../../src/modules/unitAmendments/individualUnitAmendmentWrites';

const actor = { id: 'officer-qa', email: 'officer@example.com', name: 'Cán bộ kiểm thử', role: 'SCHOOL_OFFICER', authenticated: true } as const;

const normalized = {
  schoolReviewUnitId: 'unit-udn', submittedToSchoolAt: new Date('2026-12-09T04:00:00Z'),
  currentReviewStage: 'SCHOOL_PRELIMINARY', schoolPreliminaryStatus: 'SCHOOL_IN_REVIEW', cityWorkflowStatus: 'NOT_AT_CITY',
};
const criterion = (id: string, value = 'Bản đã nộp') => ({
  id, groups: [], requirements: [{ id: `${id}-req`, declarations: [{
    id: `${id}-decl`, value, evidenceFiles: [],
  }] }],
});
const application = {
  applicationId: 'APP-2026-DN-UNIT-QA', seasonId: 'season-2025-2026', submittedAt: '09/12/2026',
  schoolReviewUnitId: 'unit-udn', status: 'under_review', reviewStage: 'SCHOOL', schoolPreliminaryStatus: 'under_review',
  student: { fullName: 'Sinh viên kiểm thử', studentId: 'QA01' },
  criteria: [criterion('academic'), criterion('physical')], otherAchievements: [],
};
const staff = {
  applicationId: application.applicationId, schoolReviewUnitId: 'unit-udn', currentReviewStage: 'SCHOOL',
  schoolPreliminaryStatus: 'under_review', workflowStatus: 'under_review', reviewedCriteriaCount: 2,
  criteriaReview: ['academic', 'physical'].map((criterionId) => ({ criterionId, status: 'reviewed', noteSummary: 'Đạt' })),
  workspaceState: {
    hasStartedReview: true, criterionCompletedMap: { academic: true, physical: true },
    criterionConclusions: { academic: { conclusion: 'pass' }, physical: { conclusion: 'pass' } },
    criteriaJudgments: { academic: { status: 'reviewed' }, physical: { status: 'reviewed' } },
    scopeRecords: { 'decl:academic-decl': { criterionId: 'academic' }, 'req:physical-req': { criterionId: 'physical' } },
    evidenceRecords: {},
  },
};

test('unit amendment allows an already started school review only before its conclusion', () => {
  assert.equal(isIndividualUnitAmendmentEligible(application, staff, normalized), true);
  assert.equal(isIndividualUnitAmendmentEligible(application, staff, { ...normalized, schoolReviewedAt: new Date() }), false);
  assert.equal(isIndividualUnitAmendmentEligible(application, { ...staff, schoolPreliminaryStatus: 'preliminary_completed' }, normalized), false);
  assert.equal(isIndividualUnitAmendmentEligible(application, { ...staff, schoolReviewUnitId: 'unit-other' }, normalized), false);
  assert.equal(isIndividualUnitAmendmentEligible(application, staff, { ...normalized, forwardingBatchId: 'forwarded' }), false);
  assert.equal(isIndividualUnitAmendmentEligible({ ...application, unitAmendmentSchoolConcludedAt: '2026-12-10T04:00:00Z' }, staff, normalized), false);
});

test('unit amendment derives changed criteria and preserves the student identity and first submission', () => {
  const edited = prepareIndividualUnitAmendment({
    id: application.applicationId, seasonId: application.seasonId, unitId: 'unit-udn', unitName: 'Đại học Đà Nẵng',
    eligible: true, reviewVersion: '1', openRequests: [], application,
  }, {
    ...application, student: { fullName: 'Tên gửi từ trình duyệt', studentId: 'Khác' }, submittedAt: '01/01/2001',
    criteria: [criterion('academic', 'Bản đơn vị bổ sung'), criterion('physical')],
  });
  assert.deepEqual(edited.changedCriteria, ['academic']);
  assert.deepEqual(edited.application.student, application.student);
  assert.equal(edited.application.submittedAt, application.submittedAt);
  assert.deepEqual(edited.application.criteria[1], application.criteria[1]);
});

test('unit amendment drops only the affected reviews and records officer closure separately', () => {
  const first = { id: 'request-academic', criterionId: 'academic', status: 'active', staffStatus: 'waiting_student' };
  const second = { id: 'request-physical', criterionId: 'physical', status: 'active', staffStatus: 'waiting_student' };
  const result = projectIndividualUnitAmendmentReview({
    ...application, supplementRequests: [first, second],
  }, {
    ...staff, workspaceState: { ...staff.workspaceState, supplementRequests: [first, second] },
  }, {
    version: 2, updatedAt: '2026-12-10T04:00:00.000Z', actor,
    affectedCriteria: ['academic'], closedRequestIds: [first.id], reason: 'Đơn vị nhận được bản chính.',
  });
  assert.equal(result.staff.reviewedCriteriaCount, 1);
  assert.deepEqual(result.staff.unitAmendmentNeedsRecheck, ['academic']);
  assert.equal(result.staff.criteriaReview[0].status, 'not_reviewed');
  assert.equal(result.staff.criteriaReview[1].status, 'reviewed');
  assert.deepEqual(Object.keys(result.staff.workspaceState.criterionConclusions), ['physical']);
  assert.deepEqual(Object.keys(result.staff.workspaceState.scopeRecords), ['req:physical-req']);
  assert.equal(result.application.supplementRequests[0].resolutionLabel, 'Đơn vị đã xử lý');
  assert.equal(result.application.supplementRequests[0].resolvedByUserId, 'officer-qa');
  assert.equal(result.application.supplementRequests[0].respondedAt, undefined);
  assert.deepEqual(result.application.supplementRequests[1], second);
  assert.equal(result.application.status, 'supplement_required');
});

test('an open request keeps its declaration and evidence actionable unless the unit closes it', () => {
  const academic = criterion('academic');
  const original = { ...application, criteria: [{ ...academic, requirements: [{ ...academic.requirements[0], declarations: [{
    ...academic.requirements[0].declarations[0], evidenceFiles: [{ id: 'ev-old' }],
  }] }] }] };
  const replacedFile = { ...application, criteria: [academic] };
  const removedDeclaration = { ...application, criteria: [{ ...academic, requirements: [{ ...academic.requirements[0], declarations: [] }] }] };
  const request = {
    id: 'request-active', criterionId: 'academic', requirementId: 'academic-req', declarationId: 'academic-decl',
    status: 'active', staffStatus: 'waiting_student',
  };
  const evidenceRequest = { ...request, evidenceId: 'ev-old' };
  assert.throws(() => assertIndividualUnitAmendmentRequestsRemainActionable(original, removedDeclaration, [request], []),
    { code: 'UNIT_AMENDMENT_SUPPLEMENT_TARGET_REQUIRED' });
  assert.throws(() => assertIndividualUnitAmendmentRequestsRemainActionable(original, replacedFile, [evidenceRequest], []),
    { code: 'UNIT_AMENDMENT_SUPPLEMENT_TARGET_REQUIRED' });
  assert.doesNotThrow(() => assertIndividualUnitAmendmentRequestsRemainActionable(original, replacedFile, [request], []));
  assert.doesNotThrow(() => assertIndividualUnitAmendmentRequestsRemainActionable(original, replacedFile, [evidenceRequest], [request.id]));
});

test('a student responding to one request cannot mark another open request as returned', () => {
  const open = [{ id: 'selected', criterionId: 'academic' }, { id: 'still-open', criterionId: 'physical' }];
  assert.deepEqual(selectIndividualStudentSupplementRequests(open, 'selected', true), {
    answered: [open[0]], remaining: [open[1]],
  });
  assert.deepEqual(selectIndividualStudentSupplementRequests(open, 'expired', true), { answered: [], remaining: open });
});
