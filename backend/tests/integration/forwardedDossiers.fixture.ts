import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { TestContext } from 'node:test';
import { createApp } from '../../src/app/createApp';
import { defaultPasswordHasher } from '../../src/modules/auth/passwordHasher';
import { PrismaIdentityRepository } from '../../src/modules/identity/prismaIdentity.repository';
import { dbManager } from '../../src/shared/database/prismaClient';

const localPassword = randomUUID() + 'Aa!';
export const programs = [
  { track: 'INDIVIDUAL', criterionCode: 'ETHICS' },
  { track: 'COLLECTIVE', criterionCode: 'TT01' },
  { track: 'WHITE_BIRD', criterionCode: 'WB02' },
] as const;

export async function forwardedDossiers(t: TestContext, path: string) {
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
  return {
    db, base, tag, seasonId, unitId, institutionId, ids, before, opens, closes, examplePdf, relationalId,
    city, school, otherStaff, outside, applicant, request, staff, student, snapshot, original,
  };
}
