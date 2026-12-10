BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;

SELECT id, code, "isActive",
       "individualSubmissionStart" AS t01_start_utc, "individualSubmissionEnd" AS t01_end_utc,
       "collectiveSubmissionStart" AS t04_start_utc, "collectiveSubmissionEnd" AS t04_end_utc
FROM "AwardSeason" ORDER BY code DESC;

-- Candidate counts, before dossier-level ownership, history and consistency checks.
WITH candidate_status AS (
  SELECT 'individual' AS track, 'relational_with_portal' AS source, i."seasonId" AS season_id,
         i."schoolReviewUnitId" AS unit_id, i."schoolPreliminaryStatus"::text AS state,
         i."currentReviewStage" = 'SCHOOL_PRELIMINARY'
           AND i."schoolPreliminaryStatus" = 'PENDING_SCHOOL_REVIEW'
           AND i."cityWorkflowStatus" = 'NOT_AT_CITY' AND i."submittedToSchoolAt" IS NOT NULL
           AND i."forwardingBatchId" IS NULL AND i."openSupplementCount" = 0
           AND student.payload->>'schoolPreliminaryStatus' IN ('pending_intake', 'school_pending')
           AND staff.payload->>'schoolPreliminaryStatus' IN ('pending_intake', 'school_pending')
           AND student.payload->>'revisionReviewStartedAt' IS NULL
           AND staff.payload->>'revisionReviewStartedAt' IS NULL
           AS awaiting_review
  FROM "IndividualApplication" i
  LEFT JOIN portal_persistent_records student ON student.collection = 'student_application' AND student.record_key = i."applicationCode"
  LEFT JOIN portal_persistent_records staff ON staff.collection = 'staff_record' AND staff.record_key = i."applicationCode"
  WHERE i."submittedToSchoolAt" IS NOT NULL
  UNION ALL
  SELECT 'individual', 'portal_unmatched', p.payload->>'seasonId', p.payload->>'schoolReviewUnitId',
         p.payload->>'schoolPreliminaryStatus', FALSE
  FROM portal_persistent_records p
  WHERE p.collection = 'student_application' AND p.payload->>'submittedAt' IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM "IndividualApplication" i WHERE i."applicationCode" = p.record_key)
  UNION ALL
  SELECT 'collective', 'relational', c."seasonId", c."schoolReviewUnitId", c."workflowStatus"::text,
         c."workflowStatus" = 'SCHOOL_REVIEW' AND c."schoolReview"->>'status' = 'pending'
           AND c."schoolReview"->>'version' = COALESCE(c."schoolReview"->>'submittedRevision', '1')
           AND c."schoolReview"->'criteria' = '{}'::jsonb AND NOT (c."schoolReview" ? 'startedAt')
           AND NOT (c."schoolReview" ? 'supplement') AND c."forwardingBatchId" IS NULL
  FROM "CollectiveApplication" c
  WHERE c."workflowStatus" <> 'DRAFT'
    AND NOT EXISTS (
      SELECT 1 FROM portal_persistent_records p
      WHERE p.collection = 'collective_application' AND p.record_key IN (c.id, c."applicationCode")
    )
  UNION ALL
  SELECT CASE p.collection WHEN 'collective_application' THEN 'collective' ELSE 'white-bird' END,
         'portal', p.payload->'schoolReview'->>'seasonId', p.payload->'schoolReview'->>'unitId',
         p.payload->>'status',
         p.payload->>'status' = 'school_review' AND p.payload->'schoolReview'->>'status' = 'pending'
           AND p.payload->'schoolReview'->>'version' = COALESCE(p.payload->'schoolReview'->>'submittedRevision', '1')
           AND p.payload->'schoolReview'->'criteria' = '{}'::jsonb
           AND NOT (p.payload->'schoolReview' ? 'startedAt') AND NOT (p.payload->'schoolReview' ? 'supplement')
           AND NOT (p.payload->'schoolReview' ? 'forwardingBatchId')
  FROM portal_persistent_records p
  WHERE p.collection IN ('collective_application', 'white_bird_application') AND p.payload->>'status' <> 'draft'
)
SELECT c.track, c.source, c.season_id, c.unit_id, c.state, COUNT(*) AS dossiers,
       COUNT(*) FILTER (WHERE c.awaiting_review AND s."isActive" AND now() AT TIME ZONE 'UTC'
         BETWEEN CASE WHEN c.track = 'individual' THEN s."individualSubmissionStart" ELSE s."collectiveSubmissionStart" END
             AND CASE WHEN c.track = 'individual' THEN s."individualSubmissionEnd" ELSE s."collectiveSubmissionEnd" END
       ) AS candidates_in_open_window
FROM candidate_status c LEFT JOIN "AwardSeason" s ON s.id = c.season_id
GROUP BY c.track, c.source, c.season_id, c.unit_id, c.state
ORDER BY c.track, c.season_id, c.unit_id, c.state;

COMMIT;
