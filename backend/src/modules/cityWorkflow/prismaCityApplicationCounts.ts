import { Prisma, type PrismaClient } from '@prisma/client';
import { LEGACY_MOCK_AND_TEST_APP_IDS } from '../domainPortal/domainPortal.state';
import { CANONICAL_INSTITUTION_TO_REVIEW_UNIT } from '../schoolReviewUnits/schoolReviewUnit.service';
import type { ApplicationCountsByTrack, CityApplicationCountsDto, CityApplicationUnitCountsDto } from './cityWorkflow.types';

type CountRow = ApplicationCountsByTrack[keyof ApplicationCountsByTrack] & {
  track: keyof ApplicationCountsByTrack | null;
  unitId: string | null;
  unitName: string;
};

const institutionRoutes = Object.entries(CANONICAL_INSTITUTION_TO_REVIEW_UNIT);
const legacyUnitRoutes = institutionRoutes
  .filter(([institutionId, unitId]) => unitId === 'unit-udn' || institutionId === 'inst-cd-nghe-dn')
  .map(([institutionId, unitId]) => [institutionId.replace(/^inst-/, 'unit-'), unitId]);

function emptyCounts(): ApplicationCountsByTrack {
  return {
    individual: { created: 0, draft: 0, submitted: 0 },
    collective: { created: 0, draft: 0, submitted: 0 },
    whiteBird: { created: 0, draft: 0, submitted: 0 },
  };
}

