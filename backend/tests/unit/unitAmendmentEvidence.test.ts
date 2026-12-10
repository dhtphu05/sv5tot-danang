import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { assertPublishedRevisionEvidenceAccess } from '../../src/modules/applicationRevisions/revisionEvidence.routes';
import {
  normalizeUnitAmendmentEvidence,
  publishRevisionEvidence,
  publishUnitAmendmentEvidence,
  readStagedRevisionEvidence,
  type PublishedRevisionEvidence,
} from '../../src/modules/applicationRevisions/revisionEvidence';
import { PrismaEvidenceRepository } from '../../src/modules/evidence/prismaEvidence.repository';
import { dbManager } from '../../src/shared/database/prismaClient';

const fileId = 'rev-evidence-b266951e-8f89-41e0-aa5e-c12c118b5443';
const scope = {
  track: 'collective',
  applicationId: 'dossier-1',
  actorUserId: 'school-officer',
  applicationOwnerId: 'collective-preparer',
  relationalApplicationId: 'dossier-1',
  seasonId: 'season-1',
  unitId: 'unit-1',
} as const;
const staged = {
  track: scope.track,
  ownerUserId: scope.actorUserId,
  unitAmendment: { seasonId: scope.seasonId, unitId: scope.unitId },
  sizeBytes: 16,
  checksum: 'd'.repeat(64),
  mimeType: 'application/pdf',
  record: {
    id: fileId, applicationId: scope.applicationId, ownerTrack: 'COLLECTIVE', requirementOrCriterionId: 'TT02',
    name: 'unit-file.pdf', fileType: 'pdf', size: '1 KB', uploadedAt: '1/12/2026', status: 'ready',
    url: `/api/v2/portal/evidence/${fileId}`, base64Content: 'JVBERi0xLjc=',
  },
};

function mockTx() {
  const writes: Array<{ query: string; id: string; payload?: Record<string, unknown> }> = [];
  const objects: Array<{ ownerUserId: string; versions: { create: { uploadedByUserId: string } } }> = [];
  return {
    writes,
    objects,
    tx: {
      $queryRawUnsafe: async (_query: string, _ids: string) => [{ payload: staged }],
      $executeRawUnsafe: async (query: string, id: string, payload?: string) => {
        writes.push({ query, id, payload: payload ? JSON.parse(payload) : undefined });
        return 1;
      },
      evidenceObject: { create: async ({ data }: { data: (typeof objects)[number] }) => objects.push(data) },
    },
  };
}

const original = { id: 'old-document', name: 'old.pdf' };
const submitted = { tt02: { evidenceFiles: [original] } };
const candidate = { tt02: { evidenceFiles: [{ id: fileId, name: 'client-file.pdf', url: '//untrusted.test/file' }] } };

