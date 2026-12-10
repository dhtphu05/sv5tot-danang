import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import jwt from 'jsonwebtoken';

const databaseUrl = process.env.SV5T_DRAFT_RELOAD_TEST_DATABASE_URL;
const seasonId = 'season-2025-2026';
const institutionId = 'inst-dut';
const unitId = 'unit-udn';
const originalValue = 'Kê khai đã lưu';
const declarationId = 'reload-entry';

type Role = 'STUDENT' | 'SCHOOL_OFFICER' | 'CITY_OFFICER' | 'CITY_COMMITTEE';
type Application = Record<string, any>;
type Actor = { sub: string; activeRole: Role; email: string; schoolReviewUnitId?: string };

function configureTestRuntime(url: string, directory: string) {
  const settings = {
    NODE_ENV: 'development',
    BACKEND_DATABASE_MODE: 'online',
    DATABASE_URL: url,
    DIRECT_URL: url,
    RESEND_MODE: 'mock',
    TMPDIR: directory,
    APPLICATION_REVISIONS_ALLOWLIST: `individual:${seasonId}:${unitId}`,
    UNIT_AMENDMENTS_ALLOWLIST: '',
  };
  const cleared = [
    'NODE_TEST_CONTEXT', 'npm_lifecycle_event', 'R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID',
    'R2_SECRET_ACCESS_KEY', 'R2_ENDPOINT', 'OPENAI_API_KEY',
  ];
  const saved = new Map([...Object.keys(settings), ...cleared].map((key) => [key, process.env[key]]));
  for (const key of cleared) delete process.env[key];
  Object.assign(process.env, settings);
  return () => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}

function entry(application: Application) {
  const criterion = application.criteria.find((item: Application) => item.id === 'ethics');
  const requirements = criterion.groups?.length
    ? criterion.groups.flatMap((group: Application) => group.requirements)
    : criterion.requirements;
  return requirements.flatMap((requirement: Application) => requirement.declarations)
    .find((item: Application) => item?.id === declarationId);
}

