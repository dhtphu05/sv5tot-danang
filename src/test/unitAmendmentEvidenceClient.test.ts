import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { afterEach, it, mock } from 'node:test';
import { uploadUnitAmendmentEvidence } from '../entities/application/unitAmendmentEvidence';
import { setApiActorContext } from '../shared/api/httpClient';

afterEach(() => {
  setApiActorContext(null);
  mock.restoreAll();
});

it('sends the officer attachment to the private amendment upload endpoint', async () => {
  const file = new File(['%PDF'], 'Biên bản bổ sung.pdf', { type: 'application/pdf' });
  const evidence = { id: `rev-evidence-${randomUUID()}`, name: file.name };
  const testCredential = randomUUID();
  setApiActorContext({ userId: 'officer-test', role: 'SCHOOL_OFFICER', token: testCredential });
  const send = mock.method(globalThis, 'fetch', async (_: string, _options: RequestInit) =>
    Response.json({ success: true, data: evidence }, { status: 201 }));
  assert.deepEqual(await uploadUnitAmendmentEvidence('white-bird', 'case/test', 'WB02', file), evidence);
  const [path, request] = send.mock.calls[0].arguments;
  assert.equal(path, '/api/v2/portal/unit-amendment-evidence/white-bird/case%2Ftest/WB02');
  assert.ok(request);
  assert.equal(request.body, file);
  const headers = new Headers(request.headers);
  assert.equal(headers.get('authorization'), `Bearer ${testCredential}`);
  assert.equal(decodeURIComponent(headers.get('x-evidence-file-name') ?? ''), file.name);
});
