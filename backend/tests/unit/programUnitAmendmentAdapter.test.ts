import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { portalProgramAmendmentVersion, prepareProgramUnitAmendment } from '../../src/modules/unitAmendments/programUnitAmendmentAdapter';
import { applyProgramUnitAmendment, isOpenProgramUnitReview, openProgramUnitRequests } from '../../src/modules/unitAmendments/programUnitAmendmentPolicy';
import { assertProgramSupplementWriteVersion } from '../../src/modules/domainPortal/programSchoolReview.store';
import { applyProgramSchoolReviewAction, isUnreviewedProgram, type ProgramSchoolReview } from '../../src/modules/schoolReviews/programSchoolReview.policy';

const submittedAt = '2026-12-01T05:00:00.000Z';
const requestedAt = '2026-12-01T06:00:00.000Z';
const now = '2026-12-01T07:00:00.000Z';
const review: ProgramSchoolReview = {
  status: 'supplement_requested', seasonId: 'season-1', unitId: 'unit-udn', version: 5, submittedRevision: 2, submittedAt,
  criteria: { WB01: { status: 'met' }, WB02: { status: 'not_met', note: 'Thiếu tệp' } },
  supplement: { criteria: ['WB02'], note: 'Thêm báo cáo', requestedAt },
};
const officer = { id: 'officer-1', name: 'Cán bộ', unitId: 'unit-udn' };

