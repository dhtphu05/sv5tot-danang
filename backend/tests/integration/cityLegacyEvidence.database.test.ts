import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { test } from 'node:test';
import express from 'express';
import jwt from 'jsonwebtoken';
import type { PresignedGetParams } from '../../src/shared/storage/r2StorageClient';

const runDatabaseTest = process.env.RUN_CITY_LEGACY_EVIDENCE_DB_TESTS === '1';
const legacyApplicationId = 'APP-2026-DN-00142';

test('City evidence preview verifies the owner and the exact published dossier reference for a legacy file', {
  skip: !runDatabaseTest,
  timeout: 25_000,
}, async (t) => {
  const database = new URL(process.env.DATABASE_URL!);
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(database.hostname));
  assert.match(database.pathname, /^\/sv5tot_(?:[a-z0-9]+_)*test_forwarding$/);

  process.env.NODE_ENV = 'development';
  process.env.BACKEND_DATABASE_MODE = 'online';
  process.env.DIRECT_URL = database.href;
  delete process.env.NODE_TEST_CONTEXT;
  delete process.env.npm_lifecycle_event;

  const { getEnvironment } = await import('../../src/config/environment');
  const { dbManager } = await import('../../src/shared/database/prismaClient');
  const { errorHandlerMiddleware } = await import('../../src/shared/errors/errorHandler');
  const { r2StorageClient } = await import('../../src/shared/storage/r2StorageClient');
  const { isNeonDbSyncEnabled } = await import('../../src/modules/domainPortal/domainPortal.dbSync');
  const { requirePortalAuthenticatedMiddleware } = await import('../../src/modules/domainPortal/domainPortal.state');
  const { registerCollectiveAndEvidencePortalRoutes } =
    await import('../../src/modules/domainPortal/domainPortal.collective.routes');

  assert.ok(isNeonDbSyncEnabled(), 'The portal must use the isolated online database');
  const db = await dbManager.getClient();
  const tag = randomUUID();
  const now = new Date();
  const seasonId = 'city-legacy-season-' + tag;
  const institutionId = 'city-legacy-inst-' + tag;
  const schoolUnitId = 'city-legacy-school-' + tag;
  const submittedCode = 'APP-2026-DN-city-legacy-submitted-' + tag;
  const draftCode = 'APP-2026-DN-city-legacy-draft-' + tag;
  const userIds = [tag + '-owner', tag + '-other'];
  const fileName = 'minh-chung.jpg';
  const testBucket = 'city-legacy-test';
  const fixtures = [
    { label: 'valid', ownerUserId: userIds[0], isFinalized: true },
    { label: 'missing-reference', ownerUserId: userIds[0], isFinalized: true },
    { label: 'malformed-reference', ownerUserId: userIds[0], isFinalized: true },
    { label: 'wrong-owner', ownerUserId: userIds[1], isFinalized: true },
    { label: 'pending', ownerUserId: userIds[0], isFinalized: false },
    { label: 'deleted', ownerUserId: userIds[0], isFinalized: true, deletedAt: now },
    { label: 'wrong-object', ownerUserId: userIds[0], isFinalized: true },
    { label: 'wrong-bucket', ownerUserId: userIds[0], isFinalized: true },
    { label: 'draft-only', ownerUserId: userIds[1], isFinalized: true },
  ].map((fixture) => ({
    ...fixture,
    id: 'ev-new-city-legacy-' + fixture.label + '-' + tag,
    remoteId: 'city-legacy-object-' + fixture.label + '-' + tag,
    key: 'city-legacy/' + tag + '/' + fixture.label,
  }));
  const objectIds = fixtures.map(({ remoteId }) => remoteId);
  const recordIds = [submittedCode, draftCode, ...fixtures.map(({ id }) => id)];
  const valid = fixtures[0]!;
  const link = 'https://storage.example.test/accredited-file';

  t.after(async () => {
    try {
      await db.$executeRaw`DELETE FROM portal_persistent_records
        WHERE collection IN ('student_application', 'evidence_record') AND record_key = ANY(${recordIds}::text[])`;
      await db.evidenceObject.deleteMany({ where: { id: { in: objectIds } } });
      await db.individualApplication.deleteMany({ where: { seasonId } });
      await db.awardSeason.deleteMany({ where: { id: seasonId } });
      await db.user.deleteMany({ where: { id: { in: userIds } } });
      await db.schoolReviewUnit.deleteMany({ where: { id: schoolUnitId } });
      await db.institution.deleteMany({ where: { id: institutionId } });
    } finally {
      await dbManager.disconnect();
    }
  });

  async function putRecord(collection: string, id: string, payload: object) {
    await db.$executeRaw`INSERT INTO portal_persistent_records (collection, record_key, payload)
      VALUES (${collection}, ${id}, ${JSON.stringify(payload)}::jsonb)`;
  }

  await db.institution.create({ data: {
    id: institutionId, code: institutionId, group: 'AFFILIATED_UNIVERSITY', officialName: 'Trường kiểm thử', shortName: 'QA',
  } });
  await db.schoolReviewUnit.create({ data: {
    id: schoolUnitId, code: schoolUnitId, institutionId, unitType: 'HSV_TRUONG', officialName: 'Đơn vị kiểm thử', shortName: 'QA',
  } });
  await db.awardSeason.create({ data: {
    id: seasonId, code: seasonId, name: 'Mùa kiểm thử', isActive: true,
    individualSubmissionStart: now, individualSubmissionEnd: now, schoolForwardingDeadline: now,
    collectiveSubmissionStart: now, collectiveSubmissionEnd: now,
  } });
  await db.user.createMany({ data: userIds.map((id) => ({
    id, email: id + '@example.test', fullName: 'Sinh viên kiểm thử', institutionId,
  })) });
  await db.individualApplication.createMany({ data: [submittedCode, draftCode].map((applicationCode, i) => ({
    applicationCode, seasonId, applicantUserId: userIds[i]!, institutionId, schoolReviewUnitId: schoolUnitId,
    facultyName: 'QA', className: 'QA', academicYear: '2025–2026', studentCodeSnapshot: tag + '-' + i,
    fullNameSnapshot: 'Sinh viên kiểm thử',
    ...(i === 0 ? {
      submittedToSchoolAt: now, currentReviewStage: 'SCHOOL_PRELIMINARY', schoolPreliminaryStatus: 'PENDING_SCHOOL_REVIEW',
    } as const : {}),
  })) });

  for (const fixture of fixtures) {
    await db.evidenceObject.create({ data: {
      id: fixture.remoteId, ownerUserId: fixture.ownerUserId, track: 'INDIVIDUAL',
      individualAppId: legacyApplicationId, originalFileName: fileName, mimeType: 'image/jpeg', extension: 'jpg',
      sizeBytes: BigInt(1024), sha256Checksum: 'test-checksum', bucketName: testBucket,
      objectKey: fixture.key, scanStatus: fixture.isFinalized ? 'CLEAN' : 'PENDING_UPLOAD',
      isFinalized: fixture.isFinalized, finalizedAt: fixture.isFinalized ? now : null, deletedAt: fixture.deletedAt,
    } });
    await putRecord('evidence_record', fixture.id, {
      id: fixture.id, ownerTrack: 'INDIVIDUAL', applicationId: legacyApplicationId,
      requirementOrCriterionId: 'ethics-score', name: fileName, fileType: 'jpg', size: '1 KB',
      uploadedAt: now.toISOString(), status: 'achieved', url: '/api/v2/portal/evidence/' + fixture.id,
      r2ObjectKey: fixture.label === 'wrong-object' ? valid.key : fixture.key,
      r2Bucket: fixture.label === 'wrong-bucket' ? 'different-bucket' : testBucket,
      remoteEvidenceId: fixture.remoteId,
    });
  }
  function dossier(applicationId: string, evidenceIds: (string | string[])[]) {
    return {
      applicationId,
      criteria: [{ id: 'ethics', groups: [], requirements: [{
        id: 'ethics-score',
        declarations: [{ id: 'qa-declaration', evidenceFiles: evidenceIds.map((id) => ({ id, name: fileName })) }],
      }] }],
      otherAchievements: [],
    };
  }
  await putRecord('student_application', submittedCode, {
    ...dossier(submittedCode, fixtures
      .filter(({ label }) => !['missing-reference', 'draft-only'].includes(label))
      .map(({ id, label }) => label === 'malformed-reference' ? [id] : id)),
    status: 'under_review', submittedAt: now.toISOString(),
  });
  await putRecord('student_application', draftCode, {
    ...dossier(draftCode, [fixtures.at(-1)!.id]),
    status: 'draft',
  });

  t.mock.method(r2StorageClient, 'isConfigured', () => true);
  t.mock.method(r2StorageClient, 'getBucketName', () => testBucket);
  const sign = t.mock.method(r2StorageClient, 'createPresignedGetUrl', async (input: PresignedGetParams) => ({
    viewUrl: input.objectKey === valid.key ? link : 'https://storage.example.test/other',
    cacheControl: 'private, no-store', expiresInSeconds: 60,
  }));
  const router = express.Router();
  router.use(requirePortalAuthenticatedMiddleware);
  registerCollectiveAndEvidencePortalRoutes(router);
  const app = express();
  app.use('/api/v2/portal', router);
  app.use(errorHandlerMiddleware);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));

  const { port } = server.address() as { port: number };
  function read(id: string, role?: string) {
    const token = role && jwt.sign({
      sub: 'city-legacy-officer-' + tag, activeRole: role, schoolReviewUnitId: schoolUnitId,
    }, getEnvironment().JWT_ACCESS_SECRET);
    return fetch('http://127.0.0.1:' + port + '/api/v2/portal/evidence/' + encodeURIComponent(id), {
      headers: token ? { Authorization: 'Bearer ' + token } : {},
    });
  }

  await t.test('school officers still see the exact file and guests are denied', async () => {
    assert.equal((await read(valid.id, 'SCHOOL_OFFICER')).status, 200);
    assert.equal((await read(valid.id)).status, 401);
  });
  await t.test('city officers receive a signed link for the identified file on the submitted dossier', async () => {
    const response = await read(valid.id, 'CITY_OFFICER');
    assert.equal(response.status, 200, await response.clone().text());
    assert.equal((await response.json() as { data: { viewUrl: string } }).data.viewUrl, link);
    assert.equal(sign.mock.calls.at(-1)?.arguments[0]?.objectKey, valid.key);
  });
  await t.test('city officers do not obtain links without an exact submitted reference and matching stored owner', async () => {
    const before = sign.mock.callCount();
    for (const fixture of fixtures.slice(1)) {
      const response = await read(fixture.id, 'CITY_OFFICER');
      assert.equal(response.status, 403, fixture.label + ': ' + await response.text());
    }
    assert.equal((await read(fileName, 'CITY_OFFICER')).status, 403);
    assert.equal(sign.mock.callCount(), before);
  });
  await t.test('city officers do not receive a new link from the fallback for an inactive season', async () => {
    await db.awardSeason.update({ where: { id: seasonId }, data: { isActive: false } });
    assert.equal((await read(valid.id, 'CITY_OFFICER')).status, 403);
  });
});
