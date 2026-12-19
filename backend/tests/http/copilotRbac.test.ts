import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import jwt from 'jsonwebtoken';
import { createApp } from '../../src/app/createApp';
import { FakeIdentityRepository } from '../fakes/fakeIdentityRepository';
import { FakeSessionRepository } from '../fakes/fakeSessionRepository';
import { FakePasswordResetRepository } from '../fakes/fakePasswordResetRepository';
import { getEnvironment } from '../../src/config/environment';
import { portalState } from '../../src/modules/domainPortal/domainPortal.state';
import { clearOcrCache, extractEvidenceWithOpenAI } from '../../src/modules/copilot/openaiOcr.service';

describe('Backend V2: Copilot RBAC Enforcement Tests', () => {
  let server: http.Server;
  let baseUrl: string;

  before(async () => {
    const fakeIdentityRepo = new FakeIdentityRepository();
    const fakeSessionRepo = new FakeSessionRepository();
    const fakeResetRepo = new FakePasswordResetRepository();
    const app = createApp({
      identityRepo: fakeIdentityRepo,
      sessionRepo: fakeSessionRepo,
      resetRepo: fakeResetRepo,
    });

    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const address = server.address() as { port: number };
        baseUrl = `http://127.0.0.1:${address.port}`;
        resolve();
      });
    });
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('strictly blocks SCHOOL_OFFICER from accessing Copilot / AI endpoints with 403 FORBIDDEN_ROLE', async () => {
    const env = getEnvironment();
    const schoolOfficerToken = jwt.sign(
      {
        sub: 'officer-school-01',
        email: 'officer@dut.udn.vn',
        activeRole: 'SCHOOL_OFFICER',
      },
      env.JWT_ACCESS_SECRET,
      { algorithm: 'HS256', expiresIn: '1h' }
    );

    const endpoints = [
      { path: '/api/v2/copilot/ocr-cache', method: 'GET' },
      { path: '/api/v2/copilot/ocr-evidence', method: 'POST' },
      { path: '/api/v2/copilot/evaluate-application', method: 'POST' },
      { path: '/api/v2/copilot/dossier-summary', method: 'POST' },
    ];

    for (const ep of endpoints) {
      const res = await fetch(`${baseUrl}${ep.path}`, {
        method: ep.method,
        headers: {
          Authorization: `Bearer ${schoolOfficerToken}`,
          'Content-Type': 'application/json',
        },
        body: ep.method === 'POST' ? JSON.stringify({}) : undefined,
      });

      assert.equal(res.status, 403, `Expected 403 for SCHOOL_OFFICER on ${ep.method} ${ep.path}`);
      const body = (await res.json()) as { success: boolean; errorCode: string; error: string };
      assert.equal(body.success, false);
      assert.equal(body.errorCode, 'FORBIDDEN_ROLE');
      assert.match(body.error, /cán bộ cấp Thành phố/);
    }
  });

  it('retires the legacy OCR cache for CITY_OFFICER', async () => {
    const env = getEnvironment();
    const cityOfficerToken = jwt.sign(
      {
        sub: 'officer-city-01',
        email: 'cityofficer@hsvdanang.vn',
        activeRole: 'CITY_OFFICER',
      },
      env.JWT_ACCESS_SECRET,
      { algorithm: 'HS256', expiresIn: '1h' }
    );

    const res = await fetch(`${baseUrl}/api/v2/copilot/ocr-cache`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${cityOfficerToken}`,
      },
    });

    assert.equal(res.status, 410);
    assert.equal(res.headers.get('cache-control'), 'private, no-store');
    const body = await res.json();
    assert.equal(body.errorCode, 'LEGACY_OCR_DISABLED');
    assert.equal(body.extractions, undefined);
  });

  it('blocks direct and indirect OCR requests regardless of worker settings or forced refresh', async (t) => {
    const client = globalThis.fetch;
    const paid = t.mock.method(globalThis, 'fetch', async () => Response.json({}));
    for (const role of [undefined, 'STUDENT', 'CITY_OFFICER']) {
      const token = role && jwt.sign({ sub: 'ocr-test', activeRole: role }, getEnvironment().JWT_ACCESS_SECRET);
      for (const endpoint of ['ocr-evidence', 'evaluate-application', 'analyze-scope']) {
        const response = await client(`${baseUrl}/api/v2/copilot/${endpoint}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
          body: JSON.stringify({ forceRefresh: true, criterionId: 'academic', requirementTitle: 'GPA', criteria: [],
            applicationId: 'no-dossier', evidenceId: 'no-file', fileName: 'private.pdf', fileBase64: 'data:application/pdf;base64,eA==' }),
        });
        assert.equal(response.status, !role ? 401 : role === 'STUDENT' ? 403 : 410);
        assert.doesNotMatch(await response.text(), /private.pdf/);
      }
    }
    assert.equal(paid.mock.callCount(), 0);
  });

  it('blocks dossier-bound City Copilot calls until transfer and never serves stale OCR data', async (t) => {
    const client = globalThis.fetch;
    const outgoing: string[] = [];
    t.mock.method(globalThis, 'fetch', async (_url: string, options: RequestInit) => {
      outgoing.push(String(options.body));
      return Response.json({}, { status: 503 });
    });
    const token = jwt.sign(
      { sub: 'city-test-officer', activeRole: 'CITY_OFFICER' },
      getEnvironment().JWT_ACCESS_SECRET,
      { algorithm: 'HS256', expiresIn: '1h' }
    );
    const post = (route: string, payload: object, authenticated = true) => client(`${baseUrl}/api/v2/copilot/${route}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(authenticated ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(payload),
    });
    const individual = 'copilot-waiting-individual';
    const collective = 'copilot-waiting-collective';
    const award = 'copilot-waiting-award';
    const draft = 'copilot-unsubmitted-draft';
    const submittedAt = new Date().toISOString();
    portalState.studentApplications[individual] = { applicationId: individual, submittedAt };
    portalState.studentApplications[draft] = { applicationId: draft, status: 'draft' };
    const schoolReview = { status: 'recommended', submittedAt };
    portalState.collectiveApplications.push({ id: collective, status: 'school_review', schoolReview });
    portalState.whiteBirdApplications.push({ id: award, status: 'school_review', schoolReview });
    for (const [id, ownerTrack, applicationId] of [
      ['copilot-evidence-individual', 'INDIVIDUAL', individual],
      ['copilot-evidence-collective', 'COLLECTIVE', collective],
      ['copilot-evidence-award', 'WHITE_BIRD', award],
    ] as const) {
      portalState.evidenceIndex.set(id, {
        id, ownerTrack, applicationId, requirementOrCriterionId: 'test', name: 'test.pdf',
        fileType: 'pdf', size: '1 KB', uploadedAt: submittedAt, status: 'uploaded', url: '',
      });
    }
    const scope = { criterionId: 'ethics', requirementTitle: 'Điểm rèn luyện', evidenceList: [] };
    try {
      for (const applicationId of [individual, collective, award, draft]) {
        assert.equal((await post('analyze-scope', { ...scope, applicationId })).status, 403);
        assert.equal((await post('evaluate-application', { applicationId, criteria: [] })).status, 403);
        assert.equal((await post('dossier-summary', { applicationData: { applicationId } })).status, 403);
        assert.equal((await post('ask', { question: 'Tiêu chí?', context: { applicationId } })).status, 403);
      }
      for (const evidenceId of ['copilot-evidence-individual', 'copilot-evidence-collective', 'copilot-evidence-award']) {
        assert.equal((await post('ocr-evidence', { evidenceId, fileName: 'test.pdf' })).status, 403);
        assert.equal((await post('ocr-evidence', { evidenceId, fileName: 'test.pdf' }, false)).status, 401);
      }
      assert.equal((await post('ocr-evidence', {
        evidenceId: 'different-id', fileName: 'test.pdf', fileUrl: '/api/v2/portal/evidence/copilot-evidence-award',
      })).status, 403);
      await extractEvidenceWithOpenAI({
        evidenceId: 'copilot-evidence-award', fileName: 'test.png', fileBase64: 'data:image/png;base64,eA==',
      }, {
        apiKey: randomUUID(),
        fetchImpl: async () => Response.json({ choices: [{ message: { content: '{"isReadable":true}' } }] }),
      });
      const readCache = (authenticated: boolean) => client(`${baseUrl}/api/v2/copilot/ocr-cache`, {
        headers: authenticated ? { Authorization: `Bearer ${token}` } : {},
      });
      assert.equal((await readCache(false)).status, 401);
      const pendingCache = await readCache(true);
      assert.equal(pendingCache.status, 410);
      assert.equal((await pendingCache.json()).extractions, undefined);
      assert.equal((await post('analyze-scope', scope)).status, 410);
      const transferredAward = portalState.whiteBirdApplications.find((app) => app.id === award)!;
      transferredAward.status = 'submitted';
      transferredAward.schoolReview = { ...schoolReview, status: 'forwarded', forwardingBatchId: 'copilot-test-batch' };
      assert.equal((await post('analyze-scope', { ...scope, applicationId: award })).status, 410);
      assert.equal((await (await readCache(true)).json()).extractions, undefined);
      assert.equal(outgoing.length, 0);
      const summary = await post('dossier-summary', {
        applicationData: { applicationId: award, studentName: 'Test', evidence: [{ fileBase64: 'secret-file' }] },
        criteriaProgress: [],
      });
      assert.equal(summary.status, 200);
      assert.ok((await summary.json()).overallVerdict);
      const answer = await post('ask', { question: 'Tiêu chí?', context: { applicationId: award } });
      assert.equal(answer.status, 200);
      assert.ok((await answer.json()).answer);
      for (const body of outgoing) assert.doesNotMatch(body, /secret-file|ocrExtractions|image_url|file_data/);
    } finally {
      delete portalState.studentApplications[individual];
      delete portalState.studentApplications[draft];
      portalState.collectiveApplications = portalState.collectiveApplications.filter((app) => app.id !== collective);
      portalState.whiteBirdApplications = portalState.whiteBirdApplications.filter((app) => app.id !== award);
      for (const id of ['copilot-evidence-individual', 'copilot-evidence-collective', 'copilot-evidence-award']) {
        portalState.evidenceIndex.delete(id);
      }
      clearOcrCache();
    }
  });
});
