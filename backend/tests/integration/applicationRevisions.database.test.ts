import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import jwt from 'jsonwebtoken';

const databaseUrl = process.env.APPLICATION_REVISIONS_TEST_DATABASE_URL;
const institutionId = 'inst-dut';
const unitId = 'unit-udn';
const tracks = ['individual', 'white-bird', 'collective'] as const;

type Track = (typeof tracks)[number];
type Application = Record<string, any>;
type Actor = { sub: string; email: string; activeRole: string; schoolReviewUnitId?: string };

function configureTestRuntime(url: string, directory: string, seasonId: string) {
  const safeKeys = [
    'NODE_ENV', 'NODE_TEST_CONTEXT', 'npm_lifecycle_event', 'DATABASE_URL', 'DIRECT_URL',
    'BACKEND_DATABASE_MODE', 'RESEND_MODE', 'R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID',
    'R2_SECRET_ACCESS_KEY', 'R2_ENDPOINT', 'OPENAI_API_KEY', 'TMPDIR', 'APPLICATION_REVISIONS_ALLOWLIST',
    'UNIT_AMENDMENTS_ALLOWLIST',
  ];
  const saved = new Map(safeKeys.map((key) => [key, process.env[key]]));
  Object.assign(process.env, {
    NODE_ENV: 'development',
    BACKEND_DATABASE_MODE: 'online',
    DATABASE_URL: url,
    DIRECT_URL: url,
    RESEND_MODE: 'mock',
    TMPDIR: directory,
    APPLICATION_REVISIONS_ALLOWLIST: tracks.map((track) => `${track}:${seasonId}:${unitId}`).join(';'),
    UNIT_AMENDMENTS_ALLOWLIST: '',
  });
  for (const key of ['NODE_TEST_CONTEXT', 'npm_lifecycle_event', 'R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID',
    'R2_SECRET_ACCESS_KEY', 'R2_ENDPOINT', 'OPENAI_API_KEY']) {
    delete process.env[key];
  }
  return () => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}

function buildFixtures(seasonId: string, owner: Actor, studentCode: string, submittedAt: string) {
  const ids: Record<Track, string> = {
    individual: `APP-2026-DN-${studentCode}`,
    'white-bird': `GT91-${studentCode}`,
    collective: `COL-${studentCode}`,
  };
  const collections: Record<Track, string> = {
    individual: 'student_application',
    'white-bird': 'white_bird_application',
    collective: 'collective_application',
  };
  const individual = {
    applicationId: ids.individual,
    seasonId,
    submittedAt: new Date(submittedAt).toLocaleDateString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' }),
    status: 'under_review',
    reviewStage: 'SCHOOL',
    schoolPreliminaryStatus: 'pending_intake',
    schoolReviewUnitId: unitId,
    student: { studentId: studentCode, fullName: 'Sinh viên kiểm thử', email: owner.email },
    criteria: [
      {
        id: 'ethics',
        groups: [],
        requirements: [{
          id: 'ethics-score',
          declarations: [{ id: 'entry', value: 'Cũ', evidenceFiles: [] }],
        }],
      },
      {
        id: 'academic',
        groups: [],
        requirements: [{
          id: 'academic-gpa',
          declarations: [{ id: 'academic-entry', value: '3.42', evidenceFiles: [] }],
        }],
      },
    ],
    otherAchievements: [],
  };
  const staff = {
    applicationId: ids.individual,
    submittedAt,
    currentReviewStage: 'SCHOOL',
    schoolPreliminaryStatus: 'pending_intake',
    schoolRecommendation: 'pending',
    schoolReviewUnitId: unitId,
    workflowStatus: 'unassigned',
    reviewedCriteriaCount: 0,
    criteriaReview: ['ethics', 'academic'].map((criterionId) => ({ criterionId, status: 'not_reviewed' })),
  };
  const pending = {
    seasonId,
    unitId,
    status: 'pending',
    version: 1,
    submittedAt,
    criteria: {},
  };
  const program = {
    status: 'school_review',
    schoolReview: pending,
    schoolReviewUnitId: unitId,
    institutionId,
    preparedByUserId: owner.sub,
    preparedByUserEmail: owner.email,
    submittedAt,
  };
  const evidenceIds = {
    letter: `qa-letter-${studentCode}`,
    report: `qa-report-${studentCode}`,
  };
  const applications: Record<Track, Application> = {
    individual,
    'white-bird': {
      ...program,
      id: ids['white-bird'],
      category: 'UOM_MAM',
      nomineeName: 'Sinh viên kiểm thử',
      requirements: {
        wb01: { evidenceFiles: [{ id: evidenceIds.letter }] },
        wb02: { reportTitle: 'Cũ', evidenceFiles: [{ id: evidenceIds.report }] },
        wb03: { evidenceFiles: [] },
      },
    },
    collective: {
      ...program,
      id: ids.collective,
      collectiveName: 'Tập thể cũ',
      requirements: {
        tt01: { evidenceFiles: [] },
        tt02: { totalMembers: 10, evidenceFiles: [] },
        tt03: { evidenceFiles: [] },
        tt04: { evidenceFiles: [] },
      },
    },
  };
  return { ids, collections, applications, staff, evidenceIds, pending };
}

function editApplication(track: Track, original: Application, label: string): Application {
  const copy = structuredClone(original);
  if (track === 'individual') copy.criteria[0].requirements[0].declarations[0].value = label;
  if (track === 'white-bird') copy.requirements.wb02.reportTitle = label;
  if (track === 'collective') copy.collectiveName = label;
  return { ...copy, schoolReviewUnitId: 'other-unit-ignored', submittedAt: 'invalid date' };
}

