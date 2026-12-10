import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import jwt from 'jsonwebtoken';

const databaseUrl = process.env.UNIT_AMEND_TEST_DATABASE_URL;
const tracks = ['individual', 'white-bird', 'collective'] as const;
const institutionId = 'inst-dut';
const unitId = 'unit-udn';
const outsideUnit = 'unit-amendment-qa-outside';
const pdf = Buffer.from('%PDF-1.4\n%%EOF');

type Track = typeof tracks[number];
type Application = Record<string, any>;
type Actor = { sub: string; email: string; fullName: string; activeRole: string; schoolReviewUnitId?: string };
type RequestSummary = { id: string; criteria: string[]; note?: string };
type View = {
  enabled: boolean; eligible: boolean; reason?: string; application: Application;
  submittedRevision: number; reviewVersion: string; openRequests: RequestSummary[];
};

const scope = {
  individual: { collection: 'student_application', changed: 'ethics', unchanged: 'academic' },
  'white-bird': { collection: 'white_bird_application', changed: 'WB02', unchanged: 'WB01' },
  collective: { collection: 'collective_application', changed: 'TT02', unchanged: 'TT01' },
} as const;

function configureRuntime(url: string, directory: string, seasonId: string) {
  const names = [
    'NODE_ENV', 'NODE_TEST_CONTEXT', 'npm_lifecycle_event', 'DATABASE_URL', 'DIRECT_URL',
    'BACKEND_DATABASE_MODE', 'RESEND_MODE', 'R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY',
    'R2_ENDPOINT', 'OPENAI_API_KEY', 'TMPDIR', 'APPLICATION_REVISIONS_ALLOWLIST', 'UNIT_AMENDMENTS_ALLOWLIST',
  ];
  const saved = new Map(names.map((name) => [name, process.env[name]]));
  for (const name of names) delete process.env[name];
  Object.assign(process.env, {
    NODE_ENV: 'development', BACKEND_DATABASE_MODE: 'online', DATABASE_URL: url, DIRECT_URL: url,
    RESEND_MODE: 'mock', TMPDIR: directory,
    UNIT_AMENDMENTS_ALLOWLIST: tracks.map((track) => [track, seasonId, unitId].join(':')).join(';'),
  });
  return () => {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  };
}

function getField(track: Track, application: Application): string | number {
  if (track === 'individual') return application.criteria[0].requirements[0].declarations[0].value;
  if (track === 'white-bird') return application.requirements.wb02.reportTitle;
  return (application.tt02 ?? application.requirements.tt02).totalMembers;
}

function edit(track: Track, original: Application, value: string | number, evidence?: Application): Application {
  const application = structuredClone(original);
  if (track === 'individual') {
    const declaration = application.criteria[0].requirements[0].declarations[0];
    declaration.value = value;
    if (evidence) declaration.evidenceFiles = [evidence];
  } else if (track === 'white-bird') {
    application.requirements.wb02.reportTitle = value;
    if (evidence) application.requirements.wb02.evidenceFiles = [evidence];
  } else {
    const requirement = application.tt02 ?? application.requirements.tt02;
    requirement.totalMembers = value;
    if (evidence) requirement.evidenceFiles = [evidence];
  }
  return application;
}

function saveBody(view: Pick<View, 'submittedRevision' | 'reviewVersion'>, application: Application, closeRequestIds: string[] = []) {
  return {
    expectedSubmittedRevision: view.submittedRevision, expectedReviewVersion: view.reviewVersion,
    application, reason: 'Đơn vị kiểm tra và bổ sung minh chứng', closeRequestIds, requestId: randomUUID(),
  };
}