describe('program unit amendments', () => {
  it('keeps an open request and unaffected assessment when a criterion changes', () => {
    const result = applyProgramUnitAmendment(review, ['WB02'], [], 3, now, officer);
    assert.equal(result.version, 6);
    assert.equal(result.submittedRevision, 3);
    assert.equal(result.submittedAt, submittedAt);
    assert.equal(result.startedAt, now);
    assert.equal(result.status, 'supplement_requested');
    assert.deepEqual(result.supplement, review.supplement);
    assert.deepEqual(result.criteria, { WB01: { status: 'met' } });
    assert.deepEqual(result.recheckCriteria, ['WB02']);
    assert.equal(isUnreviewedProgram(result), false);
  });

  it('closes only an explicitly selected currently open request and records the officer', () => {
    assert.deepEqual(openProgramUnitRequests(review), [{ id: requestedAt, criteria: ['WB02'], note: 'Thêm báo cáo' }]);
    const result = applyProgramUnitAmendment(review, [], [requestedAt], 3, now, officer);
    assert.equal(result.status, 'pending');
    assert.equal(result.supplement?.resolvedAt, now);
    assert.equal(result.supplement?.resolvedByUserId, officer.id);
    assert.equal(result.supplement?.resolvedByUnitId, officer.unitId);
    assert.equal(result.supplement?.resolvedByName, officer.name);
    assert.equal(result.supplement?.respondedAt, undefined);
    assert.deepEqual(openProgramUnitRequests(result), []);
    assert.throws(() => applyProgramUnitAmendment(review, ['WB02'], ['unknown'], 3, now, officer), {
      code: 'UNIT_AMENDMENT_REQUEST_CONFLICT',
    });
  });

  it('locks after a conclusion or transfer and clears recheck only on a fresh judgment', () => {
    for (const status of ['recommended', 'not_recommended', 'forwarded'] as const) {
      assert.equal(isOpenProgramUnitReview({ ...review, status }), false);
    }
    const result = applyProgramUnitAmendment(review, ['WB02'], [requestedAt], 3, now, officer);
    assert.throws(() => applyProgramSchoolReviewAction(
      result, { action: 'complete', recommendation: 'recommended', expectedVersion: 6 }, ['WB01'], new Date(now),
    ), { code: 'SCHOOL_REVIEW_INCOMPLETE' });
    const reassessed = applyProgramSchoolReviewAction(
      result, { action: 'criterion', criterion: 'WB02', judgment: 'met', expectedVersion: 6 },
      ['WB01'], new Date(now), ['WB01', 'WB02'],
    );
    assert.deepEqual(reassessed.recheckCriteria, []);
    assert.throws(() => applyProgramSchoolReviewAction(
      result, { action: 'criterion', criterion: 'WB02', judgment: 'met', expectedVersion: 5 },
      ['WB01'], new Date(now), ['WB01', 'WB02'],
    ), { code: 'VERSION_CONFLICT' });
  });

  it('continues to block unit amendments if regular review changes after conclusion', () => {
    const completed = applyProgramSchoolReviewAction(
      { ...review, status: 'pending' },
      { action: 'complete', recommendation: 'recommended', expectedVersion: 5 },
      ['WB01'], new Date(now),
    );
    const reviewedAgain = applyProgramSchoolReviewAction(
      completed, { action: 'criterion', criterion: 'WB01', judgment: 'met', expectedVersion: 6 },
      ['WB01'], new Date(now),
    );
    assert.equal(reviewedAgain.status, 'pending');
    assert.equal(isOpenProgramUnitReview(reviewedAgain), false);
    const legacyCompleted = { ...review, status: 'not_recommended' as const };
    const legacyReopened = applyProgramSchoolReviewAction(
      legacyCompleted, { action: 'criterion', criterion: 'WB01', judgment: 'met', expectedVersion: 5 },
      ['WB01'], new Date(now),
    );
    assert.equal(isOpenProgramUnitReview(legacyReopened), false);
  });

  it('sanitizes staff changes and invalidates both TT02/TT03 when the denominator changes', () => {
    const official = {
      id: 'dossier-1', collectiveName: 'Tên gốc', preparedByUserId: 'owner',
      institutionId: 'inst-dut', schoolReviewUnitId: 'unit-udn', submittedAt,
      tt01: { issuingUnitName: 'Đơn vị cũ' }, tt02: { totalMembers: 20, participatingCount: 10 },
      tt03: { recognizedCount: 5 }, tt04: { confirmingUnitName: 'Đơn vị' },
    };
    const result = prepareProgramUnitAmendment('collective', official, {
      ...official, id: 'another-dossier', collectiveName: 'Tên đổi', preparedByUserId: 'other',
      schoolReviewUnitId: 'other-unit', submittedAt: now, tt02: { totalMembers: 22 },
    });
    assert.deepEqual(result.changedCriteria, ['TT02', 'TT03']);
    assert.equal(result.application.id, official.id);
    assert.equal(result.application.collectiveName, official.collectiveName);
    assert.equal(result.application.preparedByUserId, official.preparedByUserId);
    assert.equal(result.application.schoolReviewUnitId, official.schoolReviewUnitId);
    assert.equal(result.application.submittedAt, submittedAt);
    assert.equal(result.application.tt02.totalMembers, 22);
    assert.equal(result.application.tt02.participatingCount, 10);
  });

  it('invalidates an officer editing version after a legacy applicant edit without a review-version increment', () => {
    const dossier = { id: 'before', status: 'school_review', schoolReview: review, requirements: { wb01: { endorsementSummary: 'old' } } };
    const changed = { ...dossier, requirements: { wb01: { endorsementSummary: 'new' } } };
    assert.equal(portalProgramAmendmentVersion(dossier), portalProgramAmendmentVersion(structuredClone(dossier)));
    assert.notEqual(portalProgramAmendmentVersion(dossier), portalProgramAmendmentVersion(changed));
  });

  it('preserves changes from either view of the normalized collective shared roster', () => {
    const member = {
      id: 'member-1', studentCode: '001', fullName: 'Tên cũ', dataOrigin: 'MANUAL',
      isParticipatingMovement: true, isSchoolSv5tRecognized: true,
    };
    const official = {
      relationalProjection: true,
      tt02: { totalMembers: 2, participatingCount: 1, structuredMembers: [member] },
      tt03: { recognizedCount: 1, structuredRecognizedMembers: [member] },
    };
    const revised = prepareProgramUnitAmendment('collective', official, {
      tt03: { structuredRecognizedMembers: [{ ...member, fullName: 'Tên đã sửa' }] },
    });
    assert.deepEqual(revised.changedCriteria, ['TT02', 'TT03']);
    assert.equal(revised.application.tt02.structuredMembers[0].fullName, 'Tên đã sửa');
    assert.equal(revised.application.tt03.structuredRecognizedMembers[0].fullName, 'Tên đã sửa');
    const removed = prepareProgramUnitAmendment('collective', official, {
      tt02: { structuredMembers: [] },
    });
    assert.deepEqual(removed.application.tt03.structuredRecognizedMembers, []);
    assert.equal(removed.application.tt03.recognizedCount, 0);
  });

  it('accepts old owner supplement writes only with the authoritative revision after a unit amendment', () => {
    const untouched = { status: 'school_review', schoolReview: review };
    assert.doesNotThrow(() => assertProgramSupplementWriteVersion(untouched, undefined));
    const amended = {
      ...untouched,
      submittedRevision: 3,
      lastUnitAmendment: { criteria: ['WB02'], publishedAt: now, unitName: 'ĐHĐN', closedRequestIds: [] },
    };
    for (const stale of [undefined, 2, '3x']) {
      assert.throws(() => assertProgramSupplementWriteVersion(amended, stale), { code: 'APPLICATION_REVISION_CONFLICT' });
    }
    assert.doesNotThrow(() => assertProgramSupplementWriteVersion(amended, '3'));
  });
});
