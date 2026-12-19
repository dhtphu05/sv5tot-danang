import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { locateExplanationEvidence } from '../../src/modules/schoolCityExplanations/evidenceLocator';
import type { SchoolCityTarget } from '../../src/modules/schoolCityExplanations/targets';

function target(track: SchoolCityTarget['track'], portal?: Record<string, unknown>): SchoolCityTarget {
  return {
    track, applicationId: 'APP-1', batchId: 'sent-1', submittedRevision: 2,
    source: {
      kind: track === 'INDIVIDUAL' ? 'individual' : portal ? 'portal' : 'collective',
      id: 'db-id', code: 'APP-1', portal,
    },
  } as SchoolCityTarget;
}
const file = { id: 'a', name: 'Công nhận.pdf' };
const duplicateName = { id: 'b', name: file.name };
const entry = { id: 'D1', value: 'Đợt 1', evidenceFiles: [file, duplicateName] };
const requirement = { id: 'R', declarations: [entry, { id: 'D2', value: 'Đợt 2', evidence: [file] }] };
const grouped = target('INDIVIDUAL', { criteria: [{ id: 'ethics', groups: [{ requirements: [requirement] }] }] });
const input = { criterionCode: 'ETHICS', requirementId: 'R', declarationId: 'D1', evidenceId: 'a' };
const database = { $queryRaw: async () => [] };
const mismatch = { code: 'SCHOOL_CITY_EXPLANATION_EVIDENCE' };