test('unit officers amend real PostgreSQL dossiers in T02 without overwriting another version', {
  skip: !databaseUrl,
  timeout: 90_000,
}, async (t) => {
  assert.ok(databaseUrl);
  const target = new URL(databaseUrl);
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(target.hostname));
  assert.match(target.pathname, /^\/sv5tot_unit_amendments_test(?:[_-][a-z0-9]+)*$/);
  assert.equal(target.search, '', 'test URL must not override the loopback server');
  const directory = await mkdtemp(join(tmpdir(), 'sv5tot-unit-amendment-test-'));
  const suffix = randomUUID();
  const seasonId = `unit-amend-qa-${suffix}`;
  const studentCode = `U${suffix.replace(/-/g, '').slice(0, 8).toUpperCase()}`;
  const makeActor = (label: string, activeRole: string, schoolReviewUnitId?: string): Actor => ({
    sub: `${label}-${suffix}`, email: `${label}-${suffix}@example.test`, fullName: label, activeRole, schoolReviewUnitId,
  });
  const student = makeActor('student', 'STUDENT');
  const officer = makeActor('officer', 'SCHOOL_OFFICER', unitId);
  const secondOfficer = makeActor('second-officer', 'SCHOOL_OFFICER', unitId);
  const wrongOfficer = makeActor('outside-officer', 'SCHOOL_OFFICER', outsideUnit);
  const suspendedOfficer = makeActor('suspended-officer', 'SCHOOL_OFFICER', unitId);
  const unassignedOfficer = makeActor('unassigned-officer', 'SCHOOL_OFFICER', unitId);
  const actors = [student, officer, secondOfficer, wrongOfficer, suspendedOfficer, unassignedOfficer];
  const now = Date.now();
  const firstSubmission = new Date(now - 3_600_000).toISOString();
  const t02End = new Date(now + 3_600_000);
  const restore = configureRuntime(databaseUrl, directory, seasonId);
  t.after(async () => { restore(); await rm(directory, { recursive: true, force: true }); });

  const { createApp } = await import('../../src/app/createApp');
  const { getEnvironment, resetEnvironmentCache } = await import('../../src/config/environment');
  const { dbManager } = await import('../../src/shared/database/prismaClient');
  const { ensurePortalStateHydratedFromNeonDb, flushPortalStateToNeonDbNow, isNeonDbSyncEnabled } =
    await import('../../src/modules/domainPortal/domainPortal.dbSync');
  const { portalState } = await import('../../src/modules/domainPortal/domainPortal.state');
  resetEnvironmentCache();
  const db = await dbManager.getClient();
  let server: Server | undefined;
  let origin: string;
  const ids = {
    individual: `APP-2026-DN-${studentCode}`,
    'white-bird': `GT91-${studentCode}`,
    collective: `COL-${studentCode}`,
  };
  const personId = `person-${suffix}`;
  const teamId = `team-${suffix}`;
  const collectiveUnitId = `collective-${suffix}`;
  const reportId = `qa-original-report-${suffix}`;
  const letterId = `qa-original-letter-${suffix}`;
  const individualRequestId = `unit-amend-request-${suffix}`;
  const pendingId = `GT91-pending-${studentCode}`;
  const supplementRaceId = `GT91-supplement-${studentCode}`;
  const amendment = (track: Track, id = ids[track]) => `/unit-amendments/${track}/${id}`;
  const token = (actor: Actor) => `Bearer ${jwt.sign(actor, getEnvironment().JWT_ACCESS_SECRET)}`;

  async function call(actor: Actor, path: string, method = 'GET', body?: object) {
    const response = await fetch(origin + path, {
      method, headers: { Authorization: token(actor), 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = await response.json().catch(() => null) as Application | null;
    return { status: response.status, json };
  }

  async function expectOk(actor: Actor, path: string, method = 'GET', body?: object) {
    const response = await call(actor, path, method, body);
    assert.equal(response.status, 200, JSON.stringify(response.json));
    assert.equal(response.json?.success, true);
    return response.json!.data as Application;
  }

  function file(actor: Actor, id: string, authorization = token(actor)) {
    return fetch(`${origin}/evidence/${encodeURIComponent(id)}?raw=1`, {
      headers: { Authorization: authorization }, redirect: 'manual',
    });
  }

  async function upload(track: Track, actor: Actor, id = ids[track], criterion: string = scope[track].changed) {
    const response = await fetch(`${origin}/unit-amendment-evidence/${track}/${id}/${encodeURIComponent(criterion)}`, {
      method: 'POST', headers: {
        Authorization: token(actor), 'Content-Type': 'application/octet-stream',
        'X-Evidence-File-Name': encodeURIComponent('minh chứng bổ sung.pdf'),
      }, body: pdf,
    });
    return { status: response.status, json: await response.json().catch(() => null) as Application | null };
  }

  async function put(collection: string, id: string, payload: Application) {
    await db.$executeRaw`INSERT INTO portal_persistent_records (collection, record_key, payload)
      VALUES (${collection}, ${id}, ${JSON.stringify(payload)}::jsonb)`;
  }

  async function official(track: Track, actor = student, id = ids[track]) {
    return expectOk(actor, `/${track}/applications/${id}${track === 'individual' ? '/student-view' : ''}`);
  }

  async function history(track: Track, id = ids[track]) {
    return await db.$queryRaw`
      SELECT version, application, actor_user_id, request_id, evidence_ids, previous_application, unit_amendment
      FROM application_revision_history WHERE track = ${track} AND application_id = ${id} ORDER BY version
    ` as Application[];
  }

  const files = (id: string, name: string) => [{
    id, name, fileType: 'pdf', size: '1 KB', status: 'achieved', url: `/api/v2/portal/evidence/${id}`,
  }];
  const recordFor = (code: 'ethics' | 'academic') => ({
    id: code, groups: [], requirements: [{ id: `${code}-qa`, declarations: [{ id: `${code}-entry`, value: 'Cũ', evidenceFiles: [] }] }],
  });
  const pendingReview = {
    seasonId, unitId, status: 'pending', version: 1, submittedAt: firstSubmission, startedAt: firstSubmission,
  };
  const base = {
    status: 'school_review', seasonId, schoolReviewUnitId: unitId, schoolReviewUnitName: 'Đại học Đà Nẵng',
    institutionId, preparedByUserId: student.sub, preparedByUserEmail: student.email, submittedAt: firstSubmission,
  };
  const individualRequest = {
    id: individualRequestId, criterionId: 'ethics', criterionIds: ['ethics'], status: 'active',
    requestedAt: firstSubmission, reason: 'Thiếu xác nhận đạo đức',
  };

  try {
    assert.equal(isNeonDbSyncEnabled(), true, 'only run against the isolated PostgreSQL database');
    await db.institution.upsert({ where: { id: institutionId }, update: {}, create: {
      id: institutionId, code: 'DUT', officialName: 'Đại học Bách khoa', shortName: 'DUT', group: 'AFFILIATED_UNIVERSITY',
    } });
    for (const school of [
      { id: unitId, code: 'UDN', officialName: 'Đại học Đà Nẵng', shortName: 'UDN' },
      { id: outsideUnit, code: 'AMEND-QA-OUTSIDE', officialName: 'Đơn vị ngoài hồ sơ', shortName: 'OUTSIDE' },
    ]) await db.schoolReviewUnit.upsert({ where: { id: school.id }, update: {}, create: {
      ...school, unitType: 'HSV_TRUONG', institutionId,
    } });
    const opening = new Date(now - 86_400_000);
    const closed = new Date(now - 60_000);
    await db.awardSeason.create({ data: {
      id: seasonId, code: seasonId, name: 'Mùa kiểm thử bổ sung', isActive: true,
      individualSubmissionStart: opening, individualSubmissionEnd: closed,
      collectiveSubmissionStart: opening, collectiveSubmissionEnd: closed,
      schoolReviewStartAt: opening, schoolReviewEndAt: t02End,
      schoolForwardingDeadline: new Date(now + 86_400_000),
    } });
    await db.user.createMany({ data: actors.map((actor) => ({
      id: actor.sub, email: actor.email, fullName: actor.fullName, institutionId,
      status: actor === suspendedOfficer ? 'SUSPENDED' : 'ACTIVE',
      studentCode: actor === student ? studentCode : undefined,
    })) });
    await db.userRoleAssignment.createMany({ data: actors.filter((actor) => actor !== unassignedOfficer).map((actor) => ({
      userId: actor.sub, roleCode: actor.activeRole, schoolReviewUnitId: actor.schoolReviewUnitId, isActive: true,
    })) });
    await db.individualApplication.create({ data: {
      id: personId, applicationCode: ids.individual, seasonId,
      applicantUserId: student.sub, institutionId, schoolReviewUnitId: unitId, facultyName: 'Khoa kiểm thử',
      className: 'TEST', academicYear: '2025–2026', studentCodeSnapshot: studentCode, fullNameSnapshot: student.fullName,
      submittedToSchoolAt: new Date(firstSubmission), currentReviewStage: 'SCHOOL_PRELIMINARY',
      schoolPreliminaryStatus: 'SCHOOL_SUPPLEMENT_REQUESTED', cityWorkflowStatus: 'NOT_AT_CITY', openSupplementCount: 1,
    } });
    await db.schoolCriterionReviewJudgment.createMany({ data: ['ETHICS', 'ACADEMIC'].map((criterionCode) => ({
      individualApplicationId: personId, criterionCode, judgmentStatus: 'SUITABLE',
      reviewerUserId: officer.sub, reviewerNameSnapshot: officer.fullName, reviewerNote: 'Kết quả trước bổ sung',
    })) });
    await db.supplementRequest.create({ data: {
      id: individualRequestId, track: 'INDIVIDUAL', stage: 'SCHOOL', individualApplicationId: personId,
      criterionOrReqCode: 'ETHICS', requestReason: individualRequest.reason,
      requestedByUserId: officer.sub, requestedByNameSnapshot: officer.fullName, requestedByRole: 'SCHOOL_OFFICER',
    } });
    await put('student_application', ids.individual, {
      applicationId: ids.individual, seasonId, submittedAt: new Date(firstSubmission).toLocaleDateString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' }),
      status: 'supplement_required', reviewStage: 'SCHOOL', schoolPreliminaryStatus: 'supplement_requested',
      schoolReviewUnitId: unitId, student: { studentId: studentCode, fullName: student.fullName, email: student.email },
      criteria: [recordFor('ethics'), recordFor('academic')], otherAchievements: [], supplementRequests: [individualRequest],
    });
    await put('staff_record', ids.individual, {
      applicationId: ids.individual, submittedAt: firstSubmission,
      currentReviewStage: 'SCHOOL', schoolPreliminaryStatus: 'supplement_requested', schoolRecommendation: 'pending',
      schoolReviewUnitId: unitId, workflowStatus: 'supplement_requested', reviewedCriteriaCount: 2,
      criteriaReview: ['ethics', 'academic'].map((criterionId) => ({ criterionId, status: 'reviewed', note: 'Đã chấm' })),
      supplementSummary: { requestCount: 1, activeStatus: 'waiting_student', latestRequest: individualRequest },
      workspaceState: { criterionCompletedMap: { ethics: true, academic: true },
        criterionConclusions: { ethics: 'suitable', academic: 'suitable' } },
    });
    await put('white_bird_application', ids['white-bird'], {
      ...base, id: ids['white-bird'], category: 'UOM_MAM', nomineeName: student.fullName,
      requirements: {
        wb01: { evidenceFiles: files(letterId, 'Thu gioi thieu.pdf') },
        wb02: { reportTitle: 'Cũ', evidenceFiles: files(reportId, 'Bao cao cu.pdf') },
        wb03: { evidenceFiles: [] },
      },
      schoolReview: { ...pendingReview, status: 'supplement_requested',
        criteria: { WB01: { status: 'met', note: 'Đã xét WB01' }, WB02: { status: 'met' } },
        supplement: { criteria: ['WB02'], note: 'Thiếu xác nhận', requestedAt: firstSubmission } },
    });
    await put('collective_application', ids.collective, {
      ...base, id: ids.collective, collectiveName: 'Chi hội kiểm thử',
      requirements: {
        tt01: { evidenceFiles: [] },
        tt02: { totalMembers: 12, evidenceFiles: [] },
        tt03: { totalRecognizedMembers: 4, evidenceFiles: [] },
        tt04: { evidenceFiles: [] },
      },
      schoolReview: { ...pendingReview, criteria: { TT01: { status: 'met' }, TT02: { status: 'met' }, TT03: { status: 'met' } } },
    });
    for (const [id, name, criterion] of [[letterId, 'Thư giới thiệu.pdf', 'WB01'], [reportId, 'Báo cáo cũ.pdf', 'WB02']]) {
      await put('evidence_record', id, {
        id, ownerTrack: 'WHITE_BIRD', applicationId: ids['white-bird'], requirementOrCriterionId: criterion,
        name, fileType: 'pdf', size: '1 KB', status: 'achieved', url: `/api/v2/portal/evidence/${id}`,
        uploadedAt: firstSubmission, base64Content: pdf.toString('base64'),
      });
    }
    assert.equal(await ensurePortalStateHydratedFromNeonDb(true), true);
    assert.ok(portalState.studentApplications[ids.individual], 'initial hydration must load the submitted dossier');
    server = createApp().listen(0, '127.0.0.1');
    await once(server, 'listening');
    origin = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/v2/portal`;

    await t.test('same-unit active officers can access all tracks while T02 remains open after T01/T04', async () => {
      for (const track of tracks) {
        const view = await expectOk(officer, amendment(track)) as View;
        assert.equal(view.enabled, true);
        assert.equal(view.eligible, true, `${track}: ${view.reason ?? ''}`);
        assert.equal(view.submittedRevision, 1);
        assert.ok(view.reviewVersion);
      }
    });
    await t.test('only currently authorized officers of the exact unit can read or stage amendments', async () => {
      const path = amendment('white-bird');
      for (const actor of [student, wrongOfficer, suspendedOfficer, unassignedOfficer, { ...officer, schoolReviewUnitId: undefined }]) {
        assert.ok([403, 404].includes((await call(actor, path)).status), actor.fullName);
        assert.ok([403, 404].includes((await upload('white-bird', actor)).status), actor.fullName);
      }
      const allowed = process.env.UNIT_AMENDMENTS_ALLOWLIST;
      try {
        delete process.env.UNIT_AMENDMENTS_ALLOWLIST;
        assert.equal((await expectOk(officer, path)).enabled, false);
        assert.equal((await upload('white-bird', officer)).status, 403);
      } finally {
        process.env.UNIT_AMENDMENTS_ALLOWLIST = allowed;
      }
    });

    for (const track of tracks) {
      await t.test(`${track} writes one official version, preserves authorship, and reopens only affected judgments`, async () => {
        const path = amendment(track);
        const before = await expectOk(officer, path) as View;
        const original = before.application;
        const changedValue = track === 'collective' ? 15 : 'Đơn vị bổ sung nội dung';
        const stagedElsewhere = await upload(track, officer, ids[track], scope[track].unchanged);
        assert.equal(stagedElsewhere.status, 201, JSON.stringify(stagedElsewhere.json));
        const wrongCriterion = await call(officer, path, 'POST',
          saveBody(before, edit(track, original, changedValue, stagedElsewhere.json!.data)));
        assert.ok([400, 403, 409].includes(wrongCriterion.status), JSON.stringify(wrongCriterion.json));

        const staged = await upload(track, officer);
        assert.equal(staged.status, 201, JSON.stringify(staged.json));
        const evidence = staged.json!.data as Application;
        assert.match(evidence.id, /^rev-evidence-/);
        assert.equal((await file(officer, evidence.id)).status, 200);
        for (const actor of [student, secondOfficer, wrongOfficer]) {
          assert.ok([403, 404].includes((await file(actor, evidence.id)).status), actor.fullName);
        }
        assert.equal(getField(track, await official(track)), getField(track, original), 'upload must not publish a draft');
        const candidate = edit(track, original, changedValue, evidence);
        const wrongRequest = await call(officer, path, 'POST', saveBody(before, candidate, ['unrelated-request']));
        assert.ok([400, 409].includes(wrongRequest.status), JSON.stringify(wrongRequest.json));
        const update = saveBody(before, candidate);
        const receipts = await Promise.all([
          expectOk(officer, path, 'POST', update), expectOk(officer, path, 'POST', update),
        ]);
        assert.deepEqual(receipts.map((item) => item.submittedRevision), [2, 2]);
        assert.equal((await call(secondOfficer, path, 'POST', update)).status, 409, 'a receipt belongs to the officer who made the amendment');
        assert.equal(getField(track, receipts[0].application), changedValue);
        assert.equal(receipts[0].application.submittedAt, original.submittedAt);
        assert.equal(receipts[0].application.schoolReviewUnitId, unitId);
        assert.equal(receipts[0].application.applicationId ?? receipts[0].application.id, ids[track]);
        assert.equal(receipts[0].application.preparedByUserId, original.preparedByUserId);
        assert.equal(getField(track, await official(track)), changedValue);
        const retained = await history(track);
        assert.equal(retained.filter((row) => row.request_id === update.requestId).length, 1);
        const audit = retained.find((row) => row.request_id === update.requestId)!;
        assert.equal(audit.actor_user_id, officer.sub);
        assert.equal(audit.unit_amendment.reason, update.reason);
        assert.equal(getField(track, audit.previous_application), getField(track, original));
        assert.equal(getField(track, audit.application), changedValue);
        assert.ok(audit.evidence_ids.includes(evidence.id));
        assert.ok(receipts[0].application.lastUnitAmendment.criteria.includes(scope[track].changed));
        assert.equal(receipts[0].application.lastUnitAmendment.unitName, 'Đại học Đà Nẵng');
        const download = await file(student, evidence.id);
        assert.equal(download.status, 200);
        assert.deepEqual(Buffer.from(await download.arrayBuffer()), pdf);
        assert.ok([403, 404].includes((await file(wrongOfficer, evidence.id)).status));

        if (track === 'individual') {
          const judgments = await db.schoolCriterionReviewJudgment.findMany({ where: { individualApplicationId: personId } });
          assert.equal(judgments.find(({ criterionCode }: Application) => criterionCode === 'ACADEMIC')?.judgmentStatus, 'SUITABLE');
          assert.notEqual(judgments.find(({ criterionCode }: Application) => criterionCode === 'ETHICS')?.judgmentStatus, 'SUITABLE');
          const { record: staff } = await expectOk(officer, `/individual/applications/${ids.individual}/review-workspace`);
          assert.equal(staff.criteriaReview.find(({ criterionId }: Application) => criterionId === 'academic')?.status, 'reviewed');
          assert.notEqual(staff.criteriaReview.find(({ criterionId }: Application) => criterionId === 'ethics')?.status, 'reviewed');
          const object = await db.evidenceObject.findUnique({ where: { id: evidence.id } });
          const objectVersion = await db.evidenceObjectVersion.findFirst({ where: { evidenceObjectId: evidence.id } });
          const link = await db.applicationEvidenceLink.findFirst({ where: { evidenceObjectId: evidence.id, unlinkedAt: null } });
          assert.equal(object?.ownerUserId, student.sub);
          assert.equal(objectVersion?.uploadedByUserId, officer.sub);
          assert.equal(link?.linkedByUserId, officer.sub);
        } else {
          const review = receipts[0].application.schoolReview;
          assert.equal(review.criteria[scope[track].unchanged].status, 'met');
          assert.equal(review.criteria[scope[track].changed], undefined);
          assert.ok(review.recheckCriteria.includes(scope[track].changed));
          if (track === 'collective') {
            assert.equal(review.criteria.TT03, undefined);
            assert.ok(review.recheckCriteria.includes('TT03'), 'TT03 must be revisited after changing its shared denominator');
          }
          if (track === 'white-bird') {
            const removal = await call(student, `/evidence/${reportId}`, 'DELETE');
            assert.ok([200, 409].includes(removal.status));
            const originalFile = await file(student, reportId);
            assert.equal(originalFile.status, 200, 'the old report remains readable in history');
            assert.deepEqual(Buffer.from(await originalFile.arrayBuffer()), pdf);
          }
        }

        if (track !== 'collective') {
          const remaining = await expectOk(officer, path) as View;
          assert.ok(remaining.openRequests.length > 0, 'publishing an amendment alone leaves the supplement request open');
          const active = remaining.openRequests[0];
          const oldResponse = await call(student, `/${track}/applications/${ids[track]}${track === 'individual' ? '/supplement' : ''}`,
            track === 'individual' ? 'POST' : 'PUT', {
              expectedSubmittedRevision: 1, requestId: active.id,
              application: original, explanation: 'Nội dung ở phiên bản cũ',
            });
          assert.equal(oldResponse.status, 409, JSON.stringify(oldResponse.json));
          const close = saveBody(remaining, remaining.application, [active.id]);
          const resolved = await expectOk(officer, path, 'POST', close);
          assert.equal(resolved.submittedRevision, 3);
          assert.deepEqual(resolved.application.lastUnitAmendment.closedRequestIds, [active.id]);
          assert.equal((await expectOk(officer, path) as View).openRequests.length, 0);
          if (track === 'individual') {
            const request = await db.supplementRequest.findUnique({ where: { id: individualRequestId }, include: { responses: true } });
            assert.equal(request?.status, 'RESOLVED_SATISFIED');
            assert.equal(request?.resolvedByUserId, officer.sub);
            assert.equal(request?.responses.length, 0, 'cán bộ đóng yêu cầu không phải phản hồi của sinh viên');
            const closedResponse = await call(student, `/individual/applications/${ids.individual}/supplement`, 'POST', {
              expectedSubmittedRevision: 3, requestId: active.id,
              application: resolved.application, explanation: 'Yêu cầu đã được đơn vị xử lý',
            });
            assert.equal(closedResponse.status, 409, JSON.stringify(closedResponse.json));
          } else {
            assert.notEqual(resolved.application.schoolReview.status, 'supplement_requested');
            assert.equal(resolved.application.schoolReview.supplement.respondedAt, undefined);
          }
        }
      });
    }

    await t.test('a student supplement edit invalidates a previously opened officer amendment', async () => {
      const track = 'white-bird';
      const path = amendment(track, supplementRaceId);
      await put(scope[track].collection, supplementRaceId, {
        ...base, id: supplementRaceId, category: 'UOM_MAM', nomineeName: student.fullName,
        requirements: { wb02: { reportTitle: 'Nội dung ban đầu', evidenceFiles: [] } },
        schoolReview: {
          ...pendingReview, status: 'supplement_requested',
          supplement: { criteria: ['WB02'], note: 'Điều chỉnh báo cáo', requestedAt: firstSubmission },
        },
      });
      const before = await expectOk(officer, path) as View;
      await expectOk(student, `/${track}/applications/${supplementRaceId}`, 'PUT', {
        application: edit(track, before.application, 'Nội dung sinh viên bổ sung'),
        expectedSubmittedRevision: before.submittedRevision,
      });
      const staleAmendment = await call(officer, path, 'POST', saveBody(before,
        edit(track, before.application, 'Nội dung cán bộ đang sửa')));
      assert.equal(staleAmendment.status, 409, JSON.stringify(staleAmendment.json));
      const after = await expectOk(officer, path) as View;
      assert.notEqual(after.reviewVersion, before.reviewVersion);
      assert.equal(after.submittedRevision, before.submittedRevision);
      assert.equal(getField(track, after.application), 'Nội dung sinh viên bổ sung');
      assert.deepEqual(await history(track, supplementRaceId), []);
    });

    await t.test('concurrent amendments and stale review writes cannot overwrite the published version', async () => {
      const track = 'collective';
      const path = amendment(track);
      const before = await expectOk(officer, path) as View;
      const second = await expectOk(secondOfficer, path) as View;
      assert.equal(before.submittedRevision, second.submittedRevision);
      const edits = [18, 19].map((value) => saveBody(before, edit(track, before.application, value)));
      const responses = await Promise.all([call(officer, path, 'POST', edits[0]), call(secondOfficer, path, 'POST', edits[1])]);
      assert.deepEqual(responses.map(({ status }) => status).sort(), [200, 409]);
      const after = await expectOk(officer, path) as View;
      assert.equal(after.submittedRevision, before.submittedRevision + 1);
      assert.equal(getField(track, after.application), responses[0].status === 200 ? 18 : 19);
      const oldReview = await call(officer, `/collective/applications/${ids.collective}/school-review`, 'POST', {
        action: 'criterion', criterion: 'TT02', judgment: 'met', expectedVersion: before.application.schoolReview.version,
      });
      assert.equal(oldReview.status, 409);
    });

    await t.test('an actual unit conclusion closes the amendment window even while T02 is open', async () => {
      const track = 'collective';
      const path = amendment(track);
      const saved = await expectOk(officer, path) as View;
      const reviewPath = `/collective/applications/${ids.collective}/school-review`;
      let review = saved.application.schoolReview;
      assert.deepEqual(review.recheckCriteria, ['TT02', 'TT03']);
      const blockedConclusion = await call(officer, reviewPath, 'POST', {
        action: 'complete', recommendation: 'recommended', note: 'Đủ tiêu chí', expectedVersion: review.version,
      });
      assert.equal(blockedConclusion.status, 400, JSON.stringify(blockedConclusion.json));
      assert.equal(blockedConclusion.json?.code, 'SCHOOL_REVIEW_INCOMPLETE');
      for (const criterion of ['TT01', 'TT02', 'TT03', 'TT04']) {
        const judged = await expectOk(officer, reviewPath, 'POST', {
          action: 'criterion', criterion, judgment: 'met', expectedVersion: review.version,
        });
        review = judged.schoolReview;
      }
      assert.deepEqual(review.recheckCriteria, []);
      const completed = await expectOk(officer, reviewPath, 'POST', {
        action: 'complete', recommendation: 'recommended', note: 'Đủ tiêu chí', expectedVersion: review.version,
      });
      assert.ok(completed.schoolReview.concludedAt);
      assert.equal((await expectOk(officer, path)).eligible, false);
      assert.equal((await upload(track, officer)).status, 409);
      assert.equal((await call(officer, path, 'POST', saveBody(saved, edit(track, saved.application, 23)))).status, 409);
      assert.equal(getField(track, await official(track)), getField(track, saved.application));
    });

    await t.test('T02 expiry blocks staging and saving without altering the official version', async () => {
      const path = amendment('white-bird');
      const before = await expectOk(officer, path) as View;
      await db.awardSeason.update({ where: { id: seasonId }, data: { schoolReviewEndAt: new Date(now - 10_000) } });
      try {
        assert.equal((await expectOk(officer, path)).eligible, false);
        assert.equal((await upload('white-bird', officer)).status, 409);
        assert.equal((await call(officer, path, 'POST', saveBody(before, edit('white-bird', before.application, 'Ngoài giờ')))).status, 409);
        assert.equal(getField('white-bird', await official('white-bird')), getField('white-bird', before.application));
      } finally {
        await db.awardSeason.update({ where: { id: seasonId }, data: { schoolReviewEndAt: t02End } });
      }
    });

    await t.test('authorized history and the exact old attachment stay readable after the pilot and T02 close', async () => {
      const path = `${amendment('white-bird')}/history`;
      const allowlist = process.env.UNIT_AMENDMENTS_ALLOWLIST;
      await db.awardSeason.update({ where: { id: seasonId }, data: { schoolReviewEndAt: new Date(now - 10_000) } });
      delete process.env.UNIT_AMENDMENTS_ALLOWLIST;
      try {
        const data = await expectOk(officer, path);
        assert.deepEqual(data.entries.map(({ version }: Application) => version), [3, 2]);
        const older = data.entries.find(({ version }: Application) => version === 2);
        assert.equal(older.actorName, officer.fullName);
        assert.equal(older.unitName, 'Đại học Đà Nẵng');
        assert.equal(older.reason, 'Đơn vị kiểm tra và bổ sung minh chứng');
        assert.deepEqual(older.criteria, ['WB02']);
        assert.ok(older.previousEvidence.some(({ id }: Application) => id === reportId));
        assert.ok(data.entries[0].closedRequests.some(({ criteria }: Application) => criteria.includes('WB02')));
        assert.deepEqual((await expectOk(officer, `${path}?before=3`)).entries.map(({ version }: Application) => version), [2]);
        for (const actor of [wrongOfficer, student, suspendedOfficer]) {
          assert.ok([403, 404].includes((await call(actor, path)).status));
        }
        const original = await file(officer, reportId);
        assert.equal(original.status, 200);
        assert.deepEqual(Buffer.from(await original.arrayBuffer()), pdf);
        assert.ok([403, 404].includes((await file(wrongOfficer, reportId)).status));

        const published = await official('white-bird', officer);
        const publishedEvidenceId = published.requirements.wb02.evidenceFiles[0].id as string;
        assert.match(publishedEvidenceId, /^rev-evidence-/);
        const staleJwt = token(officer);
        assert.equal((await file(officer, publishedEvidenceId, staleJwt)).status, 200);
        const grant = await db.userRoleAssignment.findFirstOrThrow({ where: {
          userId: officer.sub, roleCode: 'SCHOOL_OFFICER', schoolReviewUnitId: unitId, isActive: true,
        } });
        await db.userRoleAssignment.update({ where: { id: grant.id }, data: { isActive: false, revokedAt: new Date() } });
        try {
          assert.equal((await file(officer, publishedEvidenceId, staleJwt)).status, 403);
        } finally {
          await db.userRoleAssignment.update({ where: { id: grant.id }, data: { isActive: true, revokedAt: null } });
        }
        assert.equal((await file(officer, publishedEvidenceId, staleJwt)).status, 200);
      } finally {
        process.env.UNIT_AMENDMENTS_ALLOWLIST = allowlist;
        await db.awardSeason.update({ where: { id: seasonId }, data: { schoolReviewEndAt: t02End } });
      }
    });

    await t.test('uploading alone leaves the student draft editable until the unit officially amends', async () => {
      const track = 'white-bird';
      const path = amendment(track, pendingId);
      const applicantPath = `/application-revisions/${track}/${pendingId}`;
      const stagedReport = `qa-pending-report-${suffix}`;
      const stagedLetter = `qa-pending-letter-${suffix}`;
      for (const [id, criterion] of [[stagedLetter, 'WB01'], [stagedReport, 'WB02']]) {
        await put('evidence_record', id, {
          id, ownerTrack: 'WHITE_BIRD', applicationId: pendingId, requirementOrCriterionId: criterion,
          name: `Minh chứng ${criterion}.pdf`, uploadedAt: firstSubmission,
          fileType: 'pdf', size: '1 KB', status: 'achieved', base64Content: pdf.toString('base64'),
          url: `/api/v2/portal/evidence/${id}`,
        });
      }
      await put(scope[track].collection, pendingId, {
        ...base, id: pendingId, category: 'UOM_MAM', nomineeName: student.fullName,
        schoolReview: { ...pendingReview, startedAt: undefined, criteria: {} },
        requirements: {
          wb01: { evidenceFiles: files(stagedLetter, 'Thư giới thiệu.pdf') },
          wb02: { reportTitle: 'Bản ban đầu', evidenceFiles: files(stagedReport, 'Báo cáo cũ.pdf') },
          wb03: { evidenceFiles: [] },
        },
      });
      await db.awardSeason.update({ where: { id: seasonId }, data: { collectiveSubmissionEnd: t02End } });
      process.env.APPLICATION_REVISIONS_ALLOWLIST = [track, seasonId, unitId].join(':');
      try {
        const before = await expectOk(officer, path) as View;
        const staged = await upload(track, officer, pendingId);
        assert.equal(staged.status, 201, JSON.stringify(staged.json));
        const original = await expectOk(student, applicantPath);
        assert.equal(original.eligible, true);
        const draft = await expectOk(student, applicantPath, 'PUT', {
          expectedDraftVersion: 0, expectedSubmittedRevision: 1,
          application: edit(track, original.application, 'Bản cá nhân đang sửa'),
        });
        await expectOk(officer, path, 'POST', saveBody(before,
          edit(track, before.application, 'Đơn vị bổ sung', staged.json!.data)));
        const blocked = await call(student, `${applicantPath}/submit`, 'POST', {
          expectedDraftVersion: draft.version, expectedSubmittedRevision: 1, requestId: randomUUID(),
        });
        assert.equal(blocked.status, 409);
        const after = await expectOk(student, applicantPath);
        assert.equal(after.eligible, false);
        assert.equal(getField(track, after.application), 'Đơn vị bổ sung');
        assert.equal(getField(track, after.draft.application), 'Bản cá nhân đang sửa');
      } finally {
        delete process.env.APPLICATION_REVISIONS_ALLOWLIST;
        await db.awardSeason.update({ where: { id: seasonId }, data: { collectiveSubmissionEnd: closed } });
      }
    });

    await t.test('a normalized collective amendment uses the existing dossier and links evidence as the officer', async () => {
      const track = 'collective';
      const preparer = { ...student, activeRole: 'COLLECTIVE_PREPARER' };
      await db.collectiveUnit.create({ data: {
        id: collectiveUnitId, code: collectiveUnitId, officialName: 'Chi hội kiểm thử',
        collectiveType: 'CHI_HOI', institutionId, schoolReviewUnitId: unitId, facultyOrParentName: 'Khoa thử',
      } });
      await db.collectivePreparerAuthorization.create({ data: {
        collectiveUnitId, seasonId, userId: student.sub, positionTitle: 'Chi hội trưởng', isActive: true,
      } });
      await db.collectiveApplication.create({ data: {
        id: teamId, applicationCode: teamId, seasonId, collectiveUnitId,
        institutionId, schoolReviewUnitId: unitId, preparerUserId: student.sub,
        collectiveNameSnapshot: 'Chi hội kiểm thử', collectiveTypeSnapshot: 'CHI_HOI', academicYear: '2025–2026',
        workflowStatus: 'SCHOOL_REVIEW', totalMembers: 12, participatingMembers: 9, recognizedMembers: 4,
        schoolReview: {
          ...pendingReview, status: 'supplement_requested',
          criteria: { TT01: { status: 'met' }, TT02: { status: 'met' }, TT03: { status: 'met' } },
          supplement: { criteria: ['TT02'], note: 'Xác minh số lượng thành viên', requestedAt: firstSubmission },
        },
      } });
      await db.collectiveRequirementRecord.createMany({
        data: ['TT01', 'TT02', 'TT03', 'TT04'].map((requirementCode) => ({
          collectiveApplicationId: teamId, requirementCode,
        })),
      });
      const path = amendment(track, teamId);
      const before = await expectOk(officer, path) as View;
      assert.equal(before.openRequests.length, 1);
      const stagedForTt01 = await upload(track, officer, teamId, 'TT01');
      assert.equal(stagedForTt01.status, 201, JSON.stringify(stagedForTt01.json));
      const wrongCriterion = await call(officer, path, 'POST', saveBody(before,
        edit(track, before.application, 16, stagedForTt01.json!.data)));
      assert.ok([400, 403, 409].includes(wrongCriterion.status), JSON.stringify(wrongCriterion.json));
      assert.equal((await expectOk(officer, path) as View).application.tt02.totalMembers, 12);
      assert.equal(await db.evidenceObject.count({ where: { id: stagedForTt01.json!.data.id } }), 0);
      const staged = await upload(track, officer, teamId);
      assert.equal(staged.status, 201, JSON.stringify(staged.json));
      const evidenceId = staged.json!.data.id as string;
      const saved = await expectOk(officer, path, 'POST', saveBody(before,
        edit(track, before.application, 16, staged.json!.data)));
      assert.equal(saved.submittedRevision, 2);
      assert.equal((await db.collectiveApplication.findUnique({ where: { id: teamId } }))?.totalMembers, 16);
      assert.equal(await db.collectiveApplication.count({ where: { collectiveUnitId, seasonId } }), 1);
      const evidence = await db.evidenceObject.findUnique({ where: { id: evidenceId } });
      assert.equal(evidence?.ownerUserId, student.sub);
      const link = await db.applicationEvidenceLink.findFirst({ where: { evidenceObjectId: evidenceId, unlinkedAt: null } });
      assert.equal(link?.linkedByUserId, officer.sub);
      const readBack = await official(track, preparer, teamId);
      assert.equal(readBack.preparedByUserId, student.sub);
      assert.equal(readBack.tt02.totalMembers, 16);
      assert.equal(readBack.lastUnitAmendment.unitName, 'Đại học Đà Nẵng');
      const outstanding = await expectOk(officer, path) as View;
      assert.deepEqual(outstanding.openRequests.map(({ id }) => id), [before.openRequests[0].id]);
      const closed = await expectOk(officer, path, 'POST', saveBody(outstanding, outstanding.application,
        [outstanding.openRequests[0].id]));
      assert.equal(closed.submittedRevision, 3);
      assert.equal((await expectOk(officer, path) as View).openRequests.length, 0);
      assert.equal(closed.application.schoolReview.supplement.respondedAt, undefined);
    });
  } finally {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    await flushPortalStateToNeonDbNow();
    for (const id of [...Object.values(ids), teamId, pendingId, supplementRaceId]) {
      await db.$executeRaw`DELETE FROM application_revision_history WHERE application_id = ${id}`;
      await db.$executeRaw`DELETE FROM application_revision_drafts WHERE application_id = ${id}`;
      await db.$executeRaw`DELETE FROM portal_persistent_records WHERE record_key = ${id}
        OR payload->>'applicationId' = ${id} OR payload->'record'->>'applicationId' = ${id}`;
    }
    await db.auditLogEvent.deleteMany({ where: { actorUserId: { in: actors.map(({ sub }) => sub) } } });
    await db.collectiveApplication.deleteMany({ where: { id: teamId } });
    await db.collectivePreparerAuthorization.deleteMany({ where: { seasonId } });
    await db.collectiveUnit.deleteMany({ where: { id: collectiveUnitId } });
    await db.individualApplication.deleteMany({ where: { id: personId } });
    await db.evidenceObject.deleteMany({ where: { ownerUserId: { in: actors.map(({ sub }) => sub) } } });
    await db.user.deleteMany({ where: { id: { in: actors.map(({ sub }) => sub) } } });
    await db.awardSeason.deleteMany({ where: { id: seasonId } });
    delete portalState.studentApplications[ids.individual];
    await dbManager.disconnect();
    resetEnvironmentCache();
  }
});
