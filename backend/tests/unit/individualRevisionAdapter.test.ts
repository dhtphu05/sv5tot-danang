import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildIndividualRevision,
  individualRevisionEvidenceIds,
  isIndividualPendingRevision,
} from '../../src/modules/applicationRevisions/individualRevisionAdapter';
import {
  isProtectedIndividualSnapshot,
  rememberIndividualRevisionSeason,
} from '../../src/modules/applicationRevisions/individualRevisionStatus';

const application = {
  applicationId: 'individual-revision-test',
  reviewStage: 'SCHOOL',
  status: 'under_review',
  schoolPreliminaryStatus: 'pending_intake',
  submittedAt: '24/11/2026',
};
const staff = {
  applicationId: application.applicationId,
  currentReviewStage: 'SCHOOL',
  schoolPreliminaryStatus: 'pending_intake',
  schoolRecommendation: 'pending',
  workflowStatus: 'unassigned',
  reviewedCriteriaCount: 0,
  criteriaReview: [{ status: 'not_reviewed' }],
};
const relational = {
  currentReviewStage: 'SCHOOL_PRELIMINARY',
  schoolPreliminaryStatus: 'PENDING_SCHOOL_REVIEW',
  cityWorkflowStatus: 'NOT_AT_CITY',
  submittedToSchoolAt: new Date('2026-11-24T08:00:00+07:00'),
  openSupplementCount: 0,
};

describe('Individual resubmission eligibility', () => {
  it('accepts a genuinely submitted dossier while the three views agree it is pending', () => {
    assert.equal(isIndividualPendingRevision(application, staff, relational), true);
  });

  it('ignores a synthetic date on the staff record for an unsubmitted dossier', () => {
    assert.equal(
      isIndividualPendingRevision(
        { ...application, submittedAt: undefined },
        { ...staff, submittedAt: '24/11/2026' },
        relational
      ),
      false
    );
  });

  it('locks after a saved review or supplement in any representation', () => {
    assert.equal(isIndividualPendingRevision(
      application,
      { ...staff, workspaceState: { criterionCompletedMap: { ethics: true } } },
      relational
    ), false);
    assert.equal(isIndividualPendingRevision(
      application, staff, { ...relational, openSupplementCount: 1 }
    ), false);
    assert.equal(isIndividualPendingRevision(
      { ...application, supplementRequests: [{ status: 'completed' }] }, staff, relational
    ), false);
  });

  it('locks forwarded dossiers and ambiguous records', () => {
    assert.equal(isIndividualPendingRevision(
      application, staff, { ...relational, forwardingBatchId: 'batch-test' }
    ), false);
    assert.equal(isIndividualPendingRevision(
      { ...application, schoolPreliminaryStatus: undefined }, staff, relational
    ), false);
    assert.equal(isIndividualPendingRevision(
      application, { ...staff, schoolPreliminaryStatus: 'under_review' }, relational
    ), false);
    assert.equal(isIndividualPendingRevision(
      { ...application, status: 'not_recognized' }, staff, relational
    ), false);
    assert.equal(isIndividualPendingRevision(
      application, { ...staff, workflowStatus: 'under_review' }, relational
    ), false);
  });

  it('updates applicant content while preserving official identity, routing and workflow', () => {
    const criterion = { id: 'ethics', groups: [], requirements: [{ id: 'ethics-1', declarations: [] }] };
    const original = { ...application, schoolReviewUnitId: 'unit-original', criteria: [criterion], otherAchievements: [] };
    const target = { id: original.applicationId, seasonId: 'season-original', unitId: 'unit-original', eligible: true, application: original };
    const edited = {
      ...original,
      schoolReviewUnitId: 'other-unit',
      status: 'draft',
      criteria: [{
        ...criterion,
        requirements: [{
          ...criterion.requirements[0],
          declarations: [{ id: 'individual-declaration', value: 'Kê khai mới', evidenceFiles: [{ id: 'one', name: 'file.pdf' }] }],
        }],
      }],
    };
    const next = buildIndividualRevision(target, edited);
    assert.equal(next.status, application.status);
    assert.equal(next.schoolReviewUnitId, original.schoolReviewUnitId);
    assert.equal(next.submittedAt, original.submittedAt);
    assert.equal(next.criteria[0].requirements[0].declarations[0].value, 'Kê khai mới');
    assert.deepEqual(individualRevisionEvidenceIds(next), ['one']);
    assert.deepEqual(original.criteria[0].requirements[0].declarations, []);
  });

  it('uses the actual season for the pilot and keeps published revisions protected after disabling it', () => {
    const previous = process.env.APPLICATION_REVISIONS_ALLOWLIST;
    const app = { ...application, schoolReviewUnitId: 'unit-individual-exact', seasonId: 'client-season' };
    try {
      rememberIndividualRevisionSeason(app.applicationId, 'actual-season');
      process.env.APPLICATION_REVISIONS_ALLOWLIST = 'individual:client-season:unit-individual-exact';
      assert.equal(isProtectedIndividualSnapshot(app), false);
      process.env.APPLICATION_REVISIONS_ALLOWLIST = 'individual:actual-season:unit-individual-exact';
      assert.equal(isProtectedIndividualSnapshot(app), true);
      delete process.env.APPLICATION_REVISIONS_ALLOWLIST;
      assert.equal(isProtectedIndividualSnapshot(app), false);
      assert.equal(isProtectedIndividualSnapshot({ ...app, submittedRevision: 2 }), true);
    } finally {
      if (previous === undefined) delete process.env.APPLICATION_REVISIONS_ALLOWLIST;
      else process.env.APPLICATION_REVISIONS_ALLOWLIST = previous;
    }
  });
});
