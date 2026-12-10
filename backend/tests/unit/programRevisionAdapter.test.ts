import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildPortalProgramRevision } from '../../src/modules/applicationRevisions/programRevisionAdapter';
import { mapCollectiveSectionsToRelational } from '../../src/modules/applicationRevisions/relationalCollectiveProjection';
import { applyProgramSchoolReviewAction, isUnreviewedProgram } from '../../src/modules/schoolReviews/programSchoolReview.policy';
import type { PortalProgramApplication } from '../../src/modules/domainPortal/programSchoolReview.store';

const firstSubmission = '2026-12-01T05:00:00.000Z';
const updatedAt = new Date('2026-12-01T06:00:00.000Z');
const official: PortalProgramApplication = {
  id: 'wb-existing',
  category: 'TRUYEN_LUA',
  status: 'school_review',
  institutionId: 'inst-dut',
  schoolReviewUnitId: 'unit-udn',
  preparedByUserId: 'student-1',
  submittedAt: firstSubmission,
  schoolReview: {
    seasonId: 'season-1',
    unitId: 'unit-udn',
    status: 'pending',
    submittedAt: firstSubmission,
    version: 1,
    criteria: {},
  },
  requirements: {
    wb01: { endorsementSummary: 'Cũ', evidenceFiles: [{ id: 'evidence-old' }] },
    wb02: { reportTitle: 'Báo cáo trước', nomineeCurrentRole: 'Bí thư Chi đoàn', evidenceFiles: [{ id: 'evidence-report' }] },
    wb03: { evidenceFiles: [{ id: 'evidence-3' }] },
  },
};

describe('submitted program revisions', () => {
  it('distinguishes an unreviewed submission from a pending but graded dossier', () => {
    const review = official.schoolReview!;
    assert.equal(isUnreviewedProgram(review), true);
    assert.equal(isUnreviewedProgram({ ...review, version: 2, criteria: { WB01: { status: 'met' } } }), false);
    assert.equal(isUnreviewedProgram({ ...review, version: 2 }), false);
    assert.equal(isUnreviewedProgram({ ...review, startedAt: updatedAt.toISOString() }), false);
    assert.equal(isUnreviewedProgram({ ...review, forwardingBatchId: 'batch-1' }), false);
  });

  it('updates declarations without letting candidate data override workflow or routing', () => {
    const candidate = {
      ...official,
      id: 'malicious-second-id',
      status: 'submitted',
      institutionId: 'inst-other',
      schoolReviewUnitId: 'unit-other',
      preparedByUserId: 'student-other',
      submittedAt: updatedAt.toISOString(),
      category: 'UOM_MAM',
      requirements: { wb02: {
        reportTitle: 'Báo cáo mới', nomineeCurrentRole: 'Chức vụ khác',
        evidenceFiles: [{ id: 'evidence-report' }],
      } },
    };
    const updated = buildPortalProgramRevision('white-bird', official, candidate, 2, updatedAt);
    assert.equal(updated.id, official.id);
    assert.equal(updated.status, official.status);
    assert.equal(updated.category, official.category);
    assert.equal(updated.institutionId, official.institutionId);
    assert.equal(updated.schoolReviewUnitId, official.schoolReviewUnitId);
    assert.equal(updated.preparedByUserId, official.preparedByUserId);
    assert.equal(updated.submittedAt, firstSubmission);
    assert.equal(updated.schoolReview?.submittedAt, firstSubmission);
    assert.equal(updated.schoolReview?.version, 2);
    assert.equal(updated.requirements.wb01.endorsementSummary, 'Cũ');
    assert.equal(updated.requirements.wb02.reportTitle, 'Báo cáo mới');
    assert.equal(updated.requirements.wb02.nomineeCurrentRole, 'Bí thư Chi đoàn');
    assert.equal(official.requirements.wb02.reportTitle, 'Báo cáo trước');
    assert.equal(isUnreviewedProgram(updated.schoolReview), true);
    assert.throws(() => applyProgramSchoolReviewAction(
      updated.schoolReview!, { action: 'criterion', criterion: 'WB01', judgment: 'met', expectedVersion: 1 },
      ['WB01'], updatedAt,
    ), { code: 'VERSION_CONFLICT' });
    const reviewed = applyProgramSchoolReviewAction(
      updated.schoolReview!, { action: 'criterion', criterion: 'WB01', judgment: 'met', expectedVersion: 2 },
      ['WB01'], updatedAt,
    );
    assert.equal(isUnreviewedProgram(reviewed), false);
  });

  it('validates updated declaration fields and preserves the canonical preview of retained evidence', () => {
    assert.throws(() => buildPortalProgramRevision('white-bird', official, {
      requirements: { wb02: { reportTitle: { wrong: 'type' } } },
    }, 2, updatedAt), { code: 'INVALID_PROGRAM_REVISION' });
    const updated = buildPortalProgramRevision('white-bird', official, {
      requirements: { wb02: { evidenceFiles: [
        { id: 'evidence-report', notes: 'Giữ minh chứng cũ', url: 'https://external.example.test' },
        { id: 'revision-file-id', name: 'Bao cao.pdf', url: 'https://external.example.test' },
      ] } },
    }, 2, updatedAt);
    assert.deepEqual(updated.requirements.wb02.evidenceFiles.map(({ id, url }: { id: string; url?: string }) => [id, url]), [
      ['evidence-report', undefined],
      ['revision-file-id', '/api/v2/portal/evidence/revision-file-id'],
    ]);
  });

  it('maps only changed normalized requirement fields and retains evidence identity', () => {
    const before = {
      collectiveName: 'Tập thể kiểm thử',
      tt01: { isRecognizedSchoolLevel: true, evidenceFiles: [{ id: 'file-001' }] },
      tt02: { totalMembers: 15, participatingCount: 12, structuredMembers: [] },
      tt03: { recognizedCount: 4, structuredRecognizedMembers: [] },
      tt04: { noViolationsConfirmed: true, confirmationDate: '2026-12-01' },
    };
    const update = mapCollectiveSectionsToRelational({
      ...before,
      tt01: { ...before.tt01, evidenceFiles: [{ id: 'file-002', name: 'Minh chứng mới.pdf' }] },
      tt02: { ...before.tt02, totalMembers: 16 },
      tt04: { ...before.tt04, confirmationDate: '03/12/2026' },
    }, before);
    assert.deepEqual(update.requirements, [
      { requirementCode: 'TT01', evidenceLinks: [{ evidenceObjectId: 'file-002' }] },
      { requirementCode: 'TT02' },
      { requirementCode: 'TT03' },
      { requirementCode: 'TT04', tt04ConfirmationDate: '2026-12-03T00:00:00.000Z' },
    ]);
    assert.equal(update.application.totalMembers, 16);
    assert.equal(update.application.participatingMembers, 12);
  });
});
