import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fetchCopilotScopeAnalysis, triggerEvidenceOcr } from '../shared/api/copilotApi';
import { resetExecutionModeOverride, setExecutionMode } from '../shared/config/executionMode';
import { getEvidenceFile, saveEvidenceFile } from '../staff/demoEvidenceStorage';

test('saving real evidence sends the file to the portal once, never to legacy OCR', async (t) => {
  setExecutionMode('BACKEND');
  t.after(resetExecutionModeOverride);
  const paths: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: string | Request | URL) => {
    paths.push(String(input));
    return Response.json({ success: true });
  });
  const pdf = new Blob(['%PDF-1.4'], { type: 'application/pdf' });
  await saveEvidenceFile('test-no-auto-ocr', pdf, 'test.pdf', 'pdf', {
    ownerTrack: 'WHITE_BIRD', applicationId: 'WB-test', reqId: 'WB01',
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal((await getEvidenceFile('test-no-auto-ocr'))?.blob, pdf);
  assert.deepEqual(paths, ['/api/v2/portal/evidence/upload']);
});

test('legacy review actions cannot call paid OCR in backend mode, even on force refresh', async (t) => {
  setExecutionMode('BACKEND');
  t.after(resetExecutionModeOverride);
  const request = t.mock.method(globalThis, 'fetch', async () => Response.json({}));
  const file = { evidenceId: 'test-manual', fileName: 'test.pdf' };
  const result = await triggerEvidenceOcr(file, true);
  assert.equal(result.aiSource, 'rule_engine');
  assert.equal(result.isReadable, false);
  await assert.rejects(fetchCopilotScopeAnalysis({
    criterionId: 'academic', criterionName: 'Học tập', criterionNumber: 2,
    requirementId: 'gpa', requirementTitle: 'GPA', evidenceList: [{ id: file.evidenceId, name: file.fileName }],
  }, true), /OCR/);
  assert.equal(request.mock.callCount(), 0);
});

test('demo actions stay offline and never seed the backend with a mock result', async (t) => {
  setExecutionMode('DEMO');
  t.after(resetExecutionModeOverride);
  const request = t.mock.method(globalThis, 'fetch', async () => Response.json({}));
  const file = { evidenceId: 'test-demo', fileName: 'test.pdf' };
  const result = await triggerEvidenceOcr(file, true);
  const review = await fetchCopilotScopeAnalysis({
    criterionId: 'academic', criterionName: 'Học tập', criterionNumber: 2,
    requirementId: 'gpa', requirementTitle: 'GPA', evidenceList: [{ id: file.evidenceId, name: file.fileName }],
  });
  assert.equal(review.suggestedVerdict, 'CONSIDERATION_NEEDED');
  assert.equal(review.ocrExtractions?.[0], result);
  setExecutionMode('BACKEND');
  assert.notEqual(await triggerEvidenceOcr(file), result);
  assert.equal(request.mock.callCount(), 0);
});
