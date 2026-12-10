import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  isRevisionEvidenceId,
  normalizeRevisionEvidence,
  publishRevisionEvidence,
  readStagedRevisionEvidence,
} from '../../src/modules/applicationRevisions/revisionEvidence';

const id = 'rev-evidence-a4572a74-900d-4d30-ad63-fa02ca99bf3e';
const staged = {
  track: 'white-bird',
  ownerUserId: 'student-1',
  sizeBytes: 10,
  checksum: 'a'.repeat(64),
  mimeType: 'application/pdf',
  record: {
    id,
    applicationId: 'award-1',
    ownerTrack: 'WHITE_BIRD',
    requirementOrCriterionId: 'WB02',
    name: 'certificate.pdf',
    fileType: 'pdf',
    size: '1 KB',
    uploadedAt: '1/10/2026',
    status: 'ready',
    url: `/api/v2/portal/evidence/${id}`,
    base64Content: 'JVBERi0xLjc=',
  },
};

function mockTx() {
  const writes: Array<{ query: string; recordId: string; payload?: unknown }> = [];
  return {
    writes,
    tx: {
      $queryRawUnsafe: async (_query: string, ids: string) =>
        JSON.parse(ids).includes(id) ? [{ payload: staged }] : [],
      $executeRawUnsafe: async (query: string, recordId: string, payload?: string) => {
        writes.push({ query, recordId, payload: payload ? JSON.parse(payload) : undefined });
        return 1;
      },
    },
  };
}

describe('revision evidence staging and publication', () => {
  it('recognizes exact generated IDs and restricts staged reads to the upload owner', async () => {
    const { tx } = mockTx();
    assert.equal(isRevisionEvidenceId(id), true);
    assert.equal(isRevisionEvidenceId('rev-evidence-certificate.pdf'), false);
    assert.equal(await readStagedRevisionEvidence(tx, id, 'student-2'), undefined);
    assert.deepEqual(await readStagedRevisionEvidence(tx, id, 'student-1'), staged.record);
  });

  it('allows old official references or promotes only selected staged files from this dossier and owner', async () => {
    const { tx, writes } = mockTx();
    await assert.rejects(() => publishRevisionEvidence(tx, 'white-bird', 'award-2', 'student-1', [id], []));
    await assert.rejects(() => publishRevisionEvidence(tx, 'white-bird', 'award-1', 'student-2', [id], []));
    await assert.rejects(() => publishRevisionEvidence(tx, 'collective', 'award-1', 'student-1', [id], []));
    await assert.rejects(() => publishRevisionEvidence(tx, 'white-bird', 'award-1', 'student-1', ['other-id'], []));
    assert.equal(writes.length, 0);

    await publishRevisionEvidence(tx, 'white-bird', 'award-1', 'student-1', ['legacy', id, id], ['legacy']);
    assert.equal(writes.length, 2);
    assert.match(writes[0].query, /'evidence_record'/);
    assert.equal(writes[0].recordId, id);
    assert.deepEqual(writes[0].payload, { ...staged.record, revisionTrack: 'white-bird', revisionOwnerUserId: 'student-1' });
    assert.match(writes[1].query, /DELETE.*'revision_evidence'/);
  });

  it('uses original and staged file properties even when a draft sends different URLs or names', async () => {
    const { tx } = mockTx();
    const original = { id: 'legacy', name: 'Original.pdf', url: '/api/v2/portal/evidence/legacy' };
    const candidate = {
      requirements: { wb02: { evidenceFiles: [
        { id: original.id, name: 'False filename', url: '//other.example/file' },
        { id, name: 'False filename 2', url: '//other.example/file', notes: 'Draft notes' },
      ] } },
    };
    const baseline = { requirements: { wb02: { evidenceFiles: [original] } } };
    const normalized = await normalizeRevisionEvidence(tx, 'white-bird', 'award-1', 'student-1', candidate, baseline, ['legacy', id], ['legacy']);
    const [retained, uploaded] = normalized.requirements.wb02.evidenceFiles;
    assert.deepEqual(retained, original);
    assert.equal(uploaded.name, staged.record.name);
    assert.equal(uploaded.url, staged.record.url);
    assert.equal(uploaded.notes, 'Draft notes');
  });
});