describe('Submitted evidence location for school explanations', () => {
  it('distinguishes duplicate filenames and separate uses of the same file, with stable keys across reads', async () => {
    const first = await locateExplanationEvidence(database, grouped, input);
    const second = await locateExplanationEvidence(database, grouped, { ...input, evidenceId: 'b' });
    const reused = await locateExplanationEvidence(database, grouped, { ...input, declarationId: 'D2' });
    assert.equal(first.evidenceName, file.name);
    assert.equal(first.declarationTitle, 'Đợt 1');
    assert.equal(reused.declarationTitle, 'Đợt 2');
    assert.equal(new Set([first.evidenceKey, second.evidenceKey, reused.evidenceKey]).size, 3);
    const flat = target('INDIVIDUAL', { criteria: [{ id: 'ethics', requirements: [requirement] }] });
    assert.equal((await locateExplanationEvidence(database, flat, input)).evidenceKey, first.evidenceKey);
    for (const update of [{ batchId: 'sent-2' }, { submittedRevision: 3 }, { applicationId: 'OTHER' }]) {
      const next = await locateExplanationEvidence(database, { ...grouped, ...update }, input);
      assert.notEqual(next.evidenceKey, first.evidenceKey);
    }
  });

  it('rejects missing or wrong declaration, criterion, requirement and file id, including an alias by filename', async () => {
    for (const change of [
      { declarationId: null }, { requirementId: undefined }, { criterionCode: 'ACADEMIC' }, { requirementId: 'wrong' },
      { evidenceId: file.name }, { declarationId: 'D2', evidenceId: 'b' },
    ]) await assert.rejects(locateExplanationEvidence(database, grouped, { ...input, ...change }), mismatch);
    const repeated = target('INDIVIDUAL', { otherAchievements: [{ ...entry, evidenceFiles: [file, file] }] });
    await assert.rejects(locateExplanationEvidence(database, repeated, {
      ...input, criterionCode: 'OTHER_ACHIEVEMENTS', requirementId: 'other-achievements-general',
    }), mismatch);
  });

  it('keeps other achievements separate from the five criteria', async () => {
    const other = target('INDIVIDUAL', { otherAchievements: [entry] });
    await assert.rejects(locateExplanationEvidence(database, other, input), mismatch);
    const read = await locateExplanationEvidence(database, other, {
      ...input, criterionCode: 'OTHER_ACHIEVEMENTS', requirementId: 'other-achievements-general',
    });
    assert.equal(read.evidenceId, file.id);
  });

  it('uses the submitted TT or WB section, including older nested collective records', async () => {
    const section = { evidenceFiles: [file] };
    for (const [app, criterionCode] of [
      [target('COLLECTIVE', { tt02: section }), 'TT02'],
      [target('COLLECTIVE', { requirements: { tt02: section } }), 'TT02'],
      [target('WHITE_BIRD', { requirements: { wb03: section } }), 'WB03'],
    ] as const) {
      const reference = { criterionCode, evidenceId: 'a' };
      const read = await locateExplanationEvidence(database, app, reference);
      assert.equal(read.evidenceId, 'a');
      assert.equal(read.declarationId, null);
      assert.equal(read.requirementId, null);
      await assert.rejects(locateExplanationEvidence(database, app, { ...reference, declarationId: 'D1' }), mismatch);
      await assert.rejects(locateExplanationEvidence(database, app, { ...reference, criterionCode: 'TT01' }), mismatch);
    }
    const removed = target('COLLECTIVE', { tt02: { evidenceFiles: [] }, requirements: { tt02: section } });
    await assert.rejects(locateExplanationEvidence(database, removed, { criterionCode: 'TT02', evidenceId: 'a' }), mismatch);
  });

  it('rejects a storage alias belonging to another application or a legacy alias without verified owner', async () => {
    const record = {
      id: 'a', recordKey: 'a', ownerTrack: 'INDIVIDUAL', applicationId: 'APP-2026-DN-00142',
      remoteEvidenceId: 'remote', validLegacy: true, storageId: 'remote', ready: true, track: 'INDIVIDUAL',
    };
    const db = { $queryRaw: async () => [record] };
    const read = await locateExplanationEvidence(db, grouped, input);
    assert.equal(read.evidenceId, file.id);
    for (const diff of [
      { validLegacy: false }, { applicationId: 'another-app' }, { ownerTrack: 'WHITE_BIRD' }, { ready: false },
      { applicationId: 'APP-1', individualAppId: 'wrong' }, { remoteEvidenceId: null },
    ]) {
      await assert.rejects(locateExplanationEvidence({ $queryRaw: async () => [{ ...record, ...diff }] }, grouped, input), mismatch);
    }
  });

  it('rejects mismatched submitted application metadata and stale storage references', async () => {
    const wrong = target('INDIVIDUAL', { ...grouped.source.portal, applicationId: 'another-app' });
    await assert.rejects(locateExplanationEvidence(database, wrong, input), mismatch);
    const stored = {
      recordKey: 'a', id: 'a', applicationId: 'APP-1', ownerTrack: 'INDIVIDUAL',
      storageId: 'storage-1', ready: true, individualAppId: 'db-id', track: 'INDIVIDUAL', storageMatches: true,
    };
    const read = await locateExplanationEvidence({ $queryRaw: async () => [stored] }, grouped, input);
    assert.equal(read.evidenceId, 'a');
    await assert.rejects(locateExplanationEvidence({
      $queryRaw: async () => [{ ...stored, storageMatches: false }],
    }, grouped, input), mismatch);
  });

  it('binds direct portal uploads to the expected record and rejects a key for another dossier', async () => {
    const record = { id: 'a', recordKey: 'a', ownerTrack: 'INDIVIDUAL', applicationId: 'APP-1', bucket: 'expected' };
    const key = 'evidence/individual/APP-1/a-file.pdf';
    const source = (objectKey: string) => ({ $queryRaw: async () => [{ ...record, objectKey }] });
    const valid = await locateExplanationEvidence(source(key), grouped, input);
    assert.equal(valid.objectKey, key);
    assert.equal(valid.bucketName, 'expected');
    await assert.rejects(locateExplanationEvidence(source('evidence/individual/APP-2/a-file.pdf'), grouped, input), mismatch);
  });

  it('prevents the DB row id from creating a second explanation for the original declaration', async () => {
    const tx = { applicationEvidenceLink: { findMany: async () => [{
      id: 'link', evidenceObject: { originalFileName: file.name, currentVersionNo: 2 },
      individualDeclarationItem: { id: 'db-id__D1', title: 'Đợt 1', structuredAttributes: { originalDeclarationId: 'D1' } },
    }] } };
    const app = target('INDIVIDUAL');
    const read = await locateExplanationEvidence(tx, app, input);
    assert.equal(read.declarationTitle, 'Đợt 1');
    await assert.rejects(locateExplanationEvidence(tx, app, { ...input, declarationId: 'db-id__D1' }), mismatch);
  });

  it('supports JSON-only evidence in previously projected declarations', async () => {
    const tx = {
      ...database, applicationEvidenceLink: { findMany: async () => [] },
      individualDeclarationItem: { findMany: async () => [{ id: 'db-id__D1', structuredAttributes: { ...entry, originalDeclarationId: 'D1' } }] },
    };
    const read = await locateExplanationEvidence(tx, target('INDIVIDUAL'), input);
    assert.equal(read.evidenceName, file.name);
    assert.equal(read.evidenceObjectId, undefined);
  });

  it('verifies the active relational link and changes the key with the object version', async () => {
    const collective = target('COLLECTIVE');
    const ref = { criterionCode: 'TT01', evidenceId: 'a' };
    type Query = { where: {
      unlinkedAt: null; evidenceObjectId: string;
      collectiveRequirement: { requirementCode: string; collectiveApplicationId: string };
      evidenceObject: { isFinalized: boolean; deletedAt: null };
    } };
    const tx = (version: number) => ({ applicationEvidenceLink: { findMany: async ({ where }: Query) => {
      assert.equal(where.unlinkedAt, null);
      assert.equal(where.evidenceObjectId, 'a');
      assert.equal(where.collectiveRequirement.requirementCode, 'TT01');
      assert.equal(where.collectiveRequirement.collectiveApplicationId, 'db-id');
      assert.equal(where.evidenceObject.isFinalized, true);
      assert.equal(where.evidenceObject.deletedAt, null);
      return version ? [{ id: 'link', evidenceObject: { originalFileName: file.name, currentVersionNo: version } }] : [];
    } } });
    const first = await locateExplanationEvidence(tx(1), collective, ref);
    assert.equal(first.evidenceObjectId, 'a');
    assert.notEqual(first.evidenceKey, (await locateExplanationEvidence(tx(2), collective, ref)).evidenceKey);
    await assert.rejects(locateExplanationEvidence(tx(0), collective, ref), mismatch);
  });
});
