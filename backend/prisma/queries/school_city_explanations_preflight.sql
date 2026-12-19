-- Scope the pilot before enabling it. No case details, student names, file contents or free text.
BEGIN TRANSACTION READ ONLY;
SET LOCAL statement_timeout = '15s';

SELECT s.id, s.code, s."isActive", s."schoolForwardingDeadline" AT TIME ZONE 'UTC'
  AT TIME ZONE 'Asia/Ho_Chi_Minh' AS t03_vn,
  to_regclass('portal_persistent_records') IS NOT NULL AS portal_present,
  to_regclass('application_revision_history') IS NOT NULL AS history_present,
  to_regclass('"SchoolCityExplanation"') IS NOT NULL AS explanations_present
FROM "AwardSeason" s ORDER BY s.code DESC;

-- Include every submitted batch separately, including additional transfers.
WITH selected AS (
  SELECT b.id, b."seasonId", b."schoolReviewUnitId", b.track, b."applicationCount", entry.key
  FROM "SchoolForwardingBatch" b
  LEFT JOIN LATERAL jsonb_array_elements_text(b."selectedApplicationIds") entry(key) ON true
  WHERE b.status = 'FORWARDED' AND b."submittedAt" IS NOT NULL
), checks AS (
  SELECT b.*,
    (i.id IS NULL AND c.id IS NULL AND p.record_key IS NULL) AS missing_source,
    (i.id IS NOT NULL AND a.record_key IS NULL) AS missing_student_snapshot,
    (i.id IS NOT NULL AND w.record_key IS NULL) AS missing_staff_workspace,
    (i.id IS NOT NULL AND EXISTS (
      SELECT 1 FROM application_revision_history h WHERE h.track = 'individual'
        AND h.application_id = i."applicationCode" AND h.version >
          CASE WHEN a.payload->>'submittedRevision' ~ '^[0-9]{1,9}$'
            THEN (a.payload->>'submittedRevision')::integer ELSE 1 END
    )) AS newer_history,
    (EXISTS (
      SELECT 1 FROM "SupplementRequest" r WHERE r.stage = 'CITY' AND r.status IN ('OPEN','RESUBMITTED')
        AND (r."individualApplicationId" = i.id OR r."collectiveApplicationId" = c.id)
    ) OR w.payload->>'workflowStatus' IN ('supplement_requested', 'supplement_returned')
      OR w.payload#>'{workspaceState,supplementRequests}' @> '[{"status":"active"}]'::jsonb
      OR p.payload->>'status' IN ('city_supplement_pending','city_supplement_requested',
         'city_supplement_returned','supplement_requested','supplement_returned')) AS old_supplement
  FROM selected b
  LEFT JOIN "IndividualApplication" i ON b.track = 'INDIVIDUAL' AND b.key IN (i.id, i."applicationCode")
    AND i."forwardingBatchId" = b.id AND i."seasonId" = b."seasonId"
  LEFT JOIN portal_persistent_records a ON a.collection = 'student_application' AND a.record_key = i."applicationCode"
  LEFT JOIN portal_persistent_records w ON w.collection = 'staff_record' AND w.record_key = i."applicationCode"
  LEFT JOIN "CollectiveApplication" c ON b.track = 'COLLECTIVE' AND b.key IN (c.id, c."applicationCode")
    AND c."forwardingBatchId" = b.id AND c."seasonId" = b."seasonId"
  LEFT JOIN portal_persistent_records p ON p.record_key = b.key
    AND ((b.track = 'COLLECTIVE' AND p.collection = 'collective_application')
      OR (b.track = 'WHITE_BIRD' AND p.collection = 'white_bird_application'))
    AND p.payload#>>'{schoolReview,forwardingBatchId}' = b.id
    AND p.payload#>>'{schoolReview,unitId}' = b."schoolReviewUnitId"
    AND p.payload#>>'{schoolReview,seasonId}' = b."seasonId"
    AND p.payload#>>'{schoolReview,status}' = 'forwarded'
)
SELECT "seasonId", "schoolReviewUnitId", track, id AS batch_id, "applicationCount" AS recorded,
  count(DISTINCT key) AS selected,
  count(*) FILTER (WHERE missing_source) AS missing_source,
  count(*) FILTER (WHERE missing_student_snapshot) AS missing_student_snapshot,
  count(*) FILTER (WHERE missing_staff_workspace) AS missing_staff_workspace,
  count(*) FILTER (WHERE newer_history) AS newer_history,
  count(*) FILTER (WHERE old_supplement) AS old_supplement
FROM checks
GROUP BY "seasonId", "schoolReviewUnitId", track, id, "applicationCount"
ORDER BY 1, 2, 3, 4;

ROLLBACK;