export async function readCityApplicationCounts(
  prisma: Pick<PrismaClient, '$queryRaw'>
): Promise<CityApplicationCountsDto> {
  const [{ hasPortalRecords }] = (await prisma.$queryRaw`
    SELECT to_regclass('portal_persistent_records') IS NOT NULL AS "hasPortalRecords"
  `) as Array<{ hasPortalRecords: boolean }>;
  const portalRows = hasPortalRecords
    ? Prisma.sql`
        SELECT collection, record_key, payload, updated_at FROM portal_persistent_records
        WHERE collection IN ('student_application', 'collective_application', 'white_bird_application')
      `
    : Prisma.sql`
        SELECT NULL::text AS collection, NULL::text AS record_key, NULL::jsonb AS payload,
               NULL::timestamptz AS updated_at WHERE FALSE
      `;
  const ignoredIds = Prisma.join([...LEGACY_MOCK_AND_TEST_APP_IDS]);
  const institutionValues = Prisma.join(institutionRoutes.map(([institutionId, unitId]) => Prisma.sql`(${institutionId}, ${unitId})`));
  const legacyUnitValues = Prisma.join(legacyUnitRoutes.map(([sourceId, unitId]) => Prisma.sql`(${sourceId}, ${unitId})`));
  const rows = (await prisma.$queryRaw(Prisma.sql`
    WITH unit_ids AS (
      SELECT DISTINCT ON (source_id) source_id, unit_id FROM (
        SELECT aliases.source_id, unit.id AS unit_id, 0 AS priority
        FROM (VALUES ${legacyUnitValues}) aliases(source_id, unit_id)
        JOIN "SchoolReviewUnit" unit ON unit.id = aliases.unit_id
        UNION ALL
        SELECT id, id, 1 FROM "SchoolReviewUnit"
      ) candidates ORDER BY source_id, priority
    ), configured_institutions AS (
      SELECT unit."institutionId" AS institution_id, MIN(ids.unit_id) AS unit_id
      FROM "SchoolReviewUnit" unit JOIN unit_ids ids ON ids.source_id = unit.id
      GROUP BY unit."institutionId" HAVING COUNT(DISTINCT ids.unit_id) = 1
    ), relational AS (
      SELECT 'individual' AS track, app.id, app."applicationCode", ids.unit_id,
             app."submittedToSchoolAt" IS NOT NULL
               OR app."currentReviewStage" <> 'STUDENT_DRAFT'
               OR app."schoolPreliminaryStatus" <> 'NOT_SUBMITTED' AS submitted
      FROM "IndividualApplication" app
      LEFT JOIN unit_ids ids ON ids.source_id = app."schoolReviewUnitId"
      WHERE app.id NOT IN (${ignoredIds}) AND app."applicationCode" NOT IN (${ignoredIds})

      UNION ALL

      SELECT 'collective', app.id, app."applicationCode", ids.unit_id,
             app."submittedToCityAt" IS NOT NULL OR app."workflowStatus" <> 'DRAFT'
      FROM "CollectiveApplication" app
      LEFT JOIN unit_ids ids ON ids.source_id = app."schoolReviewUnitId"
      WHERE app.id NOT IN (${ignoredIds}) AND app."applicationCode" NOT IN (${ignoredIds})
    ), portal AS (
      SELECT CASE p.collection
               WHEN 'student_application' THEN 'individual'
               WHEN 'collective_application' THEN 'collective'
               ELSE 'whiteBird'
             END AS track,
             p.record_key, p.updated_at, fields.id,
             COALESCE(
               review_unit.unit_id,
               -- A program draft can change institutions before its next submission updates the saved unit.
               CASE WHEN units.is_program_draft THEN units.institution_unit_id END,
               units.saved_unit_id,
               units.institution_unit_id
             ) AS unit_id,
             CASE
               WHEN review_unit.unit_id IS NOT NULL THEN 1
               WHEN units.is_program_draft AND units.institution_unit_id IS NOT NULL THEN 3
               WHEN units.saved_unit_id IS NOT NULL THEN 2
               WHEN units.institution_unit_id IS NOT NULL THEN 3
               ELSE 4
             END AS unit_priority,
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
               COALESCE(NULLIF(BTRIM(p.payload->>'schoolPreliminaryStatus'), ''), 'draft') AS school_status,
               NULLIF(BTRIM(p.payload#>>'{schoolReview,unitId}'), '') AS review_unit_id,
               NULLIF(BTRIM(p.payload->>'schoolReviewUnitId'), '') AS direct_unit_id,
               NULLIF(BTRIM(p.payload#>>'{schoolReviewSummary,schoolReviewUnitId}'), '') AS summary_unit_id,
               COALESCE(
                 NULLIF(BTRIM(p.payload->>'institutionId'), ''),
                 NULLIF(BTRIM(p.payload#>>'{institution,id}'), ''),
                 NULLIF(BTRIM(p.payload->>'trainingInstitutionId'), ''),
                 NULLIF(BTRIM(p.payload#>>'{applicantProfileSnapshot,institutionId}'), '')
               ) AS institution_id
      ) fields
      LEFT JOIN unit_ids review_unit ON review_unit.source_id = fields.review_unit_id
      LEFT JOIN unit_ids direct_unit ON direct_unit.source_id = fields.direct_unit_id
      LEFT JOIN unit_ids summary_unit ON summary_unit.source_id = fields.summary_unit_id
      LEFT JOIN (VALUES ${institutionValues}) routes(institution_id, unit_id) ON routes.institution_id = fields.institution_id
      LEFT JOIN unit_ids mapped_unit ON mapped_unit.source_id = routes.unit_id
      LEFT JOIN configured_institutions configured ON configured.institution_id = fields.institution_id
        AND routes.unit_id IS DISTINCT FROM 'unit-udn'
      CROSS JOIN LATERAL (
        SELECT p.collection <> 'student_application' AND fields.status = 'draft' AS is_program_draft,
               COALESCE(direct_unit.unit_id, summary_unit.unit_id) AS saved_unit_id,
               COALESCE(mapped_unit.unit_id, configured.unit_id) AS institution_unit_id
      ) units
      WHERE p.record_key NOT IN (${ignoredIds}) AND fields.id NOT IN (${ignoredIds})
    ), all_versions AS (
      SELECT track, id, submitted, unit_id, CASE WHEN unit_id IS NULL THEN 4 ELSE 0 END AS unit_priority,
             NULL::timestamptz AS updated_at, id AS record_key FROM relational
      UNION ALL
      SELECT p.track, COALESCE(r.id, p.id), p.submitted, p.unit_id, p.unit_priority, p.updated_at, p.record_key
      FROM portal p LEFT JOIN relational r
        ON r.track = p.track AND (r.id IN (p.id, p.record_key) OR r."applicationCode" IN (p.id, p.record_key))
    ), dossiers AS (
      -- Preserve submission evidence across versions and use the most authoritative unit once per dossier.
      SELECT DISTINCT ON (track, id) track, unit_id, BOOL_OR(submitted) OVER (PARTITION BY track, id) AS submitted
      FROM all_versions ORDER BY track, id, unit_priority, updated_at DESC NULLS LAST, record_key
    ), unit_counts AS (
      SELECT track, unit_id, COUNT(*)::int AS created,
             (COUNT(*) FILTER (WHERE NOT submitted))::int AS draft,
             (COUNT(*) FILTER (WHERE submitted))::int AS submitted
      FROM dossiers GROUP BY track, unit_id
    )
    SELECT counts.track, unit.id AS "unitId", COALESCE(unit."officialName", 'Chưa xác định đơn vị') AS "unitName",
           COALESCE(counts.created, 0) AS created, COALESCE(counts.draft, 0) AS draft,
           COALESCE(counts.submitted, 0) AS submitted
    FROM unit_counts counts FULL JOIN "SchoolReviewUnit" unit ON unit.id = counts.unit_id
    WHERE counts.track IS NOT NULL OR (unit."isActive" AND EXISTS (
      SELECT 1 FROM unit_ids WHERE source_id = unit.id AND unit_id = unit.id
    ))
    ORDER BY unit.id IS NULL, unit."officialName", unit.id
  `)) as CountRow[];

  const totals = emptyCounts();
  const byUnit = new Map<string | null, CityApplicationUnitCountsDto>();
  for (const { track, unitId, unitName, created, draft, submitted } of rows) {
    const unit = byUnit.get(unitId) ?? { unitId, unitName, ...emptyCounts() };
    if (track === null) {
      byUnit.set(unitId, unit);
      continue;
    }
    byUnit.set(unitId, { ...unit, [track]: { created, draft, submitted } });
    totals[track] = {
      created: totals[track].created + created,
      draft: totals[track].draft + draft,
      submitted: totals[track].submitted + submitted,
    };
  }
  return { ...totals, byUnit: [...byUnit.values()] };
}
