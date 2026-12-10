BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;

WITH expected(table_name, column_name) AS (VALUES
  ('User', 'status'), ('User', 'profile'),
  ('IndividualApplication', 'applicantProfileSnapshot'),
  ('UserRoleAssignment', 'roleCode'), ('UserRoleAssignment', 'schoolReviewUnitId'),
  ('UserRoleAssignment', 'isActive'), ('UserRoleAssignment', 'revokedAt'),
  ('AwardSeason', 'schoolReviewStartAt'), ('AwardSeason', 'schoolReviewEndAt')
)
SELECT e.table_name, e.column_name, c.column_name IS NOT NULL AS available
FROM expected e LEFT JOIN information_schema.columns c
  ON c.table_schema = current_schema() AND c.table_name = e.table_name AND c.column_name = e.column_name
ORDER BY e.table_name, e.column_name;

SELECT id, code, "isActive",
       COALESCE("schoolReviewStartAt", "individualSubmissionStart") AS t02_opens_utc,
       COALESCE("schoolReviewEndAt", "schoolForwardingDeadline") AS t02_closes_utc,
       COALESCE("schoolReviewStartAt", "individualSubmissionStart") AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Ho_Chi_Minh' AS t02_opens_vn,
       COALESCE("schoolReviewEndAt", "schoolForwardingDeadline") AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Ho_Chi_Minh' AS t02_closes_vn
FROM "AwardSeason" ORDER BY code DESC;

-- Aggregate candidates. The API still checks the current lifecycle and officer role for each dossier.
WITH dossiers AS (
  SELECT 'individual' AS track, 'relational_with_portal' AS source, i."seasonId" AS season_id,
         i."schoolReviewUnitId" AS unit_id,
         i."currentReviewStage" = 'SCHOOL_PRELIMINARY' AND i."cityWorkflowStatus" = 'NOT_AT_CITY'
           AND i."submittedToSchoolAt" IS NOT NULL AND i."schoolForwardedAt" IS NULL AND i."forwardingBatchId" IS NULL
           AND i."schoolPreliminaryStatus" IN ('PENDING_SCHOOL_REVIEW', 'SCHOOL_IN_REVIEW', 'SCHOOL_SUPPLEMENT_REQUESTED', 'SCHOOL_SUPPLEMENT_RESUBMITTED')
           AND i."schoolReviewedAt" IS NULL AND i."schoolReviewedByUserId" IS NULL
           AND NULLIF(i."schoolRecommendationNote", '') IS NULL
           AND NOT EXISTS (SELECT 1 FROM "ApplicationFinalResult" f WHERE f."individualApplicationId" = i.id)
           AND student.payload->>'reviewStage' = 'SCHOOL'
           AND NULLIF(student.payload->>'unitAmendmentSchoolConcludedAt', '') IS NULL
           AND staff.payload->>'currentReviewStage' = 'SCHOOL'
           AS candidate
  FROM "IndividualApplication" i
  LEFT JOIN portal_persistent_records student ON student.collection = 'student_application' AND student.record_key = i."applicationCode"
  LEFT JOIN portal_persistent_records staff ON staff.collection = 'staff_record' AND staff.record_key = i."applicationCode"
  WHERE i."submittedToSchoolAt" IS NOT NULL
  UNION ALL
  SELECT 'collective', 'relational', c."seasonId", c."schoolReviewUnitId",
         c."workflowStatus" = 'SCHOOL_REVIEW' AND c."forwardingBatchId" IS NULL
           AND c."schoolReview"->>'status' IN ('pending', 'supplement_requested', 'supplement_returned')
           AND NULLIF(c."schoolReview"->>'concludedAt', '') IS NULL
           AND NULLIF(c."schoolReview"->>'forwardedAt', '') IS NULL
  FROM "CollectiveApplication" c
  WHERE c."workflowStatus" <> 'DRAFT'
    AND NOT EXISTS (
      SELECT 1 FROM portal_persistent_records p
      WHERE p.collection = 'collective_application' AND p.record_key IN (c.id, c."applicationCode")
    )
  UNION ALL
  SELECT CASE p.collection WHEN 'collective_application' THEN 'collective' ELSE 'white-bird' END,
         'portal', p.payload->'schoolReview'->>'seasonId', p.payload->'schoolReview'->>'unitId',
         p.payload->>'status' = 'school_review'
           AND p.payload->'schoolReview'->>'status' IN ('pending', 'supplement_requested', 'supplement_returned')
           AND NULLIF(p.payload->'schoolReview'->>'concludedAt', '') IS NULL
           AND NULLIF(p.payload->'schoolReview'->>'forwardingBatchId', '') IS NULL
           AND NULLIF(p.payload->'schoolReview'->>'forwardedAt', '') IS NULL
  FROM portal_persistent_records p
  WHERE p.collection IN ('collective_application', 'white_bird_application') AND p.payload->>'status' <> 'draft'
)
SELECT d.track, d.source, d.season_id, d.unit_id, count(*) AS dossiers,
       count(*) FILTER (
         WHERE d.candidate AND s."isActive"
           AND now() AT TIME ZONE 'UTC' BETWEEN COALESCE(s."schoolReviewStartAt", s."individualSubmissionStart")
                                            AND COALESCE(s."schoolReviewEndAt", s."schoolForwardingDeadline")
       ) AS candidates_in_t02
FROM dossiers d LEFT JOIN "AwardSeason" s ON s.id = d.season_id
GROUP BY d.track, d.source, d.season_id, d.unit_id
ORDER BY d.track, d.season_id, d.unit_id, d.source;

COMMIT;
