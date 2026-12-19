import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createApp } from '../../src/app/createApp';
import { defaultPasswordHasher } from '../../src/modules/auth/passwordHasher';
import { PrismaIdentityRepository } from '../../src/modules/identity/prismaIdentity.repository';
import { dbManager } from '../../src/shared/database/prismaClient';

const path = '/api/v2/school-city-explanations';
const localPassword = randomUUID() + 'Aa!';
const programs = [
  { track: 'INDIVIDUAL', criterionCode: 'ETHICS' },
  { track: 'COLLECTIVE', criterionCode: 'TT01' },
  { track: 'WHITE_BIRD', criterionCode: 'WB02' },
] as const;

test('school and city staff resolve explanations without rewriting the forwarded dossier', {
  skip: process.env.RUN_SCHOOL_CITY_EXPLANATIONS_DB_TESTS !== '1',
}, async (t) => {
  const databaseUrl = new URL(process.env.DATABASE_URL ?? '');
  assert.equal(databaseUrl.hostname, '127.0.0.1');
  assert.match(databaseUrl.pathname, /^\/sv5t_school_explanations(?:_[a-z]+)?$/);
  const db = await dbManager.getClient();
  const tag = randomUUID();
  const seasonId = `season-${tag}`;
  const institutionId = `inst-${tag}`;
  const unitId = `unit-${tag}`;
  const otherUnitId = `other-unit-${tag}`;
  const ids = {
    INDIVIDUAL: `APP-${tag}`,
    COLLECTIVE: `COL-${tag}`,
    WHITE_BIRD: `GT91-${tag}`,
  };
  const before = new Date(Date.now() - 86_400_000);
  const opens = new Date(Date.now() - 60_000);
  const closes = new Date(Date.now() + 3_600_000);
  const earlierConfig = process.env.SCHOOL_CITY_EXPLANATIONS;
  const earlierPause = process.env.SCHOOL_CITY_EXPLANATIONS_PAUSED;

  await db.awardSeason.create({ data: {
    id: seasonId, code: seasonId, name: 'Mùa kiểm thử giải trình', isActive: true,
    individualSubmissionStart: before, individualSubmissionEnd: before,
    collectiveSubmissionStart: before, collectiveSubmissionEnd: before,
    schoolForwardingDeadline: closes,
  } });
  await db.institution.create({ data: {
    id: institutionId, code: institutionId, officialName: 'Trường kiểm thử', shortName: 'KT',
    group: 'AFFILIATED_UNIVERSITY',
  } });
  for (const id of [unitId, otherUnitId]) {
    await db.schoolReviewUnit.create({ data: {
      id, institutionId, code: id, officialName: 'Đơn vị kiểm thử', shortName: 'ĐV', unitType: 'HSV_TRUONG',
    } });
  }
  const identity = new PrismaIdentityRepository();
  const hash = await defaultPasswordHasher.hash(localPassword);
  const staff = await Promise.all([
    { key: 'city', roleCode: 'CITY_OFFICER' },
    { key: 'school', roleCode: 'SCHOOL_OFFICER', schoolReviewUnitId: unitId },
    { key: 'otherStaff', roleCode: 'SCHOOL_OFFICER', schoolReviewUnitId: unitId },
    { key: 'outside', roleCode: 'SCHOOL_OFFICER', schoolReviewUnitId: otherUnitId },
  ].map(({ key, roleCode, schoolReviewUnitId }) => identity.createStaffUser({
    email: `${tag}-${key}@example.test`, fullName: key, passwordHash: hash,
    roleCode: roleCode as 'CITY_OFFICER' | 'SCHOOL_OFFICER', schoolReviewUnitId,
    grantedByUserId: 'test',
  })));
  const student = await identity.createStudent({
    email: `${tag}-student@example.test`, fullName: 'Sinh viên kiểm thử', passwordHash: hash,
    studentCode: tag, institutionId,
  });
  await db.$executeRaw`CREATE TABLE IF NOT EXISTS portal_persistent_records (
    collection text NOT NULL, record_key text NOT NULL, payload jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT NOW(), PRIMARY KEY (collection, record_key)
  )`;

  const relationalId = 'TT-' + tag;
  const examplePdf = Buffer.from('%PDF-1.4 sample').toString('base64');
  for (const { track, criterionCode } of programs) {
    const id = ids[track];
    const selected = track === 'COLLECTIVE' ? [id, relationalId] : [id];
    const batch = await db.schoolForwardingBatch.create({ data: {
      seasonId, schoolReviewUnitId: unitId, track, status: 'FORWARDED', applicationCount: selected.length,
      selectedApplicationIds: selected, submittedAt: before,
    } });
    const evidenceFiles = ['a', 'b'].map(suffix => ({ id: id + suffix, name: 'Xác nhận.pdf' }));
    for (const file of evidenceFiles) {
      const content = {
        ...file, ownerTrack: track, applicationId: id, requirementOrCriterionId: criterionCode,
        fileType: 'pdf', base64Content: examplePdf,
      };
      await db.$executeRaw`INSERT INTO portal_persistent_records (collection, record_key, payload)
        VALUES ('evidence_record', ${file.id}, ${JSON.stringify(content)}::jsonb)`;
    }
    if (track === 'INDIVIDUAL') {
      await db.individualApplication.create({ data: {
        id, applicationCode: id, seasonId, institutionId, schoolReviewUnitId: unitId, applicantUserId: student.id,
        facultyName: 'Khoa', className: 'Lớp', academicYear: '2025–2026', studentCodeSnapshot: tag,
        fullNameSnapshot: student.fullName, currentReviewStage: 'CITY_REVIEW', cityWorkflowStatus: 'CITY_IN_REVIEW',
        schoolPreliminaryStatus: 'FORWARDED_TO_CITY', submittedToSchoolAt: before, schoolForwardedAt: before,
        forwardingBatchId: batch.id, totalEvidenceCount: 4,
      } });
      const payload = {
        id, studentCode: tag, submittedRevision: 1, schoolReviewUnitId: unitId, reviewStage: 'CITY',
        criteria: [{ id: 'ethics', groups: [{ requirements: [{ id: 'req', declarations: [
          { id: 'decl', value: 'Nội dung đã nộp', evidenceFiles },
        ] }] }] }],
      };
      await db.$executeRaw`INSERT INTO portal_persistent_records (collection, record_key, payload)
        VALUES ('student_application', ${id}, ${JSON.stringify(payload)}::jsonb)`;
    } else {
      const collection = track === 'COLLECTIVE' ? 'collective_application' : 'white_bird_application';
      const dossier = {
        id, institutionId, schoolReviewUnitId: unitId,
        status: track === 'COLLECTIVE' ? 'city_in_review' : 'under_review',
        submittedRevision: 3, category: 'TRUYEN_LUA',
        requirements: { [criterionCode.toLowerCase()]: { evidenceFiles, cityJudgment: 'approved' } },
        collectiveName: 'Tập thể mẫu', nomineeName: 'Cá nhân mẫu',
        schoolReview: { status: 'forwarded', seasonId, unitId, forwardingBatchId: batch.id },
      };
      await db.$executeRaw`INSERT INTO portal_persistent_records (collection, record_key, payload)
        VALUES (${collection}, ${id}, ${JSON.stringify(dossier)}::jsonb)`;
    }
  }

  const server = createApp().listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const address = server.address();
  assert(address && typeof address === 'object');
  const base = `http://127.0.0.1:${address.port}`;
  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (earlierConfig === undefined) delete process.env.SCHOOL_CITY_EXPLANATIONS;
    else process.env.SCHOOL_CITY_EXPLANATIONS = earlierConfig;
    if (earlierPause === undefined) delete process.env.SCHOOL_CITY_EXPLANATIONS_PAUSED;
    else process.env.SCHOOL_CITY_EXPLANATIONS_PAUSED = earlierPause;
    await db.$executeRaw`DELETE FROM portal_persistent_records WHERE collection = 'evidence_record'
      AND payload->>'applicationId' IN (${ids.INDIVIDUAL}, ${ids.COLLECTIVE}, ${ids.WHITE_BIRD})`;
    await db.$executeRaw`DELETE FROM portal_persistent_records WHERE record_key IN (${ids.INDIVIDUAL}, ${ids.COLLECTIVE}, ${ids.WHITE_BIRD})`;
    await db.$executeRaw`DELETE FROM "SchoolCityExplanation" WHERE "seasonId" = ${seasonId}`;
    await db.auditLogEvent.deleteMany({ where: { actorUserId: { in: staff.map(({ id }) => id) } } });
    await db.individualApplication.deleteMany({ where: { seasonId } });
    await db.collectiveApplication.deleteMany({ where: { seasonId } });
    await db.evidenceObject.deleteMany({ where: { ownerUserId: student.id } });
    await db.collectiveUnit.deleteMany({ where: { id: relationalId } });
    await db.schoolForwardingBatch.deleteMany({ where: { seasonId } });
    await db.user.deleteMany({ where: { id: { in: [...staff.map(({ id }) => id), student.id] } } });
    await db.schoolReviewUnit.deleteMany({ where: { id: { in: [unitId, otherUnitId] } } });
    await db.institution.delete({ where: { id: institutionId } });
    await db.awardSeason.delete({ where: { id: seasonId } });
  });

  async function login(email: string) {
    const res = await fetch(`${base}/api/v2/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: localPassword }),
    });
    const body = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    return body.data.tokens.accessToken as string;
  }
  const [city, school, otherStaff, outside, applicant] = await Promise.all([...staff, student].map(({ email }) => login(email)));
  async function request(token: string, suffix: string, body?: object) {
    const res = await fetch(`${base}${path}${suffix}`, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { ...(await res.json()), status: res.status, ok: res.ok };
  }

  const snapshot = async () => ({
    individual: await db.individualApplication.findUniqueOrThrow({ where: { id: ids.INDIVIDUAL } }),
    batches: await db.schoolForwardingBatch.findMany({ where: { seasonId }, orderBy: { id: 'asc' } }),
    portal: await db.$queryRaw`SELECT record_key, payload, updated_at FROM portal_persistent_records
      WHERE record_key IN (${ids.INDIVIDUAL}, ${ids.COLLECTIVE}, ${ids.WHITE_BIRD})
      OR payload->>'applicationId' IN (${ids.INDIVIDUAL}, ${ids.COLLECTIVE}, ${ids.WHITE_BIRD})
      ORDER BY record_key`,
  });
  const original = await snapshot();
  delete process.env.SCHOOL_CITY_EXPLANATIONS;
  delete process.env.SCHOOL_CITY_EXPLANATIONS_PAUSED;
  const options = programs.map(({ track }) => ({
    seasonId, track, unitIds: [unitId], opensAt: opens.toISOString(), closesAt: closes.toISOString(),
  }));
  const enable = () => { process.env.SCHOOL_CITY_EXPLANATIONS = JSON.stringify(options); };

  for (const { track, criterionCode } of programs) {
    const applicationId = ids[track];
    const queue = `?track=${track}&seasonId=${seasonId}`;
    const suffix = queue + '&applicationId=' + applicationId;
    const payload = {
      track, applicationId, criterionCode, evidenceId: applicationId + 'a',
      ...(track === 'INDIVIDUAL' ? { requirementId: 'req', declarationId: 'decl' } : {}),
      forwardingBatchId: original.batches.find((batch: { track: string }) => batch.track === track)!.id,
      submittedRevision: track === 'INDIVIDUAL' ? 1 : 3,
      question: 'Đề nghị làm rõ nội dung theo quy chế.', requestId: randomUUID(),
    };
    delete process.env.SCHOOL_CITY_EXPLANATIONS;
    assert.equal((await request(city, '', payload)).ok, false);
    enable();
    const detail = await request(city, suffix);
    assert.equal(detail.data?.capabilities?.canRequest, true, JSON.stringify(detail));
    assert.equal(detail.data.capabilities.forwardingBatchId, payload.forwardingBatchId);
    assert.equal(detail.data.capabilities.submittedRevision, payload.submittedRevision);
    assert.equal((await request(school, '', payload)).ok, false);
    assert.equal((await request(applicant, suffix)).status, 403);
    for (const mismatch of [
      { evidenceId: 'unknown' }, { applicationId: 'unforwarded' }, { submittedRevision: 8 },
      { forwardingBatchId: 'elsewhere' }, { question: '  ' }, { file: 'unexpected' },
    ]) {
      const bad = await request(city, '', { ...payload, ...mismatch });
      assert.ok(bad.status >= 400 && bad.status < 500, JSON.stringify(bad));
    }

    const [opened, retry] = await Promise.all([request(city, '', payload), request(city, '', payload)]);
    assert.equal(opened.success, true, JSON.stringify(opened));
    const { id } = opened.data;
    assert.equal(retry.data?.id, id, JSON.stringify(retry));
    assert.equal((await request(city, '', { ...payload, requestId: randomUUID() })).status, 409);
    const questionB = { ...payload, evidenceId: applicationId + 'b', requestId: randomUUID() };
    const second = await request(city, '', questionB);
    assert.equal(second.success, true, JSON.stringify(second));
    assert.notEqual(second.data.id, id);
    assert.equal(second.data.fileName, opened.data.fileName);
    for (const actor of [school, city]) {
      const list = await request(actor, queue);
      assert.equal(list.data?.items.length, 2, JSON.stringify(list));
      assert.equal(list.data.items[0].question, undefined);
    }
    assert.equal((await request(outside, suffix)).data?.items?.length ?? 0, 0);
    assert.equal((await request(outside, queue)).data?.items?.length ?? 0, 0);
    assert.equal((await request(school, suffix)).data.items[0].status, 'REQUESTED');
    const originalFile = '/' + id + '/evidence';
    for (const actor of [city, school]) {
      const file = await request(actor, originalFile);
      assert.equal(file.data?.base64Content, examplePdf, JSON.stringify(file));
    }
    for (const actor of [outside, applicant]) {
      const file = await request(actor, originalFile);
      assert.ok([403, 404].includes(file.status));
      assert.equal(file.data?.base64Content, undefined);
    }
    const send = '/' + id + '/response';
    const response = { text: 'Đối chiếu với bản gốc.', requestId: randomUUID() };
    for (const actor of [city, outside, applicant]) assert.equal((await request(actor, send, response)).ok, false);
    for (const wrong of [{ text: '  ' }, { attachedEvidenceIds: ['invalid'] }, { url: 'invalid' }, { text: 'x'.repeat(5001) }]) {
      assert.equal((await request(school, send, { ...response, ...wrong })).status, 400);
    }
    process.env.SCHOOL_CITY_EXPLANATIONS_PAUSED = 'true';
    assert.equal((await request(school, send, response)).ok, false);
    assert.equal((await request(school, suffix)).data.items[0].canRespond, false);
    delete process.env.SCHOOL_CITY_EXPLANATIONS_PAUSED;
    const otherResponse = { text: 'Cán bộ thứ hai.', requestId: randomUUID() };
    const writes = await Promise.all([request(school, send, response), request(otherStaff, send, otherResponse)]);
    assert.deepEqual(writes.map(result => result.status).sort(), [200, 409]);
    const [actor, answer] = writes[0].ok ? [school, response] : [otherStaff, otherResponse];
    assert.equal((await request(actor, send, answer)).data?.id, id);
    const cityView = await request(city, suffix);
    const received = cityView.data.items.find((item: { id: string }) => item.id === id);
    assert.equal(received.responseText, answer.text);
    assert.equal(received.canResolve, true);
    assert.equal(cityView.data.capabilities.canAdvance, false);
    const resolution = { note: 'Đã xem xét nội dung giải trình.', requestId: randomUUID() };
    assert.equal((await request(school, '/' + id + '/resolve', resolution)).ok, false);
    for (let n = 0; n < 2; n++) {
      const done = await request(city, '/' + id + '/resolve', resolution);
      assert.equal(done.data?.status, 'RESOLVED', JSON.stringify(done));
    }

    await db.schoolCityExplanation.update({ where: { id: second.data.id }, data: { closesAt: new Date(Date.now() - 1000) } });
    assert.equal((await request(school, '/' + second.data.id + '/response', { ...response, requestId: randomUUID() })).status, 409);
    const expired = (await request(city, suffix)).data;
    assert.equal(expired.items.find((i: { id: string }) => i.id === second.data.id).status, 'EXPIRED');
    assert.equal(expired.capabilities.canAdvance, false);
    const closure = await request(city, '/' + second.data.id + '/resolve', { ...resolution, requestId: randomUUID() });
    assert.equal(closure.data?.status, 'RESOLVED', JSON.stringify(closure));
    assert.equal((await request(city, suffix)).data.capabilities.canAdvance, true);
    assert.equal(await db.auditLogEvent.count({ where: { entityId: id, entityType: 'SchoolCityExplanation' } }), 3);
    assert.deepEqual(await snapshot(), original);
  }

  // The same forwarded batch can contain both portal and relational collectives.
  const batch = original.batches.find((row: { track: string }) => row.track === 'COLLECTIVE')!;
  await db.collectiveUnit.create({ data: {
    id: relationalId, code: relationalId, officialName: 'Chi hội mẫu', collectiveType: 'CHI_HOI',
    schoolReviewUnitId: unitId, institutionId, facultyOrParentName: 'Khoa mẫu',
  } });
  const group = await db.collectiveApplication.create({ data: {
    id: relationalId, applicationCode: 'CODE-' + tag, seasonId, institutionId, schoolReviewUnitId: unitId,
    collectiveUnitId: relationalId, preparerUserId: student.id, collectiveNameSnapshot: 'Chi hội mẫu',
    collectiveTypeSnapshot: 'CHI_HOI', academicYear: '2025–2026', workflowStatus: 'CITY_IN_REVIEW',
    forwardingBatchId: batch.id, submittedToCityAt: before, totalMembers: 20, recognizedMembers: 8,
  } });
  const criterion = await db.collectiveRequirementRecord.create({ data: {
    collectiveApplicationId: group.id, requirementCode: 'TT03', selfStatus: 'READY',
  } });
  const file = await db.evidenceObject.create({ data: {
    track: 'COLLECTIVE', ownerUserId: student.id, collectiveAppId: group.id, originalFileName: 'TT03.pdf',
    extension: 'pdf', mimeType: 'application/pdf', sizeBytes: 100, sha256Checksum: tag, bucketName: 'test',
    objectKey: tag, isFinalized: true, scanStatus: 'CLEAN',
  } });
  const link = await db.applicationEvidenceLink.create({ data: {
    collectiveRequirementId: criterion.id, evidenceObjectId: file.id, linkedByUserId: student.id,
  } });
  const ask = {
    track: 'COLLECTIVE', applicationId: group.id, forwardingBatchId: batch.id, submittedRevision: 1,
    criterionCode: 'TT03', evidenceId: file.id, requestId: randomUUID(), question: 'Đề nghị làm rõ tỷ lệ theo danh sách.',
  };
  assert.equal((await request(city, '', { ...ask, criterionCode: 'TT02' })).ok, false);
  const asked = await request(city, '', ask);
  assert.equal(asked.data?.status, 'REQUESTED', JSON.stringify(asked));
  const detailPrefix = '?track=COLLECTIVE&applicationId=';
  assert.equal((await request(city, detailPrefix + group.id)).data.capabilities.canAdvance, false);
  assert.equal((await request(city, detailPrefix + ids.COLLECTIVE)).data.capabilities.canAdvance, true);
  const reply = { text: 'Có 8 thành viên đạt trên tổng số 20.', requestId: randomUUID() };
  assert.equal((await request(school, '/' + asked.data.id + '/response', reply)).data.status, 'RESPONDED');
  const done = { note: 'Đã đối chiếu.', requestId: randomUUID() };
  assert.equal((await request(city, '/' + asked.data.id + '/resolve', done)).data.status, 'RESOLVED');
  assert.equal((await request(city, detailPrefix + group.id)).data.capabilities.canAdvance, true);
  assert.deepEqual(await db.collectiveApplication.findUnique({ where: { id: group.id } }), group);
  assert.deepEqual(await db.collectiveRequirementRecord.findUnique({ where: { id: criterion.id } }), criterion);
  assert.deepEqual(await db.applicationEvidenceLink.findUnique({ where: { id: link.id } }), link);
  assert.deepEqual(await snapshot(), original);

  const schoolId = staff[1].id;
  await db.userRoleAssignment.updateMany({ where: { userId: schoolId }, data: { isActive: false } });
  const revoked = await request(school, '?track=INDIVIDUAL&seasonId=' + seasonId);
  assert.ok([401, 403].includes(revoked.status));
  assert.equal(revoked.data?.items, undefined);
});
