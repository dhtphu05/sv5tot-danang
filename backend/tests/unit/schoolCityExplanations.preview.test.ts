import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readLocatedExplanationEvidence } from '../../src/modules/schoolCityExplanations/evidencePreview';
import type { LocatedExplanationEvidence } from '../../src/modules/schoolCityExplanations/evidenceLocator';
import type { SchoolCityTarget } from '../../src/modules/schoolCityExplanations/targets';
import { r2StorageClient } from '../../src/shared/storage/r2StorageClient';

const target = {
  track: 'INDIVIDUAL', source: { id: 'app-id', code: 'APP-1' },
} as SchoolCityTarget;
const file: LocatedExplanationEvidence = {
  criterionCode: 'ETHICS', declarationId: 'decl', requirementId: 'req',
  evidenceId: 'e-1', evidenceName: 'Xác nhận.pdf', evidenceKey: 'bound', declarationTitle: 'Đợt 1',
};

test('only retrieves inline bytes by exact published ID, track and application, never by filename', async () => {
  const tx = { $queryRaw: async (sql: TemplateStringsArray, ...params: string[]) => {
    const query = sql.join('?');
    assert.match(query, /record_key\s*=\s*\?/);
    assert.match(query, /ownerTrack/);
    assert.match(query, /applicationId/);
    assert.match(query, /evidence_record/);
    assert.ok(!params.includes(file.evidenceName));
    assert.ok(params.includes(file.evidenceId));
    assert.ok(params.includes(target.track));
    assert.ok(params.includes(target.source.code));
    return [{ content: 'JVBERi0xLjQ=' }];
  } };
  assert.deepEqual(await readLocatedExplanationEvidence(tx, target, file), {
    name: file.evidenceName, fileType: 'pdf', base64Content: 'JVBERi0xLjQ=',
  });
  await assert.rejects(readLocatedExplanationEvidence({ $queryRaw: async () => [] }, target, file), { status: 404 });
});

test('signs only the verified storage key in the configured bucket and exposes no storage metadata', async t => {
  t.mock.method(r2StorageClient, 'isConfigured', () => true);
  t.mock.method(r2StorageClient, 'getBucketName', () => 'expected');
  const signer = t.mock.method(r2StorageClient, 'createPresignedGetUrl', async () => ({ viewUrl: 'https://example.test/file' }));
  const object = { ...file, objectKey: 'objects/file-1', bucketName: 'expected' };
  await assert.rejects(readLocatedExplanationEvidence({}, target, { ...object, bucketName: 'another' }), { status: 404 });
  assert.equal(signer.mock.callCount(), 0);
  assert.deepEqual(await readLocatedExplanationEvidence({}, target, object), {
    name: file.evidenceName, fileType: 'pdf', viewUrl: 'https://example.test/file',
  });
  assert.deepEqual(signer.mock.calls[0].arguments[0], {
    objectKey: object.objectKey, fileName: file.evidenceName, mimeType: 'application/pdf',
  });
});

test('does not sign inline revision placeholders or allow unsupported file extensions', async () => {
  const id = 'rev-evidence-01234567-89ab-4abc-9012-0123456789ab';
  const inline = { ...file, evidenceId: id, objectKey: 'revision-evidence/' + id, bucketName: 'portal-evidence' };
  const tx = { $queryRaw: async () => [{ content: 'JVBERi0xLjQ=' }] };
  assert.equal((await readLocatedExplanationEvidence(tx, target, inline)).base64Content, 'JVBERi0xLjQ=');
  await assert.rejects(readLocatedExplanationEvidence(tx, target, { ...file, evidenceName: 'report.html' }), { status: 404 });
});

test('never falls back to a similarly named file when storage is unavailable', async t => {
  t.mock.method(r2StorageClient, 'isConfigured', () => false);
  const remote = { ...file, objectKey: 'objects/file-1', bucketName: 'expected' };
  await assert.rejects(readLocatedExplanationEvidence({}, target, remote), { status: 503 });
});
