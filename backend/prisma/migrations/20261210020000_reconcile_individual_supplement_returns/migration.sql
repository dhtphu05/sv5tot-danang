-- Repair the school review status for SV5T dossiers with a recorded student response
-- and no remaining school supplement request. Only change dossiers still waiting in all three records.
DO $reconcile$
BEGIN
  -- The portal snapshot table is created by the runtime on its first start.
  IF to_regclass('portal_persistent_records') IS NULL THEN
    RETURN;
  END IF;

WITH candidates AS MATERIALIZED (
  SELECT app.id, app."applicationCode" AS code, student.payload AS student, staff.payload AS staff,
         GREATEST(
           CASE WHEN student.payload->>'unitPortalWriteVersion' ~ '^[0-9]{1,9}$'
             THEN (student.payload->>'unitPortalWriteVersion')::int ELSE 0 END,
           CASE WHEN staff.payload->>'unitPortalWriteVersion' ~ '^[0-9]{1,9}$'
             THEN (staff.payload->>'unitPortalWriteVersion')::int ELSE 0 END
         ) + 1 AS write_version
  FROM "IndividualApplication" app
  JOIN portal_persistent_records student ON student.collection='student_application' AND student.record_key=app."applicationCode"
  JOIN portal_persistent_records staff ON staff.collection='staff_record' AND staff.record_key=app."applicationCode"
  WHERE app."currentReviewStage"='SCHOOL_PRELIMINARY'
    AND app."schoolPreliminaryStatus"='SCHOOL_SUPPLEMENT_REQUESTED'
    AND app."cityWorkflowStatus"='NOT_AT_CITY'
    AND app."submittedToSchoolAt" IS NOT NULL AND app."schoolForwardedAt" IS NULL AND app."forwardingBatchId" IS NULL
    AND app."schoolReviewedAt" IS NULL
    AND student.payload->>'reviewStage'='SCHOOL'
    AND student.payload->>'status'='supplement_required'
    AND student.payload->>'schoolPreliminaryStatus' IN ('supplement_requested','school_supplement','SCHOOL_SUPPLEMENT_REQUESTED')
    AND staff.payload->>'currentReviewStage'='SCHOOL' AND staff.payload->>'workflowStatus'='supplement_requested'
    AND staff.payload->>'schoolPreliminaryStatus' IN ('supplement_requested','school_supplement','SCHOOL_SUPPLEMENT_REQUESTED')
    AND staff.payload#>>'{schoolReviewSummary,isForwardedToCity}' IS DISTINCT FROM 'true'
    AND COALESCE(student.payload->>'schoolRecommendation','pending')='pending'
    AND COALESCE(staff.payload->>'schoolRecommendation','pending')='pending'
    AND student.payload->>'unitAmendmentSchoolConcludedAt' IS NULL
    AND NOT EXISTS (
      SELECT 1 FROM "SupplementRequest" s
      WHERE s."individualApplicationId"=app.id AND s."stage"='SCHOOL' AND s.status='OPEN'
    )
    AND EXISTS (
      SELECT 1 FROM "SupplementRequest" s
      JOIN "SupplementResponse" r ON r."supplementRequestId"=s.id
      WHERE s."individualApplicationId"=app.id AND s."stage"='SCHOOL' AND s.status='RESUBMITTED'
    )
  FOR UPDATE OF app, student, staff
), request_lists AS (
  SELECT c.code, source.list, COALESCE(jsonb_agg(
    CASE WHEN item.value->>'status' IN ('active','open') AND
      COALESCE(item.value->>'staffStatus','waiting_student')='waiting_student' AND
      COALESCE(item.value->>'originatingReviewStage','SCHOOL')='SCHOOL'
      THEN item.value || jsonb_build_object(
        'status',CASE WHEN req.status='RESUBMITTED' AND source.list<>'student' THEN 'active' ELSE 'completed' END,
        'staffStatus',CASE WHEN req.status='RESUBMITTED' THEN 'student_returned' ELSE 'closed' END)
      ELSE item.value END ORDER BY item.position
  ) FILTER (WHERE item.value IS NOT NULL),'[]'::jsonb) AS requests
  FROM candidates c
  CROSS JOIN LATERAL (VALUES ('student',c.student->'supplementRequests'),
                             ('workspace',c.staff#>'{workspaceState,supplementRequests}'),
                             ('legacy_workspace',c.staff#>'{reviewWorkspace,supplementRequests}')) source(list,payload)
  LEFT JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(source.payload)='array'
    THEN source.payload ELSE '[]'::jsonb END) WITH ORDINALITY item(value,position) ON true
  LEFT JOIN "SupplementRequest" req ON req.id=item.value->>'id' AND req."individualApplicationId"=c.id AND req."stage"='SCHOOL'
  GROUP BY c.code,source.list
), student_payloads AS (
  SELECT c.code, c.staff, c.write_version,
    jsonb_set(c.student,'{supplementRequests}',r.requests) ||
      jsonb_build_object('status','supplement_sent','schoolPreliminaryStatus','supplement_returned','unitPortalWriteVersion',c.write_version) AS payload
  FROM candidates c JOIN request_lists r ON r.code=c.code AND r.list='student'
), normalized AS (
  UPDATE "IndividualApplication" app SET "schoolPreliminaryStatus"='SCHOOL_SUPPLEMENT_RESUBMITTED',
    "openSupplementCount"=(SELECT count(*) FROM "SupplementRequest" s WHERE s."individualApplicationId"=app.id AND s.status='OPEN'),
    "version"=app."version"+1, "updatedAt"=CURRENT_TIMESTAMP AT TIME ZONE 'UTC'
  FROM candidates c WHERE app.id=c.id
  RETURNING c.code
), updated_students AS (
  UPDATE portal_persistent_records p SET payload=s.payload, updated_at=CURRENT_TIMESTAMP
  FROM student_payloads s JOIN normalized n ON n.code=s.code
  WHERE p.collection='student_application' AND p.record_key=s.code
  RETURNING s.code,s.payload,s.staff,s.write_version
)
UPDATE portal_persistent_records p SET payload=
   s.staff || jsonb_build_object(
    'workflowStatus','supplement_returned','schoolPreliminaryStatus','supplement_returned',
    'unitPortalWriteVersion',s.write_version,'studentApplication',s.payload,
    'supplementSummary',(
      CASE WHEN jsonb_typeof(s.staff->'supplementSummary')='object' THEN s.staff->'supplementSummary' ELSE '{}'::jsonb END
      - 'latestRequest') || jsonb_build_object('activeStatus','student_returned') ||
        CASE WHEN latest.request IS NOT NULL THEN jsonb_build_object('latestRequest',latest.request) ELSE '{}'::jsonb END
   ) || CASE WHEN jsonb_typeof(s.staff->'schoolReviewSummary')='object' THEN
    jsonb_build_object('schoolReviewSummary',s.staff->'schoolReviewSummary' || '{"status":"supplement_returned"}'::jsonb)
    ELSE '{}'::jsonb END
   || CASE WHEN jsonb_typeof(s.staff->'workspaceState')='object' THEN
    jsonb_build_object('workspaceState',jsonb_set(s.staff->'workspaceState','{supplementRequests}',w.requests))
    ELSE '{}'::jsonb END
   || CASE WHEN jsonb_typeof(s.staff->'reviewWorkspace')='object' THEN
    jsonb_build_object('reviewWorkspace',jsonb_set(s.staff->'reviewWorkspace','{supplementRequests}',l.requests))
    ELSE '{}'::jsonb END,
   updated_at=CURRENT_TIMESTAMP
FROM updated_students s
JOIN request_lists w ON w.code=s.code AND w.list='workspace'
JOIN request_lists l ON l.code=s.code AND l.list='legacy_workspace'
LEFT JOIN LATERAL (
  SELECT item.value AS request
  FROM jsonb_array_elements(w.requests || l.requests || (s.payload->'supplementRequests')) item(value)
  JOIN "SupplementRequest" req ON req.id=item.value->>'id' AND req."stage"='SCHOOL' AND req.status='RESUBMITTED'
  WHERE item.value->>'staffStatus'='student_returned'
  ORDER BY req."requestedAt" DESC, req.id
  LIMIT 1
) latest ON true
WHERE p.collection='staff_record' AND p.record_key=s.code;
END;
$reconcile$;
