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

  it('allows CITY_OFFICER to access Copilot endpoints', async () => {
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

    assert.equal(res.status, 200, 'Expected 200 for CITY_OFFICER on /ocr-cache');
    const body = (await res.json()) as { success: boolean };
    assert.equal(body.success, true);
  });

  it('blocks dossier-bound City Copilot calls until transfer while keeping generic analysis available', async () => {
    const token = jwt.sign(
      { sub: 'city-test-officer', activeRole: 'CITY_OFFICER' },
      getEnvironment().JWT_ACCESS_SECRET,
      { algorithm: 'HS256', expiresIn: '1h' }
    );
    const post = (route: string, payload: object, authenticated = true) => fetch(`${baseUrl}/api/v2/copilot/${route}`, {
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
      const readCache = (authenticated: boolean) => fetch(`${baseUrl}/api/v2/copilot/ocr-cache`, {
        headers: authenticated ? { Authorization: `Bearer ${token}` } : {},
      });
      assert.equal((await readCache(false)).status, 401);
      const pendingCache = await readCache(true);
      assert.equal(pendingCache.status, 200);
      const pending = await pendingCache.json() as { extractions: Record<string, unknown> };
      assert.equal(pending.extractions['copilot-evidence-award'], undefined);
      assert.equal((await post('analyze-scope', scope)).status, 200);
      const transferredAward = portalState.whiteBirdApplications.find((app) => app.id === award)!;
      transferredAward.status = 'submitted';
      transferredAward.schoolReview = { ...schoolReview, status: 'forwarded', forwardingBatchId: 'copilot-test-batch' };
      assert.equal((await post('analyze-scope', { ...scope, applicationId: award })).status, 200);
      const city = await (await readCache(true)).json() as { extractions: Record<string, unknown> };
      assert.ok(city.extractions['copilot-evidence-award']);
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
