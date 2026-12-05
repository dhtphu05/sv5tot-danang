import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { after, before, describe, it } from 'node:test';
import jwt from 'jsonwebtoken';
import { createApp } from '../../src/app/createApp';
import { getEnvironment } from '../../src/config/environment';
import { FakeSeasonRepository } from '../fakes/fakeSeasonRepository';
import { FakeInstitutionRepository } from '../fakes/fakeInstitutionRepository';
import { FakeSchoolReviewUnitRepository } from '../fakes/fakeSchoolReviewUnitRepository';
import { portalState } from '../../src/modules/domainPortal/domainPortal.state';

describe('Program school preliminary review', () => {
  let server: Server;
  let baseUrl: string;
  const owner = { sub: 'test-preparer', email: 'preparer@example.test', activeRole: 'STUDENT' };
  const otherOwner = { sub: 'other-preparer', email: 'other@example.test', activeRole: 'STUDENT' };
  const unit = { sub: 'officer-udn', activeRole: 'SCHOOL_OFFICER', schoolReviewUnitId: 'unit-udn' };
  const otherUnit = { sub: 'officer-dtu', activeRole: 'SCHOOL_OFFICER', schoolReviewUnitId: 'unit-dtu' };
  const city = { sub: 'city-officer', activeRole: 'CITY_MANAGER' };
  const cityOfficer = { sub: 'city-reviewer', activeRole: 'CITY_OFFICER' };

  before(async () => {
    const seasonRepo = new FakeSeasonRepository();
    const now = Date.now();
    await seasonRepo.update('season-2025-2026', {
      collectiveSubmissionStart: new Date(now - 86_400_000),
      collectiveSubmissionEnd: new Date(now + 86_400_000),
      schoolReviewStartAt: new Date(now - 86_400_000),
      schoolReviewEndAt: new Date(now + 2 * 86_400_000),
      schoolForwardingDeadline: new Date(now + 3 * 86_400_000),
    });
    await new Promise<void>((resolve) => {
      server = createApp({
        seasonRepo,
        institutionRepo: new FakeInstitutionRepository(),
        unitRepo: new FakeSchoolReviewUnitRepository(),
      }).listen(0, '127.0.0.1', () => {
        baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/v2/portal`;
        resolve();
      });
    });
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  function call(actor: object, path: string, method = 'GET', body?: object) {
    return fetch(baseUrl + path, {
      method,
      headers: {
        Authorization: `Bearer ${jwt.sign(actor, getEnvironment().JWT_ACCESS_SECRET)}`,
        'Content-Type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  }

  for (const [track, criterion] of [['collective', 'TT01'], ['white-bird', 'WB01']] as const) {
    it(`routes ${track} through the owning school and rejects premature City access`, async () => {
      const schoolOfficer = track === 'collective' ? unit : otherUnit;
      const wrongOfficer = track === 'collective' ? otherUnit : unit;
      const base = `/${track}/applications`;
      const id = `school-review-${track}`;
      const path = `${base}/${id}`;
      const draft = {
        institutionId: track === 'collective' ? 'inst-smp' : 'inst-dtu',
        ...(track === 'collective' ? { institutionName: 'Trường Y Dược - Đại học Đà Nẵng' } : {}),
        schoolReviewUnitId: wrongOfficer.schoolReviewUnitId,
        collectiveName: 'Tập thể kiểm thử',
        nomineeName: 'Sinh viên kiểm thử',
        nominationTitle: 'Đề cử kiểm thử',
        category: 'UOM_MAM',
        requirements: {
          tt01: { evidenceFiles: [] },
          tt02: { totalMembers: 10 },
          wb01: { nominatingUnitName: 'Đơn vị đề cử', endorsementSummary: 'Giới thiệu', evidenceFiles: [{ id: 'wb-evidence-1' }] },
          wb02: { reportTitle: 'Báo cáo', solutionAndExecution: 'Nội dung', impactAndResults: 'Kết quả', commitmentConfirmed: true, evidenceFiles: [{ id: 'wb-evidence-2' }] },
          wb03: { evidenceFiles: [] },
        },
      };
      assert.equal((await call(owner, path, 'PUT', { ...draft, status: 'draft' })).status, 200);
      if (track === 'collective') {
        const saved = await call(owner, path, 'PUT', {
          ...draft, status: 'draft', tt02: { totalMembers: 12 }, requirements: { tt02: { totalMembers: 0 } },
        });
        assert.equal(saved.status, 200);
        const { data: edited } = await saved.json() as { data: { requirements: { tt02: { totalMembers: number } } } };
        assert.equal(edited.requirements.tt02.totalMembers, 12);
      }
      const evidenceId = `scoped-evidence-${track}`;
      const uploaded = await call(owner, '/evidence/upload', 'POST', {
        id: evidenceId,
        ownerTrack: track === 'collective' ? 'COLLECTIVE' : 'INDIVIDUAL',
        applicationId: id,
        requirementOrCriterionId: criterion,
        fileName: 'minh-chung.pdf',
        base64Content: Buffer.from('Test document').toString('base64'),
      });
      assert.equal(uploaded.status, 201);
      assert.equal((await call(cityOfficer, path)).status, 403);
      assert.equal((await call(cityOfficer, `/evidence/${evidenceId}`)).status, 403);
      assert.equal((await call(otherOwner, path + '/submit', 'POST')).status, 403);
      const submitted = await call(owner, path + '/submit', 'POST');
      assert.equal(submitted.status, 200);
      const { data } = await submitted.json() as { data: { status: string; institutionId: string; institutionName: string; schoolReview: { unitId: string; version: number; status: string } } };
      assert.equal(data.status, 'school_review');
      assert.equal(data.institutionId, draft.institutionId);
      if (track === 'collective') {
        assert.equal(data.institutionName, 'Trường Y Dược, Đại học Đà Nẵng');
      }
      assert.equal(data.schoolReview.unitId, schoolOfficer.schoolReviewUnitId);
      assert.equal(data.schoolReview.status, 'pending');

      for (const actor of [city, wrongOfficer, otherOwner]) {
        const list = await call(actor, base);
        const { data: items } = await list.json() as { data: { id: string }[] };
        assert.ok(!items.some((app) => app.id === id));
        assert.equal((await call(actor, `/evidence/${evidenceId}`)).status, 403);
      }
      const list = await call(schoolOfficer, base);
      const { data: items } = await list.json() as { data: { id: string }[] };
      assert.ok(items.some((app) => app.id === id));
      const ordinaryCityList = await call(cityOfficer, base);
      const { data: cityItems } = await ordinaryCityList.json() as { data: Array<{ id: string }> };
      assert.ok(!cityItems.some((app) => app.id === id));
      const waitingCityList = await call(cityOfficer, base + '?includeWaiting=true');
      const readOnly = (await waitingCityList.json() as { data: Array<{ id: string; cityReviewReadOnly?: boolean }> }).data;
      assert.equal(readOnly.find((app) => app.id === id)?.cityReviewReadOnly, true);
      const cityDetails = await call(cityOfficer, path);
      assert.equal(cityDetails.status, 200);
      const { data: waiting } = await cityDetails.json() as { data: { status: string; cityReviewReadOnly?: boolean } };
      assert.equal(waiting.status, 'school_review');
      assert.equal(waiting.cityReviewReadOnly, true);
      assert.equal((await call(cityOfficer, `/evidence/${evidenceId}`)).status, 200);
      assert.equal((await call(cityOfficer, `/evidence/${evidenceId}`, 'DELETE')).status, 403);
      assert.equal((await call(cityOfficer, path, 'PUT', {
        status: track === 'collective' ? 'city_unassigned' : 'submitted',
        schoolReview: { status: 'forwarded', forwardingBatchId: 'forged' },
      })).status, 409);
      if (track === 'collective') {
        assert.equal((await call(cityOfficer, path + '/review/start', 'POST')).status, 409);
      }

      const auditPath = `/audit-logs?applicationId=${id}`;
      const { data: ownAudit } = await (await call(schoolOfficer, auditPath)).json() as { data: unknown[] };
      const { data: cityAudit } = await (await call(city, auditPath)).json() as { data: unknown[] };
      assert.ok(ownAudit.length > 0);
      assert.equal(cityAudit.length, 0);
      assert.equal((await call(schoolOfficer, `/evidence/${evidenceId}`)).status, 200);

      assert.equal((await call(owner, path, 'PUT', { status: track === 'collective' ? 'city_unassigned' : 'submitted' })).status, 409);
      if (track === 'collective') {
        assert.equal((await call(city, path + '/assign', 'POST', {})).status, 409);
      }
      const request = {
        action: 'request_supplement',
        criteria: [criterion],
        note: 'Vui lòng bổ sung minh chứng',
        expectedVersion: data.schoolReview.version,
      };
      assert.equal((await call(wrongOfficer, path + '/school-review', 'POST', request)).status, 403);
      const requested = await call(schoolOfficer, path + '/school-review', 'POST', request);
      assert.equal(requested.status, 200);
      assert.equal((await call(schoolOfficer, path + '/school-review', 'POST', request)).status, 409);
      const returned = await call(owner, path + '/school-review', 'POST', {
        action: 'resubmit',
        expectedVersion: data.schoolReview.version + 1,
      });
      assert.equal(returned.status, 200);
      const { data: updated } = await returned.json() as { data: { schoolReview: { status: string; version: number } } };
      assert.equal(updated.schoolReview.status, 'supplement_returned');

      const recommend = (expectedVersion: number) => call(schoolOfficer, path + '/school-review', 'POST', {
        action: 'complete', recommendation: 'recommended', expectedVersion,
      });
      let version = updated.schoolReview.version;
      assert.equal((await recommend(version)).status, 400);
      for (const code of track === 'collective' ? ['TT01', 'TT02', 'TT03', 'TT04'] : ['WB01', 'WB02']) {
        const judgment = await call(schoolOfficer, path + '/school-review', 'POST', {
          action: 'criterion', criterion: code, judgment: 'met', expectedVersion: version++,
        });
        assert.equal(judgment.status, 200);
      }
      const recommended = await recommend(version);
      assert.equal(recommended.status, 200);
      const { data: recommendation } = await recommended.json() as { data: { schoolReview: { status: string } } };
      assert.equal(recommendation.schoolReview.status, 'recommended');
      assert.equal((await call(city, path)).status, 403);
      assert.equal((await call(cityOfficer, path)).status, 200);

      const records = track === 'collective' ? portalState.collectiveApplications : portalState.whiteBirdApplications;
      const record = records.find((app) => app.id === id)!;
      Object.assign(record, {
        status: track === 'collective' ? 'city_unassigned' : 'submitted',
        schoolReview: { ...record.schoolReview, status: 'forwarded', forwardingBatchId: 'confirmed-batch' },
      });
      const forwarded = await call(cityOfficer, path);
      assert.equal(forwarded.status, 200);
      const { data: forwardedDossier } = await forwarded.json() as { data: { cityReviewReadOnly?: boolean } };
      assert.equal(forwardedDossier.cityReviewReadOnly, undefined);
      assert.equal((await call(cityOfficer, path, 'PUT', {
        status: track === 'collective' ? 'city_in_review' : 'under_review',
      })).status, 200);
    });
  }

  it('brings existing collective corrections into the assigned school queue', async () => {
    portalState.collectiveApplications.push({
      id: 'correction-from-previous-workflow',
      status: 'returned_for_correction',
      preparedByUserId: owner.sub,
      institutionId: 'inst-dut',
      academicYear: '2025–2026',
      correctionHistory: [{ reason: 'Thiếu chữ ký' }],
    });
    const preview = await call(cityOfficer, '/collective/applications/correction-from-previous-workflow');
    assert.equal(preview.status, 200);
    const { data: waiting } = await preview.json() as { data: { status: string; cityReviewReadOnly?: boolean } };
    assert.equal(waiting.status, 'returned_for_correction');
    assert.equal(waiting.cityReviewReadOnly, true);
    assert.equal(portalState.collectiveApplications.find((app) => app.id === 'correction-from-previous-workflow')?.schoolReview, undefined);
    const queue = await call(unit, '/collective/applications');
    assert.equal(queue.status, 200);
    const { data } = await queue.json() as { data: Array<{ id: string; status: string; schoolReview: { status: string; supplement: { note: string; criteria: string[] } } }> };
    const converted = data.find((app) => app.id === 'correction-from-previous-workflow');
    assert.equal(converted?.status, 'school_review');
    assert.equal(converted.schoolReview.status, 'supplement_requested');
    assert.equal(converted.schoolReview.supplement.note, 'Thiếu chữ ký');
    assert.deepEqual(converted.schoolReview.supplement.criteria, ['TT01', 'TT02', 'TT03', 'TT04']);
  });

  it('lets City Officers read submitted individual portal evidence without draft or write access', async () => {
    for (const submitted of [false, true]) {
      const id = submitted ? 'submitted-individual-evidence' : 'draft-individual-evidence';
      portalState.studentApplications[id] = submitted
        ? { applicationId: id, submittedAt: new Date().toISOString() }
        : { applicationId: id, status: 'draft' };
      const evidence = {
        id,
        ownerTrack: 'INDIVIDUAL',
        applicationId: id,
        requirementOrCriterionId: 'ethics',
        fileName: 'minh-chung-ca-nhan.pdf',
        base64Content: Buffer.from('Test document').toString('base64'),
      };
      assert.equal((await call(owner, '/evidence/upload', 'POST', evidence)).status, 201);
      assert.equal((await call(cityOfficer, `/evidence/${id}`)).status, submitted ? 200 : 403);
      const audit = await call(cityOfficer, `/audit-logs?track=INDIVIDUAL&applicationId=${id}`);
      const { data: history } = await audit.json() as { data: unknown[] };
      assert.equal(history.length > 0, submitted);
      assert.equal((await call(cityOfficer, `/evidence/${id}`, 'DELETE')).status, 403);
      assert.equal((await call(cityOfficer, '/evidence/upload', 'POST', { ...evidence, id: `${id}-new` })).status, 403);
    }
  });
});
