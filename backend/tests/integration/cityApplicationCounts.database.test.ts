import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PrismaClient } from '@prisma/client';
import { readCityApplicationCounts } from '../../src/modules/cityWorkflow/prismaCityApplicationCounts';

const testDatabaseUrl = process.env.CITY_APPLICATION_COUNTS_TEST_DATABASE_URL;

test('counts dossiers by review unit from every season once across relational and Portal records', {
  skip: !testDatabaseUrl,
}, async () => {
  assert.ok(testDatabaseUrl);
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(new URL(testDatabaseUrl).hostname));
  const prisma = new PrismaClient({ datasources: { db: { url: testDatabaseUrl } } });
  try {
    await prisma.$transaction(async (transaction) => {
      const db = transaction as Pick<PrismaClient, '$executeRaw' | '$queryRaw'>;
      await db.$executeRaw`CREATE TEMP TABLE "SchoolReviewUnit" (
        id text PRIMARY KEY, "institutionId" text, "officialName" text, "isActive" boolean
      )`;
      await db.$executeRaw`INSERT INTO "SchoolReviewUnit" VALUES
        ('unit-udn', 'inst-dut', 'Đại học Đà Nẵng', TRUE),
        ('unit-dut', 'inst-dut', 'Đơn vị ĐH Bách khoa cũ', FALSE),
        ('unit-dtu', 'inst-dtu', 'Đại học Duy Tân', TRUE),
        ('unit-old', 'inst-old', 'Đơn vị cũ', FALSE),
        ('unit-zero', 'inst-custom', 'Đơn vị mới', TRUE),
        ('unit-old-empty', 'inst-old-empty', 'Đơn vị cũ không còn hồ sơ', FALSE)`;
      await db.$executeRaw`CREATE TEMP TABLE "IndividualApplication" (
        id text, "applicationCode" text, "seasonId" text, "submittedToSchoolAt" timestamp,
        "currentReviewStage" text, "schoolPreliminaryStatus" text, "schoolReviewUnitId" text
      )`;
      await db.$executeRaw`CREATE TEMP TABLE "CollectiveApplication" (
        id text, "applicationCode" text, "seasonId" text, "workflowStatus" text,
        "submittedToCityAt" timestamp, "schoolReviewUnitId" text
      )`;
      await db.$executeRaw`INSERT INTO "IndividualApplication" VALUES
        ('individual-id', 'individual-code', 'active', NULL, 'STUDENT_DRAFT', 'NOT_SUBMITTED', 'unit-dut'),
        ('relational', 'relational-code', 'active', NOW(), 'SCHOOL_PRELIMINARY', 'PENDING_SCHOOL_REVIEW', 'unit-dtu'),
        ('old-id', 'old-code', 'closed', NOW(), 'SCHOOL_PRELIMINARY', 'PENDING_SCHOOL_REVIEW', 'unit-old'),
        ('mock-id', 'APP-2026-DN-102220999', 'active', NULL, 'STUDENT_DRAFT', 'NOT_SUBMITTED', 'unit-zero')`;
      await db.$executeRaw`INSERT INTO "CollectiveApplication" VALUES
        ('collective-id', 'collective-code', 'active', 'SCHOOL_REVIEW', NULL, 'unit-udn')`;

      const zero = { created: 0, draft: 0, submitted: 0 };
      const draftOne = { created: 1, draft: 1, submitted: 0 };
      const submittedOne = { created: 1, draft: 0, submitted: 1 };
      const emptyUnit = { individual: zero, collective: zero, whiteBird: zero };
      const relationalOnly = await readCityApplicationCounts(db);
      assert.deepEqual(relationalOnly.individual, { created: 3, draft: 1, submitted: 2 });
      assert.deepEqual(relationalOnly.byUnit.map(({ unitId }) => unitId).sort(), [
        'unit-dtu', 'unit-old', 'unit-udn', 'unit-zero',
      ]);
      assert.deepEqual(relationalOnly.byUnit.find(({ unitId }) => unitId === 'unit-udn'), {
        ...emptyUnit, unitId: 'unit-udn', unitName: 'Đại học Đà Nẵng', individual: draftOne, collective: submittedOne,
      });

      await db.$executeRaw`CREATE TEMP TABLE portal_persistent_records (
        collection text, record_key text, payload jsonb, updated_at timestamptz DEFAULT NOW()
      )`;
      await db.$executeRaw`INSERT INTO portal_persistent_records (collection, record_key, payload) VALUES
        ('student_application', 'individual-code', '{"status":"under_review","season":"Năm học 2025–2026","schoolReview":{"unitId":"unit-dtu"}}'),
        ('student_application', 'portal-draft', '{"status":"draft","season":"Năm học 2025 – 2026","institution":{"id":"inst-ufls"}}'),
        ('student_application', 'old-code', '{"status":"under_review","season":"Năm học 2024–2025","schoolReviewUnitId":"unit-dtu"}'),
        ('student_application', 'APP-2026-DN-102220999', '{"status":"draft"}'),
        ('collective_application', 'collective-code', '{"status":"draft","academicYear":"2025–2026","schoolReviewUnitId":"unit-dtu"}'),
        ('collective_application', 'portal-collective', '{"status":"draft","academicYear":"2025–2026","institutionId":"inst-dtu","schoolReviewUnitId":"unit-udn"}'),
        ('white_bird_application', 'award-draft', '{"status":"draft","academicYear":"2025–2026"}'),
        ('white_bird_application', 'award-submitted', '{"status":"school_review","schoolReview":{"seasonId":"active","unitId":"unit-due"},"schoolReviewUnitId":"unit-dtu"}'),
        ('white_bird_application', 'award-duplicate', '{"applicationId":"award-submitted","status":"draft","schoolReviewUnitId":"unit-dtu"}'),
        ('white_bird_application', 'old-award', '{"status":"draft","academicYear":"2025–2026","schoolReview":{"seasonId":"closed","unitId":"unit-old"}}'),
        ('staff_record', 'irrelevant', '{"status":"under_review"}')`;
      const { byUnit, ...totals } = await readCityApplicationCounts(db);
      assert.deepEqual(totals, {
        individual: { created: 4, draft: 1, submitted: 3 },
        collective: { created: 2, draft: 1, submitted: 1 },
        whiteBird: { created: 3, draft: 2, submitted: 1 },
      });
      assert.equal(byUnit.length, 5);
      assert.deepEqual(Object.fromEntries(byUnit.map(({ unitId, ...counts }) => [unitId ?? 'unknown', counts])), {
        'unit-udn': {
          unitName: 'Đại học Đà Nẵng', individual: { created: 2, draft: 1, submitted: 1 },
          collective: submittedOne, whiteBird: submittedOne,
        },
        'unit-dtu': { ...emptyUnit, unitName: 'Đại học Duy Tân', individual: submittedOne, collective: draftOne },
        'unit-old': { ...emptyUnit, unitName: 'Đơn vị cũ', individual: submittedOne, whiteBird: draftOne },
        'unit-zero': { ...emptyUnit, unitName: 'Đơn vị mới' },
        unknown: { ...emptyUnit, unitName: 'Chưa xác định đơn vị', whiteBird: draftOne },
      });

      await db.$executeRaw`INSERT INTO "SchoolReviewUnit" VALUES
        ('unit-cddn', 'inst-cddn', 'Trường Cao đẳng Đà Nẵng', FALSE)`;
      await db.$executeRaw`INSERT INTO portal_persistent_records (collection, record_key, payload) VALUES
        ('student_application', 'legacy-draft', '{"status":"editing","schoolPreliminaryStatus":"school_not_submitted"}'),
        ('student_application', 'legacy-submitted', '{"status":"submitted","schoolPreliminaryStatus":"school_not_submitted","schoolReviewSummary":{"schoolReviewUnitId":"unit-cd-nghe-dn"}}'),
        ('student_application', 'legacy-school-review', '{"status":"draft","schoolPreliminaryStatus":"pending_intake","schoolReviewUnitId":"unit-unknown","institutionId":"inst-dtu"}'),
        ('student_application', 'legacy-timestamp', '{"status":"editing","schoolPreliminaryStatus":"school_not_submitted","submittedAt":"2026-10-01","applicantProfileSnapshot":{"institutionId":"inst-custom"}}')`;
      const legacy = await readCityApplicationCounts(db);
      assert.deepEqual(legacy.individual, { created: 8, draft: 2, submitted: 6 });
      assert.deepEqual(legacy.byUnit.find(({ unitId }) => unitId === 'unit-zero')?.individual, submittedOne);
      assert.deepEqual(legacy.byUnit.find(({ unitId }) => unitId === 'unit-cddn')?.individual, submittedOne);
      assert.deepEqual(legacy.byUnit.find(({ unitId }) => unitId === 'unit-dtu')?.individual, { created: 2, draft: 0, submitted: 2 });
      assert.deepEqual(legacy.byUnit.at(-1)?.individual, draftOne);
      assert.equal(legacy.byUnit.at(-1)?.unitId, null);

      await db.$executeRaw`TRUNCATE "IndividualApplication", "CollectiveApplication", portal_persistent_records`;
      const empty = await readCityApplicationCounts(db);
      const { byUnit: emptyUnits, ...emptyTotals } = empty;
      assert.deepEqual(emptyTotals, emptyUnit);
      assert.deepEqual(emptyUnits.map(({ unitId }) => unitId).sort(), ['unit-dtu', 'unit-udn', 'unit-zero']);
      for (const { unitId, unitName, ...counts } of emptyUnits) {
        assert.deepEqual(counts, emptyUnit, unitName);
        assert.ok(unitId);
      }
    });
  } finally {
    await prisma.$disconnect();
  }
});
