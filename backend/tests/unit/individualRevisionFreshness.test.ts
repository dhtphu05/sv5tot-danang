import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { individualRevisionAdapter } from '../../src/modules/applicationRevisions/individualRevisionAdapter';
import { isNewerIndividualSubmission } from '../../src/modules/applicationRevisions/individualRevisionStatus';
import { portalState } from '../../src/modules/domainPortal/domainPortal.state';
import { PrismaIndividualApplicationRepository } from '../../src/modules/individualApplications/prismaIndividualApplication.repository';

describe('Individual submission freshness', () => {
  it('accepts the first official submission over a cached version-one draft', () => {
    const draft = { status: 'draft', submittedRevision: 1 };
    const submitted = { status: 'under_review', submittedToSchoolAt: '2026-12-10T09:00:00.000Z' };

    assert.equal(isNewerIndividualSubmission(draft, submitted), true);
    assert.equal(isNewerIndividualSubmission(draft, { status: 'under_review', submittedAt: '10/12/2026' }), true);
    assert.equal(isNewerIndividualSubmission(undefined, submitted), true);
    assert.equal(isNewerIndividualSubmission(draft, { status: 'under_review' }), false);
    assert.equal(isNewerIndividualSubmission({ ...submitted, status: 'recognized' }, submitted), false);
    assert.equal(isNewerIndividualSubmission({ submittedRevision: 3 }, { ...submitted, submittedRevision: 2 }), false);
  });

  it('follows a durable handoff without downgrading the cached review stage', () => {
    const school = { submittedRevision: 3, submittedAt: '10/12/2026', reviewStage: 'SCHOOL' };
    const city = { ...school, reviewStage: 'CITY' };
    const committee = { ...city, reviewStage: 'COMMITTEE' };

    assert.equal(isNewerIndividualSubmission(school, city), true);
    assert.equal(isNewerIndividualSubmission(city, committee), true);
    assert.equal(isNewerIndividualSubmission(committee, city), false);
    assert.equal(isNewerIndividualSubmission(city, { ...city, status: 'all_reviewed' }), false);
  });

  it('keeps a newer student and staff snapshot when an older publication finishes locally', () => {
    const id = 'APP-2026-DN-FRESHNESS-TEST';
    const application = {
      applicationId: id,
      status: 'under_review',
      schoolPreliminaryStatus: 'pending_intake',
      student: { studentId: 'FRESHNESS-TEST', fullName: 'Sinh viên kiểm thử' },
      criteria: [],
    };
    const staff = { applicationId: id, criteriaReview: [], schoolReviewUnitId: 'unit-udn' };
    const target = { id, seasonId: 'season-test', unitId: 'unit-udn', eligible: true, application, source: { staff } };
    try {
      individualRevisionAdapter.afterPublish?.(target, { ...application, submittedRevision: 3 });
      individualRevisionAdapter.afterPublish?.(target, { ...application, submittedRevision: 2 });

      assert.equal(portalState.studentApplications[id]?.submittedRevision, 3);
      assert.equal(portalState.individualStaffRecords.find((record) => record.applicationId === id)?.submittedRevision, 3);
    } finally {
      delete portalState.studentApplications[id];
      portalState.individualStaffRecords = portalState.individualStaffRecords.filter((record) => record.applicationId !== id);
    }
  });

  it('returns only currently linked evidence in relational detail and attachment lists', async () => {
    const repository = new PrismaIndividualApplicationRepository();
    const active = {
      id: 'current-link',
      evidenceObjectId: 'current-evidence',
      individualDeclarationItemId: 'declaration',
      linkedByUserId: 'student',
      linkedAt: new Date('2026-12-10T09:00:00.000Z'),
      unlinkedAt: null,
    };
    const previous = {
      ...active,
      id: 'previous-link',
      evidenceObjectId: 'previous-evidence',
      unlinkedAt: new Date('2026-12-10T10:00:00.000Z'),
    };
    const links = [active, previous];
    Object.defineProperty(repository, 'getPrisma', {
      value: async () => ({
        individualApplication: {
          findUnique: async () => ({
            id: 'application',
            declarations: [{ id: 'declaration', evidenceLinks: links }],
          }),
        },
        applicationEvidenceLink: {
          findMany: async ({ where }: { where: { unlinkedAt?: null } }) =>
            where.unlinkedAt === null ? links.filter((link) => !link.unlinkedAt) : links,
        },
      }),
    });

    const details = await repository.findById('application');
    assert.deepEqual(details?.declarations?.[0]?.evidenceLinks?.map((link) => link.id), ['current-link']);
    assert.deepEqual((await repository.listEvidenceLinks('declaration')).map((link) => link.id), ['current-link']);
    assert.equal(previous.unlinkedAt.toISOString(), '2026-12-10T10:00:00.000Z');
  });
});