function editedField(track: Track, application: Application) {
  if (track === 'individual') return application.criteria[0].requirements[0].declarations[0].value;
  if (track === 'white-bird') return application.requirements.wb02.reportTitle;
  return application.collectiveName;
}

function replaceEvidence(track: Track, application: Application, files: Application[]) {
  if (track === 'individual') application.criteria[0].requirements[0].declarations[0].evidenceFiles = files;
  if (track === 'white-bird') application.requirements.wb02.evidenceFiles = files;
  if (track === 'collective') application.requirements.tt01.evidenceFiles = files;
}

function evidenceOnApplication(track: Track, application: Application): Application[] {
  if (track === 'individual') return application.criteria[0].requirements[0].declarations[0].evidenceFiles;
  if (track === 'white-bird') return application.requirements.wb02.evidenceFiles;
  return (application.tt01 ?? application.requirements.tt01).evidenceFiles;
}

test('submitted revisions use an isolated PostgreSQL database and keep official documents atomic', {
  skip: !databaseUrl,
  timeout: 90_000,
}, async (t) => {
  assert.ok(databaseUrl);
  const parsed = new URL(databaseUrl);
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname));
  assert.match(parsed.pathname, /^\/sv5tot_revisions_test(?:[_-][a-z0-9]+)*$/);

  const directory = await mkdtemp(join(tmpdir(), 'sv5tot-revision-test-'));
  const suffix = randomUUID();
  const seasonId = `revision-qa-${suffix}`;
  const studentCode = `R${suffix.replace(/-/g, '').slice(0, 8).toUpperCase()}`;
  const owner = { sub: `owner-${suffix}`, activeRole: 'STUDENT', email: `owner-${suffix}@example.test` };
  const other = { sub: `other-${suffix}`, activeRole: 'STUDENT', email: `other-${suffix}@example.test` };
  const officer = {
    sub: `officer-${suffix}`, activeRole: 'SCHOOL_OFFICER',
    email: `officer-${suffix}@example.test`, schoolReviewUnitId: unitId,
  };
  const wrongOfficer = { ...officer, sub: `other-unit-${suffix}`, schoolReviewUnitId: 'unit-outside-qa' };
  const now = Date.now();
  const closeTime = new Date(now + 3_600_000);
  const firstSubmission = new Date(now - 3_600_000).toISOString();
  const windowStart = new Date(now - 86_400_000);
  const restoreEnvironment = configureTestRuntime(databaseUrl, directory, seasonId);
  t.after(async () => {
    restoreEnvironment();
    await rm(directory, { recursive: true, force: true });
  });
  const fixtures = buildFixtures(seasonId, owner, studentCode, firstSubmission);
  const relationalIndividualId = `person-${suffix}`;
  const relationalCollectiveId = `team-record-${suffix}`;
  const collectiveUnitId = `team-${suffix}`;
  const { createApp } = await import('../../src/app/createApp');
  const { getEnvironment, resetEnvironmentCache } = await import('../../src/config/environment');
  const { dbManager } = await import('../../src/shared/database/prismaClient');
  const { readCityApplicationCounts } = await import('../../src/modules/cityWorkflow/prismaCityApplicationCounts');
  const { PrismaEvidenceRepository } = await import('../../src/modules/evidence/prismaEvidence.repository');
  const { isNeonDbSyncEnabled, ensurePortalStateHydratedFromNeonDb, flushPortalStateToNeonDbNow } =
    await import('../../src/modules/domainPortal/domainPortal.dbSync');
  const { portalState } = await import('../../src/modules/domainPortal/domainPortal.state');
  resetEnvironmentCache();
  const db = await dbManager.getClient();
  const legacyEvidence = new PrismaEvidenceRepository();
  let server: Server | undefined;
  let origin: string;

  async function listen() {
    server = createApp().listen(0, '127.0.0.1');
    await once(server, 'listening');
    origin = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/v2/portal`;
  }

  async function stop() {
    if (server) await new Promise<void>((resolve, reject) => {
      server!.close((error) => error ? reject(error) : resolve());
    });
    server = undefined;
  }

  async function call(actor: Actor, path: string, method = 'GET', body?: object) {
    const response = await fetch(origin + path, {
      method,
      headers: {
        Authorization: `Bearer ${jwt.sign(actor, getEnvironment().JWT_ACCESS_SECRET)}`,
        'Content-Type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, json: await response.json() as Application };
  }

  function getFile(actor: Actor, id: string) {
    return fetch(`${origin}/evidence/${id}?raw=1`, {
      headers: { Authorization: `Bearer ${jwt.sign(actor, getEnvironment().JWT_ACCESS_SECRET)}` },
      redirect: 'manual',
    });
  }

  async function stageFile(track: Track, bytes: Uint8Array, actor = owner, id = fixtures.ids[track]) {
    const criterion = track === 'individual' ? 'ethics-score' : track === 'white-bird' ? 'WB02' : 'TT01';
    const response = await fetch(`${origin}/revision-evidence/${track}/${id}/${criterion}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${jwt.sign(actor, getEnvironment().JWT_ACCESS_SECRET)}`,
        'Content-Type': 'application/octet-stream',
        'X-Evidence-File-Name': 'bao-cao-moi.pdf',
      },
      body: Buffer.from(bytes),
    });
    const body = await response.json() as Application;
    assert.equal(response.status, 201, JSON.stringify(body));
    assert.match(body.data.id, /^rev-evidence-/);
    assert.equal((await getFile(actor, body.data.id)).status, 200);
    assert.ok([403, 404].includes((await getFile(officer, body.data.id)).status));
    assert.ok([403, 404].includes((await getFile(other, body.data.id)).status));
    return body.data;
  }

  async function expectOk(actor: Actor, path: string, method = 'GET', body?: object) {
    const response = await call(actor, path, method, body);
    assert.equal(response.status, 200, JSON.stringify(response.json));
    return response.json.data as Application;
  }

  async function putRecord(collection: string, id: string, payload: object) {
    await db.$executeRaw`INSERT INTO portal_persistent_records (collection, record_key, payload)
      VALUES (${collection}, ${id}, ${JSON.stringify(payload)}::jsonb)`;
  }

  async function readStaff(track: Track) {
    const base = `/${track}/applications/${fixtures.ids[track]}`;
    const record = await expectOk(officer, track === 'individual' ? `${base}/review-workspace` : base);
    return (track === 'individual' ? record.studentApplication : record) as Application;
  }

  function review(track: Track, actor: Actor, version: number) {
    const base = `/${track}/applications/${fixtures.ids[track]}`;
    if (track === 'individual') return call(actor, `${base}/review-workspace`, 'PUT', {
      expectedSubmittedRevision: version, workflowStatus: 'under_review', workspaceState: {},
    });
    return call(actor, `${base}/school-review`, 'POST', {
      action: 'criterion', criterion: track === 'white-bird' ? 'WB01' : 'TT01',
      judgment: 'met', expectedVersion: version,
    });
  }

  try {
    assert.equal(isNeonDbSyncEnabled(), true, 'Run this opt-in file directly with tsx against the isolated database');
    await db.institution.upsert({
      where: { id: institutionId }, update: {},
      create: { id: institutionId, code: 'DUT', officialName: 'Đại học Bách khoa', shortName: 'DUT', group: 'AFFILIATED_UNIVERSITY' },
    });
    await db.schoolReviewUnit.upsert({
      where: { id: unitId }, update: {},
      create: { id: unitId, code: 'UDN', officialName: 'Đại học Đà Nẵng', shortName: 'UDN', unitType: 'HSV_TRUONG', institutionId },
    });
    await db.awardSeason.create({ data: {
      id: seasonId, code: seasonId, name: 'Mùa kiểm thử', isActive: true,
      individualSubmissionStart: windowStart, individualSubmissionEnd: closeTime,
      collectiveSubmissionStart: windowStart, collectiveSubmissionEnd: closeTime,
      schoolReviewStartAt: windowStart, schoolReviewEndAt: closeTime,
      schoolForwardingDeadline: new Date(now + 86_400_000),
    } });
    await db.user.createMany({ data: [
      { id: owner.sub, email: owner.email, fullName: 'Sinh viên kiểm thử', studentCode, institutionId },
      { id: other.sub, email: other.email, fullName: 'Sinh viên ngoài hồ sơ', institutionId },
      { id: officer.sub, email: officer.email, fullName: 'Cán bộ kiểm thử', institutionId },
    ] });
    await db.individualApplication.create({ data: {
      id: relationalIndividualId, applicationCode: fixtures.ids.individual, seasonId,
      applicantUserId: owner.sub, institutionId, schoolReviewUnitId: unitId, facultyName: 'Khoa thử',
      className: 'TEST', academicYear: '2025–2026', studentCodeSnapshot: studentCode,
      fullNameSnapshot: 'Sinh viên kiểm thử', submittedToSchoolAt: new Date(firstSubmission),
      currentReviewStage: 'SCHOOL_PRELIMINARY', schoolPreliminaryStatus: 'PENDING_SCHOOL_REVIEW',
      cityWorkflowStatus: 'NOT_AT_CITY',
    } });
    for (const track of tracks) await putRecord(fixtures.collections[track], fixtures.ids[track], fixtures.applications[track]);
    await putRecord('staff_record', fixtures.ids.individual, fixtures.staff);
    const samplePdf = Buffer.from('%PDF-1.4\n%%EOF');
    for (const [name, evidenceId] of Object.entries(fixtures.evidenceIds)) {
      await putRecord('evidence_record', evidenceId, {
        id: evidenceId, ownerTrack: 'WHITE_BIRD', applicationId: fixtures.ids['white-bird'],
        requirementOrCriterionId: name === 'letter' ? 'WB01' : 'WB02', name: `${name}.pdf`, fileType: 'pdf',
        size: '1 KB', uploadedAt: firstSubmission, status: 'achieved', url: `/api/v2/portal/evidence/${evidenceId}`,
        base64Content: samplePdf.toString('base64'),
      });
    }
    assert.equal(await ensurePortalStateHydratedFromNeonDb(true), true);
    assert.ok(portalState.studentApplications[fixtures.ids.individual], 'initial hydration must load the submitted dossier');
    await listen();

    const beforeUpdates = await readCityApplicationCounts(db);
    let stagedOnAnotherDossier: Application | undefined;
    for (const track of tracks) {
      await t.test(`${track} keeps draft data private and publishes an idempotent version on the same dossier`, async () => {
        const id = fixtures.ids[track];
        const path = `/application-revisions/${track}/${id}`;
        const original = fixtures.applications[track];
        const initial = await expectOk(owner, path);
        assert.equal(initial.enabled, true);
        assert.equal(initial.eligible, true);
        assert.equal(initial.draft, null);
        assert.equal(initial.submittedRevision, 1);
        assert.ok([403, 404].includes((await call(other, path)).status));
        assert.ok([403, 404].includes((await call(officer, path)).status));
        assert.equal((await review(track, wrongOfficer, 1)).status, 403);

        const update = 'Nội dung đã sửa';
        const candidate = editApplication(track, original, update);
        if (stagedOnAnotherDossier) {
          replaceEvidence(track, candidate, [stagedOnAnotherDossier]);
          const forged = await call(owner, path, 'PUT', {
            application: candidate, expectedDraftVersion: 0, expectedSubmittedRevision: 1,
          });
          assert.ok([400, 403].includes(forged.status), JSON.stringify(forged.json));
          assert.equal((await expectOk(owner, path)).draft, null);
        }
        const replacement = await stageFile(track, samplePdf);
        replaceEvidence(track, candidate, [replacement]);
        stagedOnAnotherDossier = replacement;
        const editRequest = { application: candidate, expectedDraftVersion: 0, expectedSubmittedRevision: 1 };
        const draft = await expectOk(owner, path, 'PUT', editRequest);
        assert.equal(draft.version, 1);
        assert.equal(editedField(track, draft.application), update);
        assert.equal((await call(owner, path, 'PUT', editRequest)).status, 409);
        assert.equal(editedField(track, await readStaff(track)), editedField(track, original));
        assert.equal(editedField(track, (await expectOk(owner, path)).draft.application), update);

        if (track === 'white-bird') {
          assert.equal((await readStaff(track)).requirements.wb02.evidenceFiles[0].id, fixtures.evidenceIds.report);
          assert.equal((await call(owner, `/evidence/${fixtures.evidenceIds.report}`, 'DELETE')).status, 409);
        }

        const enabledList = process.env.APPLICATION_REVISIONS_ALLOWLIST;
        try {
          delete process.env.APPLICATION_REVISIONS_ALLOWLIST;
          const disabled = await expectOk(owner, path);
          assert.equal(disabled.enabled, false);
          assert.equal((await call(owner, path, 'PUT', editRequest)).status, 403);
          assert.equal(editedField(track, await readStaff(track)), editedField(track, original));
        } finally {
          if (enabledList !== undefined) process.env.APPLICATION_REVISIONS_ALLOWLIST = enabledList;
        }
        assert.equal((await expectOk(owner, path)).draft.version, 1);

        const request = { expectedDraftVersion: draft.version, expectedSubmittedRevision: 1, requestId: randomUUID() };
        const sent = await Promise.all([expectOk(owner, `${path}/submit`, 'POST', request), expectOk(owner, `${path}/submit`, 'POST', request)]);
        assert.deepEqual(sent.map(({ submittedRevision }) => submittedRevision), [2, 2]);
        assert.equal(editedField(track, sent[0].application), update);
        assert.equal(sent[0].application.submittedAt, original.submittedAt);
        assert.equal(sent[0].application.schoolReviewUnitId, unitId);
        assert.equal(sent[0].application.applicationId ?? sent[0].application.id, id);
        assert.equal(editedField(track, await readStaff(track)), update);
        assert.equal((await review(track, officer, 1)).status, 409, 'a reviewer on the first snapshot must refresh');
        assert.equal(evidenceOnApplication(track, await readStaff(track))[0]?.id, replacement.id);
        const file = await getFile(officer, replacement.id);
        assert.equal(file.status, 200);
        assert.deepEqual(Buffer.from(await file.arrayBuffer()), samplePdf);
        assert.ok([403, 404].includes((await getFile(other, replacement.id)).status));
        if (track === 'white-bird') {
          assert.equal((await getFile(officer, fixtures.evidenceIds.report)).status, 200);
        }

        const history = await db.$queryRaw`
          SELECT version, application, actor_user_id, request_id FROM application_revision_history
          WHERE track = ${track} AND application_id = ${id} ORDER BY version
        ` as Array<{ version: number; application: Application; actor_user_id: string; request_id: string | null }>;
        assert.deepEqual(history.map(({ version }) => version), [1, 2]);
        assert.equal(editedField(track, history[0].application), editedField(track, original));
        assert.equal(editedField(track, history[1].application), update);
        assert.equal(history[1].actor_user_id, owner.sub);
        assert.equal(history[1].request_id, request.requestId);
        if (track === 'individual') {
          const normalized = await db.individualApplication.findUnique({ where: { id: relationalIndividualId } });
          assert.equal(normalized?.submittedToSchoolAt?.toISOString(), firstSubmission);
          assert.equal(normalized?.schoolPreliminaryStatus, 'PENDING_SCHOOL_REVIEW');
          const declaration = await db.individualDeclarationItem.findFirst({
            where: { individualApplicationId: relationalIndividualId, criterionCode: 'ETHICS' },
          });
          assert.ok(declaration);
          assert.equal(declaration.title, update);
          const link = await db.applicationEvidenceLink.findFirst({
            where: { individualDeclarationItemId: declaration.id, evidenceObjectId: replacement.id, unlinkedAt: null },
          });
          assert.ok(link);
          await assert.rejects(legacyEvidence.unlink(link.id), { code: 'APPLICATION_REVISION_CONFLICT' });
          await assert.rejects(legacyEvidence.linkToIndividualDeclaration({
            evidenceObjectId: replacement.id, individualDeclarationItemId: declaration.id, linkedByUserId: owner.sub,
          }), { code: 'APPLICATION_REVISION_CONFLICT' });
        }
      });
    }

    await t.test('resubmitting does not add dossiers to the City counters', async () => {
      assert.deepEqual(await readCityApplicationCounts(db), beforeUpdates);
    });

    await t.test('disabled rollout still surfaces the published snapshot from a stale staff cache', async () => {
      const id = fixtures.ids.individual;
      function warmOldSnapshot() {
        portalState.studentApplications[id] = structuredClone(fixtures.applications.individual);
        portalState.individualStaffRecords = portalState.individualStaffRecords.map((record) =>
          record.applicationId === id ? structuredClone(fixtures.staff) : record);
      }
      const enabledList = process.env.APPLICATION_REVISIONS_ALLOWLIST;
      try {
        delete process.env.APPLICATION_REVISIONS_ALLOWLIST;
        warmOldSnapshot();
        assert.equal(editedField('individual', await readStaff('individual')), 'Nội dung đã sửa');
        warmOldSnapshot();
        const queue = await expectOk(officer, '/individual/applications') as Application[];
        const official = queue.find(({ applicationId }) => applicationId === id);
        assert.equal(official?.submittedRevision, 2);
        assert.equal(editedField('individual', official?.studentApplication), 'Nội dung đã sửa');
        assert.equal((await review('individual', officer, 1)).status, 409);
        const link = await db.applicationEvidenceLink.findFirst({
          where: { individualDeclarationItem: { individualApplicationId: relationalIndividualId }, unlinkedAt: null },
        });
        assert.ok(link);
        await assert.rejects(legacyEvidence.unlink(link.id), { code: 'APPLICATION_REVISION_CONFLICT' });
      } finally {
        if (enabledList !== undefined) process.env.APPLICATION_REVISIONS_ALLOWLIST = enabledList;
      }
    });

    await t.test('student can update SV5T during unit review and only changed judgments are invalidated', async () => {
      const track = 'individual';
      const id = fixtures.ids[track];
      const path = `/application-revisions/${track}/${id}`;
      const reviewUrl = `/individual/applications/${id}/review-workspace`;
      const current = await expectOk(owner, path);
      const label = 'Kê khai đạo đức sửa trong lúc sơ tuyển';
      const draft = await expectOk(owner, path, 'PUT', {
        application: editApplication(track, current.application, label),
        expectedDraftVersion: 0, expectedSubmittedRevision: 2,
      });
      assert.equal((await call(officer, reviewUrl, 'PUT', {
        expectedSubmittedRevision: 2, workflowStatus: 'unknown-state', workspaceState: {},
      })).status, 400);

      const request = await db.supplementRequest.create({ data: {
        track: 'INDIVIDUAL', stage: 'SCHOOL', individualApplicationId: relationalIndividualId,
        criterionOrReqCode: 'academic-gpa', requestReason: 'Bổ sung bảng điểm',
        requestedByUserId: officer.sub, requestedByNameSnapshot: 'Cán bộ kiểm thử', requestedByRole: 'SCHOOL_OFFICER',
      } });
      await db.individualApplication.update({
        where: { id: relationalIndividualId },
        data: { schoolPreliminaryStatus: 'SCHOOL_SUPPLEMENT_REQUESTED', openSupplementCount: 1 },
      });
      await db.schoolCriterionReviewJudgment.createMany({ data: ['ETHICS', 'ACADEMIC'].map((criterionCode) => ({
        individualApplicationId: relationalIndividualId, criterionCode, judgmentStatus: 'SUITABLE' as const,
        reviewerUserId: officer.sub, reviewerNameSnapshot: 'Cán bộ kiểm thử',
      })) });
      const portalRequest = {
        id: request.id, criterionId: 'academic', requirementId: 'academic-gpa', status: 'active',
        staffStatus: 'waiting_student', originatingReviewStage: 'SCHOOL', message: request.requestReason,
      };
      const rollout = process.env.UNIT_AMENDMENTS_ALLOWLIST;
      try {
        process.env.UNIT_AMENDMENTS_ALLOWLIST = `individual:${seasonId}:${unitId}`;
        await expectOk(officer, reviewUrl, 'PUT', {
          expectedSubmittedRevision: 2, workflowStatus: 'supplement_requested',
          schoolPreliminaryStatus: 'supplement_requested', studentSupplementCreated: portalRequest,
          workspaceState: {
            hasStartedReview: true, criterionCompletedMap: { ethics: true, academic: true },
            criterionConclusions: { ethics: { conclusion: 'pass' }, academic: { conclusion: 'pass' } },
            supplementRequests: [portalRequest],
          },
        });
      } finally {
        process.env.UNIT_AMENDMENTS_ALLOWLIST = rollout ?? '';
      }

      assert.equal((await expectOk(owner, path)).eligible, true);
      assert.equal(editedField(track, await readStaff(track)), 'Nội dung đã sửa');
      const sent = await expectOk(owner, `${path}/submit`, 'POST', {
        expectedDraftVersion: draft.version, expectedSubmittedRevision: 2, requestId: randomUUID(),
      });
      assert.equal(sent.submittedRevision, 3);
      assert.equal(sent.application.status, 'supplement_required');
      const view = await expectOk(officer, reviewUrl);
      assert.equal(editedField(track, view.studentApplication), label);
      assert.equal(view.record.criteriaReview.find(({ criterionId }: Application) => criterionId === 'ethics')?.status, 'not_reviewed');
      assert.equal(view.workspaceState.criterionCompletedMap.academic, true);
      assert.ok(!view.workspaceState.criterionCompletedMap.ethics);
      assert.ok(view.workspaceState.supplementRequests.some(({ id }: Application) => id === request.id));
      const normalized = await db.individualApplication.findUniqueOrThrow({ where: { id: relationalIndividualId } });
      assert.equal(normalized.submittedToSchoolAt?.toISOString(), firstSubmission);
      assert.equal(normalized.schoolPreliminaryStatus, 'SCHOOL_SUPPLEMENT_REQUESTED');
      assert.equal(normalized.openSupplementCount, 1);
      assert.equal((await db.supplementRequest.findUnique({ where: { id: request.id } }))?.status, 'OPEN');
      const judgments = await db.schoolCriterionReviewJudgment.findMany({
        where: { individualApplicationId: relationalIndividualId }, select: { criterionCode: true, judgmentStatus: true },
      }) as Array<{ criterionCode: string; judgmentStatus: string }>;
      assert.equal(judgments.find(({ criterionCode }) => criterionCode === 'ACADEMIC')?.judgmentStatus, 'SUITABLE');
      assert.ok(!judgments.some(({ criterionCode, judgmentStatus }) => criterionCode === 'ETHICS' && judgmentStatus === 'SUITABLE'));
      assert.equal((await review(track, officer, 2)).status, 409, 'a reviewer still looking at the prior dossier must reload');
    });

    await t.test('the T01 deadline and a terminal SV5T decision prevent publication without discarding a draft', async () => {
      const path = `/application-revisions/individual/${fixtures.ids.individual}`;
      const current = await expectOk(owner, path);
      const label = 'Nội dung chưa gửi khi hồ sơ được kết luận';
      const draft = await expectOk(owner, path, 'PUT', {
        application: editApplication('individual', current.application, label),
        expectedDraftVersion: 0, expectedSubmittedRevision: 3,
      });
      const submission = { expectedDraftVersion: draft.version, expectedSubmittedRevision: 3, requestId: randomUUID() };
      await db.awardSeason.update({ where: { id: seasonId }, data: { individualSubmissionEnd: new Date(now - 30_000) } });
      assert.equal((await call(owner, `${path}/submit`, 'POST', submission)).status, 409);
      assert.equal((await expectOk(owner, path)).eligible, false);
      assert.equal(editedField('individual', (await expectOk(owner, path)).draft.application), label);
      await db.awardSeason.update({ where: { id: seasonId }, data: { individualSubmissionEnd: closeTime } });
      await db.individualApplication.update({
        where: { id: relationalIndividualId },
        data: { schoolPreliminaryStatus: 'ELIGIBLE_FOR_CITY', schoolReviewedAt: new Date() },
      });
      assert.equal((await call(owner, `${path}/submit`, 'POST', submission)).status, 409);
      const locked = await expectOk(owner, path);
      assert.equal(locked.eligible, false);
      assert.equal(editedField('individual', locked.draft.application), label);
      assert.equal(editedField('individual', await readStaff('individual')), 'Kê khai đạo đức sửa trong lúc sơ tuyển');
      await db.individualApplication.update({
        where: { id: relationalIndividualId },
        data: { currentReviewStage: 'CITY_REVIEW', schoolPreliminaryStatus: 'FORWARDED_TO_CITY', schoolForwardedAt: new Date() },
      });
      assert.equal((await expectOk(owner, path)).eligible, false);
      assert.equal((await call(owner, `${path}/submit`, 'POST', submission)).status, 409);
    });

    await t.test('closing the season during edits keeps the saved draft separate after reopening the endpoint', async () => {
      const track = 'white-bird';
      const path = `/application-revisions/${track}/${fixtures.ids[track]}`;
      const current = await expectOk(owner, path);
      const draft = await expectOk(owner, path, 'PUT', {
        application: editApplication(track, current.application, 'Sửa trước khi hết hạn'),
        expectedDraftVersion: 0, expectedSubmittedRevision: 2,
      });
      await db.awardSeason.update({ where: { id: seasonId }, data: { collectiveSubmissionEnd: new Date(now - 30_000) } });
      const sent = await call(owner, `${path}/submit`, 'POST', {
        expectedDraftVersion: draft.version, expectedSubmittedRevision: 2, requestId: randomUUID(),
      });
      assert.ok([400, 409].includes(sent.status), JSON.stringify(sent.json));
      await stop();
      await dbManager.disconnect();
      await listen();
      const reopened = await expectOk(owner, path);
      assert.equal(reopened.eligible, false);
      assert.equal(editedField(track, reopened.draft.application), 'Sửa trước khi hết hạn');
      assert.equal(editedField(track, await readStaff(track)), 'Nội dung đã sửa');
      await db.awardSeason.update({ where: { id: seasonId }, data: { collectiveSubmissionEnd: closeTime } });
    });

    await t.test('updating a 9/1 report during review preserves another active supplement and clears only its former judgment', async () => {
      const track = 'white-bird';
      const id = fixtures.ids[track];
      const path = `/application-revisions/${track}/${id}`;
      const schoolPath = `/${track}/applications/${id}/school-review`;
      const before = await readStaff(track);
      const graded = await expectOk(officer, schoolPath, 'POST', {
        action: 'criterion', criterion: 'WB01', judgment: 'met', expectedVersion: before.schoolReview.version,
      });
      const gradedReport = await expectOk(officer, schoolPath, 'POST', {
        action: 'criterion', criterion: 'WB02', judgment: 'met', expectedVersion: graded.schoolReview.version,
      });
      const waiting = await expectOk(officer, schoolPath, 'POST', {
        action: 'request_supplement', criteria: ['WB03'], note: 'Đề nghị bổ sung', expectedVersion: gradedReport.schoolReview.version,
      });
      const current = await expectOk(owner, path);
      assert.equal(current.eligible, true);
      const label = 'Báo cáo WB02 cập nhật trong lúc xét';
      const draft = await expectOk(owner, path, 'PUT', {
        application: editApplication(track, current.application, label),
        expectedDraftVersion: current.draft?.version ?? 0, expectedSubmittedRevision: 2,
      });
      assert.equal(editedField(track, await readStaff(track)), 'Nội dung đã sửa');
      const receipt = await expectOk(owner, `${path}/submit`, 'POST', {
        expectedDraftVersion: draft.version, expectedSubmittedRevision: 2, requestId: randomUUID(),
      });
      assert.equal(receipt.submittedRevision, 3);
      const official = await readStaff(track);
      assert.equal(editedField(track, official), label);
      assert.equal(official.submittedAt, firstSubmission);
      assert.equal(official.schoolReview.submittedAt, firstSubmission);
      assert.equal(official.schoolReview.status, 'supplement_requested');
      assert.deepEqual(official.schoolReview.supplement, waiting.schoolReview.supplement);
      assert.equal(official.schoolReview.criteria.WB01.status, 'met');
      assert.equal(official.schoolReview.criteria.WB02, undefined);
      assert.ok(official.schoolReview.recheckCriteria.includes('WB02'));
      assert.equal((await call(officer, schoolPath, 'POST', {
        action: 'criterion', criterion: 'WB02', judgment: 'met', expectedVersion: waiting.schoolReview.version,
      })).status, 409);
    });

    await t.test('updating a collective roster during review invalidates the shared TT02 and TT03 judgments', async () => {
      const track = 'collective';
      const id = fixtures.ids[track];
      const path = `/application-revisions/${track}/${id}`;
      const schoolPath = `/${track}/applications/${id}/school-review`;
      let graded = await readStaff(track);
      for (const criterion of ['TT01', 'TT02', 'TT03']) {
        graded = await expectOk(officer, schoolPath, 'POST', {
          action: 'criterion', criterion, judgment: 'met', expectedVersion: graded.schoolReview.version,
        });
      }
      const current = await expectOk(owner, path);
      assert.equal(current.eligible, true);
      const candidate = structuredClone(current.application);
      candidate.requirements.tt02.totalMembers = 13;
      if (candidate.tt02) candidate.tt02.totalMembers = 13;
      const draft = await expectOk(owner, path, 'PUT', {
        application: candidate, expectedDraftVersion: 0, expectedSubmittedRevision: 2,
      });
      const next = { expectedDraftVersion: draft.version, expectedSubmittedRevision: 2, requestId: randomUUID() };
      const [publication, reviewer] = await Promise.all([
        call(owner, `${path}/submit`, 'POST', next),
        call(officer, schoolPath, 'POST', {
          action: 'criterion', criterion: 'TT02', judgment: 'met', expectedVersion: graded.schoolReview.version,
        }),
      ]);
      assert.equal(publication.status, 200, JSON.stringify(publication.json));
      assert.ok([200, 409].includes(reviewer.status), JSON.stringify(reviewer.json));
      const official = await readStaff(track);
      assert.equal((official.tt02 ?? official.requirements.tt02).totalMembers, 13);
      assert.equal(official.submittedAt, firstSubmission);
      assert.equal(official.schoolReview.criteria.TT01.status, 'met');
      assert.equal(official.schoolReview.criteria.TT02, undefined);
      assert.equal(official.schoolReview.criteria.TT03, undefined);
      assert.ok(official.schoolReview.recheckCriteria.includes('TT02'));
      assert.ok(official.schoolReview.recheckCriteria.includes('TT03'));
      assert.equal((await call(officer, schoolPath, 'POST', {
        action: 'criterion', criterion: 'TT03', judgment: 'met', expectedVersion: graded.schoolReview.version,
      })).status, 409);
    });

    await t.test('relational collective updates its existing row, counters, and authorization', async () => {
      const preparer = { ...owner, activeRole: 'COLLECTIVE_PREPARER' };
      await db.collectiveUnit.create({ data: {
        id: collectiveUnitId, code: collectiveUnitId, officialName: 'Chi hội kiểm thử',
        collectiveType: 'CHI_HOI', institutionId, schoolReviewUnitId: unitId, facultyOrParentName: 'Khoa thử',
      } });
      const grant = await db.collectivePreparerAuthorization.create({ data: {
        collectiveUnitId, seasonId, userId: owner.sub, positionTitle: 'Chi hội trưởng', isActive: true,
      } });
      await db.collectiveApplication.create({ data: {
        id: relationalCollectiveId, applicationCode: relationalCollectiveId, seasonId, collectiveUnitId,
        institutionId, schoolReviewUnitId: unitId, preparerUserId: owner.sub, collectiveNameSnapshot: 'Chi hội kiểm thử',
        collectiveTypeSnapshot: 'CHI_HOI', academicYear: '2025–2026', workflowStatus: 'SCHOOL_REVIEW',
        schoolReview: fixtures.pending, totalMembers: 12, participatingMembers: 9, recognizedMembers: 4,
      } });
      await db.collectiveRequirementRecord.createMany({
        data: ['TT01', 'TT02', 'TT03', 'TT04'].map((requirementCode) => ({
          collectiveApplicationId: relationalCollectiveId, requirementCode,
        })),
      });
      const path = `/application-revisions/collective/${relationalCollectiveId}`;
      const list = await expectOk(preparer, '/collective/applications') as Application[];
      assert.equal(list.filter(({ id }) => id === relationalCollectiveId).length, 1);
      const official = await expectOk(preparer, path);
      assert.equal(official.eligible, true);
      const evidence = await stageFile('collective', samplePdf, preparer, relationalCollectiveId);
      const application = {
        ...official.application,
        tt02: { ...official.application.tt02, totalMembers: 15 },
        tt01: { ...official.application.tt01, evidenceFiles: [evidence] },
      };
      const draft = await expectOk(preparer, path, 'PUT', {
        application, expectedDraftVersion: 0, expectedSubmittedRevision: 1,
      });
      const where = { id: relationalCollectiveId };
      assert.equal((await db.collectiveApplication.findUnique({ where }))?.totalMembers, 12);
      const receipt = await expectOk(preparer, `${path}/submit`, 'POST', {
        expectedDraftVersion: draft.version, expectedSubmittedRevision: 1, requestId: randomUUID(),
      });
      const published = await db.collectiveApplication.findUnique({ where });
      assert.equal(receipt.submittedRevision, 2);
      assert.equal(published?.totalMembers, 15);
      assert.equal(published?.preparerUserId, owner.sub);
      assert.equal(published?.schoolReviewUnitId, unitId);
      assert.equal(published?.totalEvidenceCount, 1);
      const requirement = await db.collectiveRequirementRecord.findFirst({
        where: { collectiveApplicationId: relationalCollectiveId, requirementCode: 'TT01' },
      });
      assert.ok(requirement);
      assert.equal(await db.applicationEvidenceLink.count({
        where: { collectiveRequirementId: requirement.id, evidenceObjectId: evidence.id, unlinkedAt: null },
      }), 1);
      assert.equal((await getFile(officer, evidence.id)).status, 200);
      assert.ok([403, 404].includes((await getFile(wrongOfficer, evidence.id)).status));
      assert.equal(await db.collectiveApplication.count({ where: { collectiveUnitId, seasonId } }), 1);
      const rollout = process.env.APPLICATION_REVISIONS_ALLOWLIST;
      try {
        process.env.APPLICATION_REVISIONS_ALLOWLIST = rollout?.split(';')
          .filter((entry) => !entry.startsWith('collective:')).join(';') ?? '';
        const listAfterDisable = await expectOk(preparer, '/collective/applications') as Application[];
        assert.equal(listAfterDisable.filter(({ id }) => id === relationalCollectiveId).length, 1);
        const detail = await expectOk(preparer, `/collective/applications/${relationalCollectiveId}`);
        assert.equal(detail.tt02.totalMembers, 15);
        assert.equal((await expectOk(preparer, path)).enabled, false);
        assert.ok([403, 404].includes((await call({ ...other, activeRole: 'COLLECTIVE_PREPARER' },
          `/collective/applications/${relationalCollectiveId}`)).status));
      } finally {
        if (rollout !== undefined) process.env.APPLICATION_REVISIONS_ALLOWLIST = rollout;
      }
      const supplement = { criteria: ['TT01'], note: 'Kiểm tra minh chứng', requestedAt: new Date().toISOString() };
      await db.collectiveApplication.update({
        where,
        data: { openSupplementCount: 1, schoolReview: {
          ...published?.schoolReview, status: 'supplement_requested', version: 3,
          criteria: { TT01: { status: 'met' }, TT02: { status: 'met' }, TT03: { status: 'met' } },
          supplement,
        } },
      });
      const afterStaffAction = await expectOk(preparer, `/collective/applications/${relationalCollectiveId}`);
      assert.equal(afterStaffAction.relationalProjection, true);
      assert.equal(afterStaffAction.schoolReview.status, 'supplement_requested');
      const afterStaffEligibility = await expectOk(preparer, path);
      assert.equal(afterStaffEligibility.eligible, true);
      const candidate = structuredClone(afterStaffEligibility.application);
      candidate.tt02.totalMembers = 18;
      const updatedDraft = await expectOk(preparer, path, 'PUT', {
        application: candidate, expectedDraftVersion: 0, expectedSubmittedRevision: 2,
      });
      const duringReview = await expectOk(preparer, `${path}/submit`, 'POST', {
        expectedDraftVersion: updatedDraft.version, expectedSubmittedRevision: 2, requestId: randomUUID(),
      });
      assert.equal(duringReview.submittedRevision, 3);
      const updated = await db.collectiveApplication.findUniqueOrThrow({ where });
      assert.equal(updated.totalMembers, 18);
      assert.equal(updated.openSupplementCount, 1);
      assert.equal(updated.schoolReview.submittedAt, firstSubmission);
      assert.equal(updated.schoolReview.status, 'supplement_requested');
      assert.deepEqual(updated.schoolReview.supplement, supplement);
      assert.deepEqual(updated.schoolReview.criteria, { TT01: { status: 'met' } });
      assert.deepEqual([...updated.schoolReview.recheckCriteria].sort(), ['TT02', 'TT03']);
      await db.collectiveApplication.update({
        where,
        data: { schoolReview: {
          ...updated.schoolReview, status: 'recommended', version: 5, concludedAt: new Date().toISOString(),
        } },
      });
      const concluded = await expectOk(preparer, path);
      assert.equal(concluded.eligible, false);
      assert.ok(concluded.reason);
      await db.collectivePreparerAuthorization.update({ where: { id: grant.id }, data: { isActive: false } });
      assert.ok([403, 404].includes((await call(preparer, path)).status));
    });
  } finally {
    await stop();
    await flushPortalStateToNeonDbNow();
    for (const id of [...Object.values(fixtures.ids), relationalCollectiveId]) {
      await db.$executeRaw`DELETE FROM application_revision_history WHERE application_id = ${id}`.catch(() => {});
      await db.$executeRaw`DELETE FROM application_revision_drafts WHERE application_id = ${id}`.catch(() => {});
      await db.$executeRaw`DELETE FROM portal_persistent_records WHERE record_key = ${id}`;
      await db.$executeRaw`DELETE FROM portal_persistent_records WHERE payload->>'applicationId' = ${id}`;
      await db.$executeRaw`DELETE FROM portal_persistent_records
        WHERE collection = 'revision_evidence' AND payload->'record'->>'applicationId' = ${id}`;
    }
    await db.auditLogEvent.deleteMany({ where: { actorUserId: { in: [owner.sub, officer.sub, other.sub] } } });
    await db.collectiveApplication.deleteMany({ where: { id: relationalCollectiveId } });
    await db.collectivePreparerAuthorization.deleteMany({ where: { seasonId } });
    await db.collectiveUnit.deleteMany({ where: { id: collectiveUnitId } });
    await db.individualApplication.deleteMany({ where: { applicantUserId: owner.sub } });
    await db.evidenceObject.deleteMany({ where: { ownerUserId: owner.sub } });
    await db.user.deleteMany({ where: { id: { in: [owner.sub, officer.sub, other.sub] } } });
    await db.awardSeason.deleteMany({ where: { id: seasonId } });
    delete portalState.studentApplications[fixtures.ids.individual];
    await dbManager.disconnect();
    resetEnvironmentCache();
  }
});
