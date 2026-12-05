import { Prisma, type PrismaClient } from '@prisma/client';
import { LEGACY_MOCK_AND_TEST_APP_IDS } from '../domainPortal/domainPortal.state';
import type { CityApplicationCountsDto } from './cityWorkflow.types';

type CountRow = CityApplicationCountsDto[keyof CityApplicationCountsDto] & {
  track: keyof CityApplicationCountsDto;
};

export async function readCityApplicationCounts(
  prisma: Pick<PrismaClient, '$queryRaw'>
): Promise<CityApplicationCountsDto> {
  const [{ hasPortalRecords }] = (await prisma.$queryRaw`
    SELECT to_regclass('portal_persistent_records') IS NOT NULL AS "hasPortalRecords"
  `) as Array<{ hasPortalRecords: boolean }>;
  const portalRows = hasPortalRecords
    ? Prisma.sql`
        SELECT collection, record_key, payload FROM portal_persistent_records
        WHERE collection IN ('student_application', 'collective_application', 'white_bird_application')
      `
    : Prisma.sql`SELECT NULL::text AS collection, NULL::text AS record_key, NULL::jsonb AS payload WHERE FALSE`;
  const ignoredIds = Prisma.join([...LEGACY_MOCK_AND_TEST_APP_IDS]);
  const rows = (await prisma.$queryRaw(Prisma.sql`
    WITH relational AS (
      SELECT 'individual' AS track, app.id, app."applicationCode",
             app."submittedToSchoolAt" IS NOT NULL
               OR app."currentReviewStage" <> 'STUDENT_DRAFT'
               OR app."schoolPreliminaryStatus" <> 'NOT_SUBMITTED' AS submitted
      FROM "IndividualApplication" app
      WHERE app.id NOT IN (${ignoredIds}) AND app."applicationCode" NOT IN (${ignoredIds})

      UNION ALL

      SELECT 'collective', app.id, app."applicationCode",
             app."submittedToCityAt" IS NOT NULL OR app."workflowStatus" <> 'DRAFT'
      FROM "CollectiveApplication" app
      WHERE app.id NOT IN (${ignoredIds}) AND app."applicationCode" NOT IN (${ignoredIds})
    ), portal AS (
      SELECT CASE p.collection
               WHEN 'student_application' THEN 'individual'
               WHEN 'collective_application' THEN 'collective'
               ELSE 'whiteBird'
             END AS track,
             p.record_key, fields.id,
             COALESCE(
               NULLIF(BTRIM(p.payload->>'submittedAt'), ''),
               NULLIF(BTRIM(p.payload->>'submittedToSchoolAt'), ''),
               NULLIF(BTRIM(p.payload#>>'{schoolReview,submittedAt}'), '')
             ) IS NOT NULL
             OR CASE
                WHEN p.collection <> 'student_application' THEN fields.status <> 'draft'
                -- Follow isDraftAppStatus in domainPortal.dbSync.ts for Portal individual records.
                WHEN fields.school_status NOT IN ('draft', 'school_not_submitted', 'NOT_SUBMITTED') THEN TRUE
                WHEN fields.status IN ('draft', 'Đang hoàn thiện', 'Đang hoàn thiện hồ sơ', 'Chưa bắt đầu') THEN FALSE
                WHEN fields.school_status = 'school_not_submitted' THEN fields.status IN (
                  'under_review', 'submitted', 'supplement_required', 'supplement_sent',
                  'all_reviewed', 'recognized', 'not_recognized'
                )
                ELSE TRUE
                END AS submitted
      FROM (${portalRows}) p
      CROSS JOIN LATERAL (
        SELECT COALESCE(NULLIF(BTRIM(p.payload->>'applicationId'), ''), NULLIF(BTRIM(p.payload->>'id'), ''),
                        p.record_key) AS id,
               COALESCE(NULLIF(BTRIM(p.payload->>'status'), ''), 'draft') AS status,
               COALESCE(NULLIF(BTRIM(p.payload->>'schoolPreliminaryStatus'), ''), 'draft') AS school_status
      ) fields
      WHERE p.record_key NOT IN (${ignoredIds}) AND fields.id NOT IN (${ignoredIds})
    ), all_versions AS (
      SELECT track, id, submitted FROM relational
      UNION ALL
      SELECT p.track, COALESCE(r.id, p.id), p.submitted
      FROM portal p LEFT JOIN relational r
        ON r.track = p.track AND (r.id IN (p.id, p.record_key) OR r."applicationCode" IN (p.id, p.record_key))
    ), dossiers AS (
      SELECT track, id, BOOL_OR(submitted) AS submitted FROM all_versions GROUP BY track, id
    )
    SELECT track, COUNT(*)::int AS created,
           (COUNT(*) FILTER (WHERE NOT submitted))::int AS draft,
           (COUNT(*) FILTER (WHERE submitted))::int AS submitted
    FROM dossiers GROUP BY track
  `)) as CountRow[];

  const counts: CityApplicationCountsDto = {
    individual: { created: 0, draft: 0, submitted: 0 },
    collective: { created: 0, draft: 0, submitted: 0 },
    whiteBird: { created: 0, draft: 0, submitted: 0 },
  };
  for (const { track, created, draft, submitted } of rows) {
    counts[track] = { created, draft, submitted };
  }
  return counts;
}
