import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { afterEach, it, mock } from 'node:test';
import { uploadRevisionEvidence } from '../entities/application/revisionEvidence';
import { setApiActorContext } from '../shared/api/httpClient';

afterEach(() => {
  setApiActorContext(null);
  mock.restoreAll();
});

it('sends authorized binary evidence directly to the revision scope', async () => {
  const file = new File(['%PDF'], 'Bằng chứng.pdf', { type: 'application/pdf' });
  const evidence = { id: 'rev-evidence-83ace31b-ebeb-4b39-87fb-9874f207033c', name: file.name };
  const testCredential = randomUUID();
  const send = mock.method(globalThis, 'fetch', async (_: string, _options: RequestInit) =>
    Response.json({ success: true, data: evidence }, { status: 201 }));
  setApiActorContext({ userId: 'owner-test', token: testCredential });

  assert.deepEqual(await uploadRevisionEvidence('white-bird', 'case/test', 'WB02', file), evidence);
  const [path, request] = send.mock.calls[0].arguments;
  assert.equal(path, '/api/v2/portal/revision-evidence/white-bird/case%2Ftest/WB02');
  assert.ok(request);
  assert.equal(request.body, file);
  const headers = new Headers(request.headers);
  assert.equal(headers.get('authorization'), `Bearer ${testCredential}`);
  assert.equal(headers.get('content-type'), 'application/octet-stream');
  assert.equal(decodeURIComponent(headers.get('x-evidence-file-name') ?? ''), file.name);
});

it('does not return a file when the upload was not confirmed', async () => {
  mock.method(globalThis, 'fetch', async () =>
    Response.json({ success: true, data: { id: 'legacy-evidence' } }, { status: 201 }));
  await assert.rejects(
    uploadRevisionEvidence('individual', 'case-1', 'requirement-1', new File(['%PDF'], 'draft.pdf')),
    { code: 'EVIDENCE_UPLOAD_UNVERIFIED' }
  );
});