test('only explicit SV5T submission changes the first-submission state and reviewers read the latest official revision', {
  skip: !databaseUrl,
  timeout: 45_000,
}, async (t) => {
  assert.ok(databaseUrl);
  const target = new URL(databaseUrl);
  assert.ok(['127.0.0.1', '[::1]', 'localhost'].includes(target.hostname));
  assert.equal(target.search, '');
  assert.match(target.pathname, /^\/sv5tot_(?:unit_amendments|draft_reload)_test(?:[_-][a-z0-9]+)*$/);

  const directory = await mkdtemp(join(tmpdir(), 'sv5tot-draft-reload-'));
  const restoreEnvironment = configureTestRuntime(databaseUrl, directory);
  const suffix = randomUUID();
  const studentCode = 'RQ' + suffix.slice(0, 8).toUpperCase();
  const appId = 'APP-2026-DN-' + studentCode;
  const normalizedId = 'individual-' + suffix;
  const previousStudentCode = 'HQ' + suffix.slice(0, 8).toUpperCase();
  const previousCode = 'HS-RELOAD-' + previousStudentCode;
  const previousAppId = 'APP-2026-DN-' + previousStudentCode;
  const previousNormalizedId = 'individual-existing-' + suffix;
  const supplementEvidenceId = 'supplement-evidence-' + suffix;
  const stubActor = (name: string, activeRole: Role, schoolReviewUnitId?: string): Actor => ({
    sub: name + '-' + suffix, activeRole, schoolReviewUnitId, email: name + '-' + suffix + '@example.test',
  });
  const student = stubActor('reload-student', 'STUDENT');
  const officer = stubActor('reload-officer', 'SCHOOL_OFFICER', unitId);
  const wrongStudent = stubActor('reload-other-student', 'STUDENT');
  const previousStudent = stubActor('reload-existing-student', 'STUDENT');
  const wrongOfficer = stubActor('reload-outside', 'SCHOOL_OFFICER', 'unit-dtu');
  const city = stubActor('reload-city', 'CITY_OFFICER');
  const committee = stubActor('reload-committee', 'CITY_COMMITTEE');
  const studentPath = `/individual/applications/${appId}/student-view`;
  const detailPath = `/individual/applications/${appId}`;
  const revisionPath = `/application-revisions/individual/${appId}`;

  const { getEnvironment, resetEnvironmentCache } = await import('../../src/config/environment');
  const { dbManager } = await import('../../src/shared/database/prismaClient');
  const { createApp } = await import('../../src/app/createApp');
  const { portalState } = await import('../../src/modules/domainPortal/domainPortal.state');
  const { ensurePortalStateHydratedFromNeonDb, flushPortalStateToNeonDbNow } =
    await import('../../src/modules/domainPortal/domainPortal.dbSync');
  resetEnvironmentCache();
  const db = await dbManager.getClient();
  let server: Server | undefined;
  let origin: string;
  const existingSeason = await db.awardSeason.findUnique({ where: { id: seasonId } });

  async function call(actor: Actor, path: string, method = 'GET', body?: object) {
    const endpoint = path.startsWith('/api/v2/') ? path : '/api/v2/portal' + path;
    const response = await fetch(origin + endpoint, {
      method,
      headers: {
        Authorization: `Bearer ${jwt.sign({ ...actor, roles: [actor.activeRole] }, getEnvironment().JWT_ACCESS_SECRET)}`,
        'Content-Type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, json: await response.json() as Application };
  }

  async function ok(actor: Actor, path: string, method = 'GET', body?: object) {
    const response = await call(actor, path, method, body);
    assert.equal(response.status, 200, `${method} ${path}: ${JSON.stringify(response.json)}`);
    return response.json.data;
  }

  function stored() {
    return db.individualApplication.findUniqueOrThrow({ where: { id: normalizedId }, include: { declarations: true } });
  }

  async function forgetDossierInMemory() {
    delete portalState.studentApplications[appId];
    portalState.individualStaffRecords = portalState.individualStaffRecords.filter((record) => record.applicationId !== appId);
    assert.equal(await ensurePortalStateHydratedFromNeonDb(true), true);
  }

  try {
    const opens = new Date(Date.now() - 86_400_000);
    const closes = new Date(Date.now() + 86_400_000);
    const windows = {
      isActive: true, individualSubmissionStart: opens, individualSubmissionEnd: closes,
      collectiveSubmissionStart: opens, collectiveSubmissionEnd: closes,
      schoolReviewStartAt: opens, schoolReviewEndAt: closes, schoolForwardingDeadline: closes,
    };
    await db.awardSeason.upsert({
      where: { id: seasonId }, update: windows, create: { id: seasonId, code: '2025-2026', name: 'Mùa kiểm thử', ...windows },
    });
    await db.institution.upsert({
      where: { id: institutionId }, update: {},
      create: { id: institutionId, code: 'DUT', officialName: 'Đại học Bách khoa', shortName: 'DUT', group: 'AFFILIATED_UNIVERSITY' },
    });
    await db.schoolReviewUnit.upsert({
      where: { id: unitId }, update: {},
      create: { id: unitId, code: 'UDN', officialName: 'Đại học Đà Nẵng', shortName: 'UDN', unitType: 'HSV_TRUONG', institutionId },
    });
    await db.user.create({ data: {
      id: student.sub, email: student.email, fullName: 'Sinh viên kiểm thử tải lại', studentCode,
      institutionId, passwordHash: randomUUID(), status: 'ACTIVE',
    } });
    await db.user.create({ data: {
      id: officer.sub, email: officer.email, fullName: 'Cán bộ kiểm thử', institutionId,
      passwordHash: randomUUID(), status: 'ACTIVE',
    } });
    await db.userRoleAssignment.create({ data: {
      userId: officer.sub, roleCode: 'SCHOOL_OFFICER', schoolReviewUnitId: unitId, isActive: true,
    } });
    await db.individualApplication.create({ data: {
      id: normalizedId, applicationCode: appId, seasonId, applicantUserId: student.sub,
      institutionId, schoolReviewUnitId: unitId, studentCodeSnapshot: studentCode,
      fullNameSnapshot: 'Sinh viên kiểm thử tải lại', facultyName: 'Khoa kiểm thử', className: 'TEST',
      academicYear: '2025–2026', currentReviewStage: 'STUDENT_DRAFT', schoolPreliminaryStatus: 'NOT_SUBMITTED',
      declaredCriteriaCount: 1, criterionSubmissions: {
        create: {
          criterionCode: 'ETHICS', selfStatus: 'DECLARED', declarationCount: 1, declarations: {
            create: {
              individualApplicationId: normalizedId, criterionCode: 'ETHICS', requirementCode: 'ethics-score',
              title: originalValue, structuredAttributes: { originalDeclarationId: declarationId, value: originalValue },
            },
          },
        },
      },
    } });
    assert.equal(await ensurePortalStateHydratedFromNeonDb(true), true);
    server = createApp().listen(0, '127.0.0.1');
    await once(server, 'listening');
    origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

    await t.test('a relational-only draft with saved declarations stays editable and out of the review queues', async () => {
      const view = await ok(student, studentPath);
      assert.equal(entry(view).value, originalValue);
      assert.equal(await db.$queryRaw`SELECT record_key FROM portal_persistent_records WHERE record_key = ${appId}`
        .then((records) => (records as unknown[]).length), 0);
      assert.equal(view.status, 'draft');
      assert.equal(view.schoolPreliminaryStatus, 'school_not_submitted');
      assert.ok(!view.submittedAt && !view.submittedToSchoolAt);

      const queues = ['/individual/applications', '/school-review/applications'];
      for (const queue of queues) {
        const records = await ok(officer, queue);
        assert.ok(!records.some((record: Application) => record.applicationId === appId), queue);
      }
      assert.equal((await call(officer, detailPath)).status, 404);
      assert.equal((await call(officer, `${detailPath}/review-workspace`)).status, 404);
      assert.equal((await call(city, detailPath)).status, 404);

      // A stale autosave can contain cached status/receipt fields. The draft route has no authority to submit it.
      const saved = await ok(student, studentPath, 'PUT', { application: {
        ...view, status: 'under_review', schoolPreliminaryStatus: 'pending_intake',
        submittedAt: new Date().toISOString(), submittedToSchoolAt: new Date().toISOString(),
      }, isUserMutation: true });
      assert.equal(saved.status, 'draft');
      assert.ok(!saved.submittedAt && !saved.submittedToSchoolAt);
      await flushPortalStateToNeonDbNow();
      const normalized = await stored();
      assert.equal(normalized.currentReviewStage, 'STUDENT_DRAFT');
      assert.equal(normalized.schoolPreliminaryStatus, 'NOT_SUBMITTED');
      assert.equal(normalized.submittedToSchoolAt, null);
      assert.equal(normalized.declarations[0].title, originalValue);
      await forgetDossierInMemory();
      assert.equal((await ok(student, studentPath)).status, 'draft');
    });

    let firstSubmission!: Date;
    await t.test('the student submit action durably writes the first timestamp before acknowledging overlapping retries', async () => {
      const draft = await ok(student, studentPath);
      assert.equal((await call(wrongStudent, `${detailPath}/submit`, 'POST', { application: draft })).status, 403);
      assert.equal((await stored()).submittedToSchoolAt, null);
      const requests = await Promise.all([
        ok(student, `${detailPath}/submit`, 'POST', { application: draft }),
        ok(student, `${detailPath}/submit`, 'POST', { application: draft }),
      ]);
      const normalized = await stored();
      assert.ok(normalized.submittedToSchoolAt instanceof Date);
      firstSubmission = normalized.submittedToSchoolAt;
      assert.equal(normalized.currentReviewStage, 'SCHOOL_PRELIMINARY');
      assert.equal(normalized.schoolPreliminaryStatus, 'PENDING_SCHOOL_REVIEW');
      assert.equal(normalized.declarations[0].title, originalValue);
      for (const official of requests) {
        assert.equal(official.status, 'under_review');
        assert.equal(new Date(official.submittedToSchoolAt).getTime(), firstSubmission.getTime());
      }
      assert.equal(portalState.auditLogs.filter((log) => log.applicationId === appId && log.action === 'SUBMIT_TO_SCHOOL_REVIEW').length, 1);
      const installStaleDraft = () => {
        portalState.studentApplications[appId] = structuredClone(draft);
        portalState.individualStaffRecords = portalState.individualStaffRecords.filter((record) => record.applicationId !== appId);
      };
      installStaleDraft();
      const queued = (await ok(officer, '/school-review/applications')).filter((record: Application) => record.applicationId === appId);
      assert.equal(queued.length, 1);
      assert.equal(entry(queued[0].studentApplication).value, originalValue);
      assert.equal(new Date(queued[0].studentApplication.submittedToSchoolAt).getTime(), firstSubmission.getTime());

      installStaleDraft();
      const details = await ok(officer, detailPath);
      assert.equal(details.studentApplication.status, 'under_review');
      assert.equal(entry(details.studentApplication).value, originalValue);
      assert.equal((await call(wrongOfficer, detailPath)).status, 403);
    });

    await t.test('student updates and an officer amendment reach the unit, city and committee without exposing a private draft', async () => {
      for (const expected of [1, 2]) {
        const context = await ok(student, revisionPath);
        assert.equal(context.eligible, true, JSON.stringify(context));
        assert.equal(context.submittedRevision, expected);
        const official = await ok(student, studentPath);
        const candidate = structuredClone(official);
        entry(candidate).value = `Phiên bản ${expected + 1}`;
        const draft = await ok(student, revisionPath, 'PUT', {
          application: candidate, expectedDraftVersion: 0, expectedSubmittedRevision: expected,
        });
        assert.equal(entry((await ok(officer, detailPath)).studentApplication).value, entry(official).value);
        const published = await ok(student, `${revisionPath}/submit`, 'POST', {
          expectedSubmittedRevision: expected, expectedDraftVersion: draft.version, requestId: randomUUID(),
        });
        assert.equal(published.submittedRevision, expected + 1);
        assert.equal(entry((await ok(officer, detailPath)).studentApplication).value, entry(candidate).value);
        assert.equal((await stored()).declarations[0].title, entry(candidate).value);
        assert.equal((await stored()).submittedToSchoolAt?.getTime(), firstSubmission.getTime());
      }
      const official = await ok(student, studentPath);
      const stale = structuredClone(official);
      stale.submittedRevision = 2;
      entry(stale).value = 'Nội dung bổ sung cũ';
      const staleSupplement = await call(student, `${detailPath}/supplement`, 'POST', {
        updatedApplication: stale, requestId: 'old-request',
      });
      assert.equal(staleSupplement.status, 409);
      assert.equal(entry((await ok(officer, detailPath)).studentApplication).value, 'Phiên bản 3');

      const amendedValue = 'Kê khai do đơn vị bổ sung';
      process.env.UNIT_AMENDMENTS_ALLOWLIST = `individual:${seasonId}:${unitId}`;
      const amendmentPath = `/unit-amendments/individual/${appId}`;
      const context = await ok(officer, amendmentPath);
      assert.equal(context.eligible, true, JSON.stringify(context));
      assert.equal(context.submittedRevision, 3);
      const amendment = structuredClone(context.application);
      entry(amendment).value = amendedValue;
      const receipt = await ok(officer, amendmentPath, 'POST', {
        application: amendment, expectedSubmittedRevision: 3, expectedReviewVersion: context.reviewVersion,
        closeRequestIds: [], reason: 'Đối chiếu bản kê khai đã nộp của sinh viên', requestId: randomUUID(),
      });
      assert.equal(receipt.submittedRevision, 4);
      assert.equal(entry(await ok(student, studentPath)).value, amendedValue);
      assert.equal((await ok(student, revisionPath)).eligible, true);
      assert.equal((await stored()).submittedToSchoolAt?.getTime(), firstSubmission.getTime());

      const preview = await ok(city, detailPath);
      assert.equal(preview.cityReviewReadOnly, true);
      assert.equal(entry(preview.studentApplication).value, amendedValue);
      assert.equal((await call(city, `${detailPath}/review-workspace`, 'PUT', {
        expectedSubmittedRevision: 4, workspaceState: {},
      })).status, 403, 'City review stays read-only until the unit forwards the dossier');
      const staleJudgment = await call(officer, `/school-review/applications/${appId}/criteria`, 'POST',
        { expectedSubmittedRevision: 3, criterionId: 'ethics', status: 'reviewed' });
      assert.equal(staleJudgment.status, 409);
      for (const criterionId of ['ethics', 'academic', 'physical', 'volunteer', 'integration']) {
        await ok(officer, `/school-review/applications/${appId}/criteria`, 'POST',
          { expectedSubmittedRevision: 4, criterionId, status: 'reviewed' });
      }
      await ok(officer, `/school-review/applications/${appId}/complete`, 'POST',
        { expectedSubmittedRevision: 4, recommendation: 'recommended' });
      assert.equal((await ok(student, revisionPath)).eligible, false);
      const previousApplication = structuredClone(portalState.studentApplications[appId]);
      const previousStaff = structuredClone(portalState.individualStaffRecords.find((record) => record.applicationId === appId));
      assert.equal(previousApplication.reviewStage, 'SCHOOL');
      assert.ok(previousStaff);
      await ok(officer, `/school-review/applications/${appId}/forward`, 'POST', { expectedSubmittedRevision: 4 });
      await flushPortalStateToNeonDbNow();
      const installStaleSchoolSnapshot = () => {
        portalState.studentApplications[appId] = structuredClone(previousApplication);
        portalState.individualStaffRecords = [
          ...portalState.individualStaffRecords.filter((record) => record.applicationId !== appId),
          structuredClone(previousStaff),
        ];
      };
      installStaleSchoolSnapshot();
      await flushPortalStateToNeonDbNow();
      const afterStaleFlush = await db.$queryRaw`
        SELECT collection,
          CASE WHEN collection = 'student_application' THEN payload->>'reviewStage'
               ELSE payload->>'currentReviewStage' END AS stage
        FROM portal_persistent_records WHERE record_key = ${appId}
        AND collection IN ('student_application', 'staff_record')
      ` as Array<{ stage: string }>;
      assert.equal(afterStaleFlush.length, 2);
      assert.ok(afterStaleFlush.every(({ stage }) => stage === 'CITY'));
      assert.equal((await stored()).currentReviewStage, 'CITY_REVIEW');

      for (const actor of [officer, city, committee]) {
        // Each read simulates an instance that cached the same edition before the stage transition.
        installStaleSchoolSnapshot();
        const detail = await ok(actor, detailPath);
        assert.equal(detail.currentReviewStage, 'CITY');
        assert.equal(detail.studentApplication.submittedRevision, 4);
        assert.equal(entry(detail.studentApplication).value, amendedValue);
        const { application } = await ok(actor, `/api/v2/individual-applications/${normalizedId}`);
        assert.equal(application.currentReviewStage, 'CITY_REVIEW');
        assert.equal(application.declarations[0].title, amendedValue);
      }
      await forgetDossierInMemory();
      assert.equal(entry((await ok(city, detailPath)).studentApplication).value, amendedValue);
      const normalized = await stored();
      assert.equal(normalized.currentReviewStage, 'CITY_REVIEW');
      assert.equal(normalized.declarations[0].title, amendedValue);
      assert.equal(normalized.submittedToSchoolAt?.getTime(), firstSubmission.getTime());
    });

    await t.test('legacy draft sync and submit leave an already submitted differently coded dossier intact', async () => {
      const earlierSubmission = new Date(Date.now() - 3_600_000);
      await db.user.create({ data: {
        id: previousStudent.sub, email: previousStudent.email, fullName: 'Sinh viên hồ sơ đã nộp',
        studentCode: previousStudentCode, institutionId, passwordHash: randomUUID(), status: 'ACTIVE',
      } });
      await db.individualApplication.create({ data: {
        id: previousNormalizedId, applicationCode: previousCode, seasonId, applicantUserId: previousStudent.sub,
        institutionId, schoolReviewUnitId: unitId, studentCodeSnapshot: previousStudentCode,
        fullNameSnapshot: 'Sinh viên hồ sơ đã nộp', facultyName: 'Khoa đã lưu', className: 'TEST',
        academicYear: '2025–2026', currentReviewStage: 'SCHOOL_PRELIMINARY',
        schoolPreliminaryStatus: 'PENDING_SCHOOL_REVIEW', submittedToSchoolAt: earlierSubmission,
      } });

      const candidate = {
        applicationId: previousAppId, status: 'draft', criteria: [], otherAchievements: [],
        student: { studentId: previousStudentCode, fullName: 'Tên nháp', email: previousStudent.email },
      };
      const autosave = await call(previousStudent, `/individual/applications/${previousAppId}/student-view`, 'PUT',
        { application: candidate, isUserMutation: true });
      assert.ok([200, 409].includes(autosave.status), JSON.stringify(autosave.json));
      await flushPortalStateToNeonDbNow();
      const rejected = await call(previousStudent, `/individual/applications/${previousAppId}/submit`, 'POST',
        { application: candidate });
      assert.equal(rejected.status, 409, JSON.stringify(rejected.json));
      const preserved = await db.individualApplication.findUniqueOrThrow({ where: { id: previousNormalizedId } });
      assert.equal(preserved.applicationCode, previousCode);
      assert.equal(preserved.fullNameSnapshot, 'Sinh viên hồ sơ đã nộp');
      assert.equal(preserved.submittedToSchoolAt?.getTime(), earlierSubmission.getTime());
      assert.equal(await db.individualApplication.count({ where: { applicantUserId: previousStudent.sub } }), 1);
    });

    const supplementPath = `/individual/applications/${previousCode}`;
    const supplementIds = ['first', 'last'].map((part) => `supplement-${part}-${suffix}`);
    const originalDeclarations = [
      { id: 'first-supplement-entry', value: 'Kê khai đầu', evidenceFiles: [] },
      { id: 'last-supplement-entry', value: 'Kê khai cuối', evidenceFiles: [] },
    ];
    const supplementEvidence = {
      id: supplementEvidenceId, name: 'Minh chứng bổ sung.pdf', fileType: 'pdf', size: '1 KB',
    };

    async function seedSupplementDossier(includeStaleAlias: boolean) {
      const requestedAt = new Date();
      await flushPortalStateToNeonDbNow();
      await db.supplementRequest.deleteMany({ where: { individualApplicationId: previousNormalizedId } });
      await db.individualApplication.update({ where: { id: previousNormalizedId }, data: {
        schoolPreliminaryStatus: 'SCHOOL_SUPPLEMENT_REQUESTED', openSupplementCount: 2,
      } });
      const requests = supplementIds.map((id, i) => ({
        id, criterionId: 'ethics', criterionName: 'Đạo đức tốt', requirementId: 'ethics-score',
        declarationId: originalDeclarations[i].id, scopeLevel: 'declaration',
        requestedAt: requestedAt.toISOString(), originatingReviewStage: 'SCHOOL',
        status: 'active', staffStatus: 'waiting_student', message: `Bổ sung mục ${i + 1}`,
      }));
      await db.supplementRequest.createMany({ data: requests.map((request) => ({
        id: request.id, track: 'INDIVIDUAL', stage: 'SCHOOL', individualApplicationId: previousNormalizedId,
        criterionOrReqCode: 'ethics-score', scopeType: 'DECLARATION_ITEM',
        targetDeclarationId: `${previousNormalizedId}__${request.declarationId}`,
        requestReason: request.message, requestedAt,
        requestedByUserId: officer.sub, requestedByNameSnapshot: 'Cán bộ kiểm thử', requestedByRole: 'SCHOOL_OFFICER',
      })) });
      // Legacy workspace entries for the same request may use a Portal-generated ID.
      const workspaceRequests = includeStaleAlias
        ? [...requests, { ...requests[1], id: `portal-alias-${suffix}` }]
        : requests;
      const submittedAt = (await db.individualApplication.findUniqueOrThrow({
        where: { id: previousNormalizedId }, select: { submittedToSchoolAt: true },
      })).submittedToSchoolAt?.toISOString();
      const application = {
        applicationId: previousCode, status: 'supplement_required', reviewStage: 'SCHOOL',
        submittedAt, submittedToSchoolAt: submittedAt, submittedRevision: 1,
        schoolPreliminaryStatus: 'supplement_requested', schoolReviewUnitId: unitId,
        student: { studentId: previousStudentCode, email: previousStudent.email, fullName: 'Sinh viên bổ sung' },
        criteria: [{ id: 'ethics', requirements: [{ id: 'ethics-score', declarations: originalDeclarations }] }],
        otherAchievements: [], supplementRequests: requests,
      };
      const staff = {
        applicationId: previousCode, studentApplication: application, workflowStatus: 'supplement_requested',
        currentReviewStage: 'SCHOOL', schoolPreliminaryStatus: 'supplement_requested',
        schoolReviewUnitId: unitId, submittedToSchoolAt: submittedAt,
        supplementSummary: { requestCount: 2, activeStatus: 'waiting_student', latestRequest: requests[0] },
        workspaceState: { supplementRequests: workspaceRequests },
      };
      for (const [collection, payload] of [['student_application', application], ['staff_record', staff]]) {
        await db.$executeRaw`
          INSERT INTO portal_persistent_records (collection, record_key, payload)
          VALUES (${collection}, ${previousCode}, ${JSON.stringify(payload)}::jsonb)
          ON CONFLICT (collection, record_key) DO UPDATE SET payload = EXCLUDED.payload
        `;
      }
      delete portalState.studentApplications[previousCode];
      portalState.individualStaffRecords = portalState.individualStaffRecords.filter((record) => record.applicationId !== previousCode);
      assert.equal(await ensurePortalStateHydratedFromNeonDb(true), true);
    }

    await db.evidenceObject.create({ data: {
      id: supplementEvidenceId, ownerUserId: previousStudent.sub, track: 'INDIVIDUAL',
      individualAppId: previousNormalizedId, originalFileName: supplementEvidence.name,
      mimeType: 'application/pdf', extension: 'pdf', sizeBytes: 1024, sha256Checksum: '0'.repeat(64),
      bucketName: 'local-test', objectKey: supplementEvidenceId, scanStatus: 'CLEAN', isFinalized: true,
    } });

    for (const protectedByAmendments of [false, true]) {
      await t.test(`the last SV5T supplement updates both views with unit amendments ${protectedByAmendments ? 'on' : 'off'}`, async () => {
        process.env.UNIT_AMENDMENTS_ALLOWLIST = protectedByAmendments ? `individual:${seasonId}:${unitId}` : '';
        await seedSupplementDossier(protectedByAmendments);

        const submit = async (i: number) => {
          const application = await ok(previousStudent, `${supplementPath}/student-view`);
          const declaration = application.criteria[0].requirements[0].declarations[i];
          declaration.value = `Kê khai bổ sung ${i + 1}`;
          if (i === 1) declaration.evidenceFiles = [supplementEvidence];
          return ok(previousStudent, `${supplementPath}/supplement`, 'POST', {
            requestId: supplementIds[i], updatedApplication: application, expectedSubmittedRevision: 1,
            isFullyCompleted: false, explanation: 'Bổ sung minh chứng và nội dung đã kê khai',
          });
        };

        const first = await submit(0);
        assert.equal(first.workflowStatus, 'supplement_requested');
        assert.equal(first.schoolPreliminaryStatus, 'supplement_requested');
        assert.equal(first.studentApplication.status, 'supplement_required');
        assert.equal(await db.supplementRequest.count({
          where: { individualApplicationId: previousNormalizedId, status: 'OPEN' },
        }), 1);
        const last = await submit(1);
        assert.equal(last.workflowStatus, 'supplement_returned');
        assert.equal(last.schoolPreliminaryStatus, 'supplement_returned');
        assert.equal(last.studentApplication.status, 'supplement_sent');
        const staleReview = await call(officer, `${supplementPath}/review-workspace`, 'PUT', {
          workspaceState: first.workspaceState,
          workflowStatus: 'supplement_requested',
          schoolPreliminaryStatus: 'supplement_requested',
          expectedSubmittedRevision: 1,
        });
        assert.equal(staleReview.status, 409, JSON.stringify(staleReview.json));
        assert.equal(staleReview.json.code, 'SUPPLEMENT_STATE_CHANGED');
        const normalized = await db.individualApplication.findUniqueOrThrow({
          where: { id: previousNormalizedId }, include: { supplementRequests: { include: { responses: true } } },
        });
        assert.equal(normalized.openSupplementCount, 0);
        assert.equal(normalized.schoolPreliminaryStatus, 'SCHOOL_SUPPLEMENT_RESUBMITTED');
        assert.ok(normalized.supplementRequests.every((request: { status: string; responses: unknown[] }) =>
          request.status === 'RESUBMITTED' && request.responses.length === 1));

        const studentView = await ok(previousStudent, `${supplementPath}/student-view`);
        assert.equal(studentView.status, 'supplement_sent');
        const unitQueue = await ok(officer, '/school-review/applications');
        assert.equal(unitQueue.find((record: Application) => record.applicationId === previousCode)?.schoolPreliminaryStatus,
          'supplement_returned');
        const unitView = await ok(officer, supplementPath);
        assert.equal(unitView.workflowStatus, 'supplement_returned');
        assert.ok(unitView.workspaceState.supplementRequests.every((request: Application) => request.staffStatus !== 'waiting_student'));
        const declarations = unitView.studentApplication.criteria[0].requirements[0].declarations;
        assert.deepEqual(declarations.map((declaration: Application) => declaration.value), ['Kê khai bổ sung 1', 'Kê khai bổ sung 2']);
        assert.equal(declarations[1].evidenceFiles[0].id, supplementEvidenceId);
        assert.ok(await db.applicationEvidenceLink.findFirst({
          where: { evidenceObjectId: supplementEvidenceId, unlinkedAt: null,
            individualDeclarationItem: { individualApplicationId: previousNormalizedId } },
        }));
      });
    }

    await t.test('the migration corrects a stale waiting status only after the last confirmed response', async () => {
      await seedSupplementDossier(true);
      const migration = await readFile(new URL(
        '../../prisma/migrations/20261210020000_reconcile_individual_supplement_returns/migration.sql',
        import.meta.url,
      ), 'utf8');
      const recordResponse = async (requestId: string, openSupplementCount: number) => {
        await db.supplementRequest.update({ where: { id: requestId }, data: {
          status: 'RESUBMITTED', responses: { create: {
            responderUserId: previousStudent.sub, responderNameSnapshot: 'Sinh viên bổ sung',
            explanationNote: 'Đã gửi bổ sung', attachedEvidenceIds: [],
          } },
        } });
        return db.individualApplication.update({
          where: { id: previousNormalizedId }, data: { openSupplementCount },
        });
      };
      const partial = await recordResponse(supplementIds[0], 1);
      await db.$executeRawUnsafe(migration);
      const waiting = await db.individualApplication.findUniqueOrThrow({ where: { id: previousNormalizedId } });
      assert.equal(waiting.version, partial.version);
      assert.equal(waiting.schoolPreliminaryStatus, 'SCHOOL_SUPPLEMENT_REQUESTED');
      assert.equal(waiting.openSupplementCount, 1);

      await recordResponse(supplementIds[1], 0);
      await db.$executeRaw`
        UPDATE portal_persistent_records
        SET payload = jsonb_set(payload, '{criteria,0,requirements,0,declarations,1,value}', to_jsonb('Nội dung bổ sung mới nhất'::text))
        WHERE collection = 'student_application' AND record_key = ${previousCode}
      `;
      const studentView = await ok(previousStudent, `${supplementPath}/student-view`);
      assert.equal(studentView.status, 'supplement_sent');
      assert.equal(studentView.schoolPreliminaryStatus, 'supplement_returned');
      assert.ok(studentView.supplementRequests.every((request: Application) =>
        request.staffStatus === 'student_returned' && request.responses.length === 1));

      await db.$executeRawUnsafe(migration);
      const returned = await db.individualApplication.findUniqueOrThrow({ where: { id: previousNormalizedId } });
      assert.equal(returned.schoolPreliminaryStatus, 'SCHOOL_SUPPLEMENT_RESUBMITTED');
      assert.equal(returned.openSupplementCount, 0);
      const unitQueue = await ok(officer, '/school-review/applications');
      assert.equal(unitQueue.find((record: Application) => record.applicationId === previousCode)?.schoolPreliminaryStatus,
        'supplement_returned');
      const unitView = await ok(officer, supplementPath);
      assert.equal(unitView.workflowStatus, 'supplement_returned');
      assert.ok(unitView.workspaceState.supplementRequests.every((request: Application) => request.staffStatus !== 'waiting_student'));
      assert.equal(unitView.studentApplication.status, 'supplement_sent');
      assert.equal(unitView.studentApplication.criteria[0].requirements[0].declarations[1].value, 'Nội dung bổ sung mới nhất');

      await db.$executeRawUnsafe(migration);
      const replayed = await db.individualApplication.findUniqueOrThrow({ where: { id: previousNormalizedId } });
      assert.equal(replayed.version, returned.version);
    });
  } finally {
    if (server) {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
    await flushPortalStateToNeonDbNow();
    await db.$executeRaw`DELETE FROM application_revision_drafts WHERE application_id = ${appId}`;
    await db.$executeRaw`DELETE FROM application_revision_history WHERE application_id = ${appId}`;
    await db.$executeRaw`DELETE FROM portal_persistent_records WHERE record_key IN (${appId}, ${previousAppId}, ${previousCode})`;
    await db.individualApplication.deleteMany({ where: { id: { in: [normalizedId, previousNormalizedId] } } });
    await db.evidenceObject.deleteMany({ where: { id: supplementEvidenceId } });
    await db.userRoleAssignment.deleteMany({ where: { userId: officer.sub } });
    await db.user.deleteMany({ where: { id: { in: [student.sub, previousStudent.sub, officer.sub] } } });
    if (existingSeason) {
      const { isActive, individualSubmissionStart, individualSubmissionEnd, collectiveSubmissionStart,
        collectiveSubmissionEnd, schoolReviewStartAt, schoolReviewEndAt, schoolForwardingDeadline } = existingSeason;
      await db.awardSeason.update({ where: { id: seasonId }, data: {
        isActive, individualSubmissionStart, individualSubmissionEnd, collectiveSubmissionStart,
        collectiveSubmissionEnd, schoolReviewStartAt, schoolReviewEndAt, schoolForwardingDeadline,
      } });
    } else {
      await db.awardSeason.delete({ where: { id: seasonId } });
    }
    await dbManager.disconnect();
    restoreEnvironment();
    resetEnvironmentCache();
    await rm(directory, { recursive: true, force: true });
  }
});
