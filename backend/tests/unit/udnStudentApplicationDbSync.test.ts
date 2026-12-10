import assert from 'node:assert/strict';
import { test } from 'node:test';
import { syncStudentApplicationToRelationalTables } from '../../src/modules/domainPortal/domainPortal.dbSync';

function createPrismaFixture(existingApplication?: Record<string, unknown>) {
  const userWrites: unknown[] = [];
  const applicationWrites: { update: Record<string, unknown>; create: Record<string, unknown> }[] = [];
  const user = { id: 'qa-user', fullName: 'Sinh viên kiểm thử', institutionId: 'inst-due' };

  const prisma = {
    awardSeason: { upsert: async () => ({ id: 'qa-season' }) },
    user: {
      findFirst: async () => user,
      update: async (write: unknown) => {
        userWrites.push(write);
        return user;
      },
    },
    individualApplication: {
      findUnique: async () => existingApplication ?? null,
      upsert: async (write: (typeof applicationWrites)[number]) => {
        applicationWrites.push(write);
        return { id: 'AP-QA-UDN' };
      },
    },
    individualDeclarationItem: { deleteMany: async () => ({ count: 0 }) },
  };

  return { prisma, userWrites, applicationWrites };
}

test('the shared university review unit preserves the explicit original school of a new application', async () => {
  const { prisma, applicationWrites } = createPrismaFixture();
  await syncStudentApplicationToRelationalTables(prisma, {
    applicationId: 'AP-QA-DRAFT-UDN',
    status: 'draft',
    schoolPreliminaryStatus: 'school_not_submitted',
    schoolReviewUnitId: 'unit-udn',
    student: { studentId: 'QA-001', fullName: 'Sinh viên kiểm thử' },
    applicantProfileSnapshot: {
      institutionId: 'inst-udck',
      institutionName: 'Trường Đại học Kinh tế - Đại học Đà Nẵng',
    },
  });

  assert.equal(applicationWrites[0].create.institutionId, 'inst-udck');
  assert.equal(applicationWrites[0].create.schoolReviewUnitId, 'unit-udn');
});

test('synchronizing a submitted application preserves its legacy institution and does not overwrite the current student profile', async () => {
  const { prisma, userWrites, applicationWrites } = createPrismaFixture({
    id: 'AP-QA-SUBMITTED-UDN',
    institutionId: 'inst-ufls',
    schoolReviewUnitId: 'unit-udn',
    currentReviewStage: 'SCHOOL_PRELIMINARY',
    schoolPreliminaryStatus: 'PENDING_SCHOOL_REVIEW',
    submittedToSchoolAt: new Date('2026-11-01T00:00:00Z'),
    applicantProfileSnapshot: { institutionId: 'inst-ufls', institutionName: 'Tên trường lúc nộp' },
  });
  await syncStudentApplicationToRelationalTables(prisma, {
    applicationId: 'AP-QA-SUBMITTED-UDN',
    status: 'submitted',
    submittedToSchoolAt: '2026-11-01T00:00:00.000Z',
    schoolPreliminaryStatus: 'school_pending',
    schoolReviewUnitId: 'unit-udn',
    student: { studentId: 'QA-002', fullName: 'Sinh viên kiểm thử' },
    applicantProfileSnapshot: { institutionId: 'inst-ufls', institutionName: 'Trường Đại học Ngoại ngữ - Đại học Đà Nẵng' },
  });

  const { update } = applicationWrites[0];
  assert.equal(update.institutionId, undefined);
  assert.equal(update.schoolReviewUnitId, undefined);
  assert.equal(update.applicantProfileSnapshot, undefined);
  assert.deepEqual(userWrites, []);
});

test('legacy Portal synchronization cannot replace an existing dossier under a different code', async () => {
  const { prisma, applicationWrites } = createPrismaFixture({
    id: 'normalized-dossier',
    applicationCode: 'HS-2026-CODE',
    currentReviewStage: 'SCHOOL_PRELIMINARY',
    schoolPreliminaryStatus: 'PENDING_SCHOOL_REVIEW',
    submittedToSchoolAt: new Date('2026-11-01T00:00:00Z'),
  });
  await syncStudentApplicationToRelationalTables(prisma, {
    applicationId: 'APP-2026-DN-QA-003',
    status: 'under_review',
    submittedToSchoolAt: '2026-11-01T00:00:00.000Z',
    schoolPreliminaryStatus: 'pending_intake',
    student: { studentId: 'QA-003' },
  });
  assert.deepEqual(applicationWrites, []);
});
