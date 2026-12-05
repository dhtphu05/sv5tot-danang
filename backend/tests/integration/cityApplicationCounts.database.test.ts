import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PrismaClient } from '@prisma/client';
import { readCityApplicationCounts } from '../../src/modules/cityWorkflow/prismaCityApplicationCounts';

const testDatabaseUrl = process.env.CITY_APPLICATION_COUNTS_TEST_DATABASE_URL;

test('counts dossiers from every season once across their relational and Portal records', {
  skip: !testDatabaseUrl,
}, async () => {
  assert.ok(testDatabaseUrl);
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(new URL(testDatabaseUrl).hostname));
  const prisma = new PrismaClient({ datasources: { db: { url: testDatabaseUrl } } });
  try {
    await prisma.$transaction(async (transaction) => {
      const db = transaction as Pick<PrismaClient, '$executeRaw' | '$queryRaw'>;
      await db.$executeRaw`CREATE TEMP TABLE "IndividualApplication" (
        id text, "applicationCode" text, "seasonId" text, "submittedToSchoolAt" timestamp,
        "currentReviewStage" text, "schoolPreliminaryStatus" text
      )`;
      await db.$executeRaw`CREATE TEMP TABLE "CollectiveApplication" (
        id text, "applicationCode" text, "seasonId" text, "workflowStatus" text, "submittedToCityAt" timestamp
      )`;
      await db.$executeRaw`INSERT INTO "IndividualApplication" VALUES
        ('individual-id', 'individual-code', 'active', NULL, 'STUDENT_DRAFT', 'NOT_SUBMITTED'),
        ('relational', 'relational-code', 'active', NOW(), 'SCHOOL_PRELIMINARY', 'PENDING_SCHOOL_REVIEW'),
        ('old-id', 'old-code', 'closed', NOW(), 'SCHOOL_PRELIMINARY', 'PENDING_SCHOOL_REVIEW'),
        ('mock-id', 'APP-2026-DN-102220999', 'active', NULL, 'STUDENT_DRAFT', 'NOT_SUBMITTED')`;
      await db.$executeRaw`INSERT INTO "CollectiveApplication" VALUES
        ('collective-id', 'collective-code', 'active', 'SCHOOL_REVIEW', NULL)`;

      const zero = { created: 0, draft: 0, submitted: 0 };
      assert.deepEqual(await readCityApplicationCounts(db), {
        individual: { created: 3, draft: 1, submitted: 2 },
        collective: { created: 1, draft: 0, submitted: 1 },
        whiteBird: zero,
      });

      await db.$executeRaw`CREATE TEMP TABLE portal_persistent_records (
        collection text, record_key text, payload jsonb
      )`;
      await db.$executeRaw`INSERT INTO portal_persistent_records VALUES
        ('student_application', 'individual-code', '{"status":"under_review","season":"Năm học 2025–2026"}'),
        ('student_application', 'portal-draft', '{"status":"draft","season":"Năm học 2025 – 2026"}'),
        ('student_application', 'old-code', '{"status":"under_review","season":"Năm học 2024–2025"}'),
        ('student_application', 'APP-2026-DN-102220999', '{"status":"draft"}'),
        ('collective_application', 'collective-code', '{"status":"draft","academicYear":"2025–2026"}'),
        ('collective_application', 'portal-collective', '{"status":"draft","academicYear":"2025–2026"}'),
        ('white_bird_application', 'award-draft', '{"status":"draft","academicYear":"2025–2026"}'),
        ('white_bird_application', 'award-submitted', '{"status":"school_review","schoolReview":{"seasonId":"active"}}'),
        ('white_bird_application', 'old-award', '{"status":"draft","academicYear":"2025–2026","schoolReview":{"seasonId":"closed"}}'),
        ('staff_record', 'irrelevant', '{"status":"under_review"}')`;
      assert.deepEqual(await readCityApplicationCounts(db), {
        individual: { created: 4, draft: 1, submitted: 3 },
        collective: { created: 2, draft: 1, submitted: 1 },
        whiteBird: { created: 3, draft: 2, submitted: 1 },
      });

      await db.$executeRaw`INSERT INTO portal_persistent_records VALUES
        ('student_application', 'legacy-draft', '{"status":"editing","schoolPreliminaryStatus":"school_not_submitted"}'),
        ('student_application', 'legacy-submitted', '{"status":"submitted","schoolPreliminaryStatus":"school_not_submitted"}'),
        ('student_application', 'legacy-school-review', '{"status":"draft","schoolPreliminaryStatus":"pending_intake"}'),
        ('student_application', 'legacy-timestamp', '{"status":"editing","schoolPreliminaryStatus":"school_not_submitted","submittedAt":"2026-10-01"}')`;
      assert.deepEqual((await readCityApplicationCounts(db)).individual, { created: 8, draft: 2, submitted: 6 });

      await db.$executeRaw`TRUNCATE "IndividualApplication", "CollectiveApplication", portal_persistent_records`;
      assert.deepEqual(await readCityApplicationCounts(db), { individual: zero, collective: zero, whiteBird: zero });
    });
  } finally {
    await prisma.$disconnect();
  }
});