describe('school unit amendment evidence', () => {
  it('binds a staged file to the uploading officer, exact unit and criterion', async () => {
    const { tx, writes } = mockTx();
    const normalize = (context: typeof scope | { [K in keyof typeof scope]: string }, application: object) =>
      normalizeUnitAmendmentEvidence(tx, context as typeof scope, application, submitted, [fileId], [original.id]);
    await assert.rejects(() => normalize({ ...scope, actorUserId: 'another-officer' }, candidate), { code: 'INVALID_REVISION_EVIDENCE' });
    await assert.rejects(() => normalize({ ...scope, unitId: 'other-unit' }, candidate), { code: 'INVALID_REVISION_EVIDENCE' });
    await assert.rejects(() => normalize({ ...scope, applicationId: 'other-dossier' }, candidate), { code: 'INVALID_REVISION_EVIDENCE' });
    await assert.rejects(() => normalize({ ...scope, seasonId: 'other-season' }, candidate), { code: 'INVALID_REVISION_EVIDENCE' });
    await assert.rejects(() => normalize(scope, { tt03: candidate.tt02 }), { code: 'INVALID_REVISION_EVIDENCE' });
    const normalized = await normalize(scope, candidate);
    assert.equal(normalized.tt02.evidenceFiles[0].name, staged.record.name);
    assert.equal(normalized.tt02.evidenceFiles[0].url, staged.record.url);
    assert.equal(writes.length, 0);
  });

  it('keeps officer staging private to its separate unit workflow', async () => {
    const { tx, writes } = mockTx();
    assert.equal(await readStagedRevisionEvidence(tx, fileId, scope.actorUserId), undefined);
    await assert.rejects(
      () => publishRevisionEvidence(tx, scope.track, scope.applicationId, scope.actorUserId, [fileId], []),
      { code: 'INVALID_REVISION_EVIDENCE' }
    );
    assert.equal(writes.length, 0);
  });

  it('keeps the real preparer as the evidence owner and records the officer as uploader', async () => {
    const { tx, writes, objects } = mockTx();
    await publishUnitAmendmentEvidence(tx, scope, [fileId], [original.id], candidate);
    assert.equal(objects.length, 1);
    assert.equal(objects[0].ownerUserId, scope.applicationOwnerId);
    assert.equal(objects[0].versions.create.uploadedByUserId, scope.actorUserId);
    assert.equal(writes[0].payload?.revisionOwnerUserId, scope.applicationOwnerId);
    assert.equal(writes[0].payload?.uploadedByUserId, scope.actorUserId);
    assert.equal(writes[0].payload?.uploadedByUnitId, scope.unitId);
    assert.ok(writes.every((write) => write.id === fileId));
  });

  it('enforces individual dossier ownership when linking evidence after a unit amendment', async (t) => {
    const repository = new PrismaEvidenceRepository();
    const tx = {
      $queryRawUnsafe: async (query: string) => query.includes('FOR UPDATE') ? [{
        id: 'individual-dossier', applicationCode: 'dossier-code', applicantUserId: 'student',
        seasonId: scope.seasonId, schoolReviewUnitId: scope.unitId, submittedToSchoolAt: new Date(),
        schoolPreliminaryStatus: 'SCHOOL_SUPPLEMENT_REQUESTED', cityWorkflowStatus: 'DRAFT',
      }] : query.includes('to_regclass') ? [{ available: true }] : [{ version: 2 }],
      evidenceObject: {
        findUnique: async () => ({ ownerUserId: 'another-student', individualAppId: 'other-dossier' }),
      },
      applicationEvidenceLink: { create: async () => { throw new Error('An unauthorized link was created'); } },
    };
    t.mock.method(repository as unknown as { getPrisma: () => unknown }, 'getPrisma', async () => ({
      $transaction: async (operation: (transaction: typeof tx) => Promise<unknown>) => operation(tx),
    }));
    for (const evidenceObjectId of ['legacy-document', fileId]) {
      await assert.rejects(repository.linkToIndividualDeclaration({
        evidenceObjectId, individualDeclarationItemId: 'declaration', linkedByUserId: 'another-student',
      }, '2'), { status: 403 });
    }
  });

  it('revalidates school membership when a published staff attachment is opened', async (t) => {
    let active = false;
    const membershipReads: string[][] = [];
    t.mock.method(dbManager, 'getClient', async () => ({
      $queryRawUnsafe: async (_statement: string, actorId: string, unitId: string) => {
        membershipReads.push([actorId, unitId]);
        return active ? [{ fullName: 'Cán bộ mẫu', officialName: 'Đơn vị mẫu' }] : [];
      },
      individualApplication: { findFirst: async () => ({
        schoolReviewUnitId: scope.unitId, schoolForwardedAt: new Date(),
      }) },
    }));
    const record: PublishedRevisionEvidence = { ...staged.record, ownerTrack: 'INDIVIDUAL', revisionTrack: 'individual',
      revisionOwnerUserId: scope.applicationOwnerId };
    const staffUpload = { ...record, uploadedByUnitId: scope.unitId, uploadedByUserId: scope.actorUserId };
    const officer = {
      id: 'reviewer', name: 'Cán bộ sơ tuyển', email: 'reviewer@example.test',
      role: 'SCHOOL_OFFICER', unitId: scope.unitId, authenticated: true,
    };

    await assert.rejects(assertPublishedRevisionEvidenceAccess(staffUpload, officer), { status: 403 });
    await assertPublishedRevisionEvidenceAccess(record, officer);
    await assertPublishedRevisionEvidenceAccess(staffUpload, { ...officer, role: 'CITY_OFFICER' });
    active = true;
    await assertPublishedRevisionEvidenceAccess(staffUpload, officer);
    await assert.rejects(assertPublishedRevisionEvidenceAccess(staffUpload, { ...officer, unitId: 'other-unit' }), { status: 403 });
    assert.deepEqual(membershipReads, [[officer.id, scope.unitId], [officer.id, scope.unitId]]);
  });
});
