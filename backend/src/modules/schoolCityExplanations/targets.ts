import { Prisma } from '@prisma/client';
import type { SchoolForwardingTrack } from '../schoolReviews/schoolForwardingBatch.types';
import { normalizeCanonicalUnitId } from '../schoolReviews/forwardingUnit';
import type { RevisionTx } from '../applicationRevisions/revisionTypes';
import type { SchoolCitySeason } from './policy';

type JsonObject = Record<string, unknown>;
export function objectValue(value: unknown): JsonObject {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : {};
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.length ? value : null;
}

function revision(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 1;
}

type SchoolCitySource = {
  kind: 'individual' | 'collective' | 'portal';
  id: string;
  code: string;
  seasonId: string;
  unitId: string;
  batchId: string;
  submittedRevision: number;
  isCityReview: boolean;
  label: string | null;
  studentCode?: string | null;
  hasPortal?: boolean;
  portal?: JsonObject;
};

export type SchoolCityTarget = {
  source: SchoolCitySource;
  track: SchoolForwardingTrack;
  season: SchoolCitySeason;
  unitId: string;
  unitName: string;
  batchId: string;
  applicationId: string;
  submittedRevision: number;
  isCityReview: boolean;
  applicantLabel: string | null;
};

const normalizedCity = new Set([
  'CITY_UNASSIGNED', 'CITY_ASSIGNED', 'CITY_IN_REVIEW', 'CITY_SUPPLEMENT_REQUESTED',
  'CITY_SUPPLEMENT_RESUBMITTED', 'CITY_SUPPLEMENT_RETURNED',
]);
const portalCity = {
  COLLECTIVE: new Set(['unit_confirmed_and_forwarded', 'city_unassigned', 'city_assigned', 'city_in_review',
    'city_under_review', 'city_supplement_pending', 'city_supplement_requested', 'city_supplement_returned']),
  WHITE_BIRD: new Set(['submitted', 'under_review', 'supplement_requested', 'supplement_returned']),
};
type SourceRow = Pick<SchoolCitySource, 'id' | 'code' | 'seasonId' | 'unitId' | 'batchId' | 'label'> & {
  status: string;
  completed: boolean;
};
type PortalRow = { key: string; payload: JsonObject };

async function individualSources(tx: RevisionTx, keys: string[], lock: boolean, hasPortal: boolean, includePayload: boolean) {
  type Row = SourceRow & { stage: string; studentCode: string; version: number | null };
  const rows: Row[] = await tx.$queryRaw`
    SELECT a.id, a."applicationCode" AS code, a."seasonId", a."schoolReviewUnitId" AS "unitId",
           a."forwardingBatchId" AS "batchId", a."fullNameSnapshot" AS label, a."studentCodeSnapshot" AS "studentCode",
           a."currentReviewStage"::text AS stage, a."cityWorkflowStatus"::text AS status, a."cityReviewCompletedAt" IS NOT NULL AS completed,
           (SELECT MAX(h.version) FROM application_revision_history h
            WHERE h.track = 'individual' AND h.application_id = a."applicationCode") AS version
    FROM "IndividualApplication" a
    WHERE (a.id IN (${Prisma.join(keys)}) OR a."applicationCode" IN (${Prisma.join(keys)}))
      AND a."forwardingBatchId" IS NOT NULL AND a."currentReviewStage" IN ('CITY_REVIEW','COMMITTEE_FINALIZATION','COMPLETED')
    ORDER BY a.id ${lock ? Prisma.sql`FOR UPDATE OF a` : Prisma.empty}
  `;
  if (!rows.length) return [];
  // Only evidence lookups need the submitted content. Never fetch a second copy in the staff workspace.
  const records: Array<PortalRow & { collection: string }> = hasPortal ? await tx.$queryRaw`
    SELECT record_key AS key, collection, CASE WHEN ${includePayload} AND collection = 'student_application' THEN payload
       ELSE jsonb_build_object(
       'submittedRevision', payload->'submittedRevision', 'workflowStatus', payload->'workflowStatus',
       'schoolReviewUnitId', payload->'schoolReviewUnitId',
       'currentReviewStage', payload->'currentReviewStage', 'reviewStage', payload->'reviewStage',
       'submittedToCommitteeAt',COALESCE(NULLIF(payload->>'submittedToCommitteeAt',''),
         payload#>>'{committeeSummary,submittedToCommitteeAt}')) END AS payload
    FROM portal_persistent_records
    WHERE collection IN ('student_application', 'staff_record') AND record_key IN (${Prisma.join(rows.map(r => r.code))})
    ORDER BY record_key, collection ${lock ? Prisma.sql`FOR UPDATE` : Prisma.empty}
  ` : [];
  const apps = new Map(records.filter(r => r.collection === 'student_application').map(r => [r.key, r.payload]));
  const staff = new Map(records.filter(r => r.collection === 'staff_record').map(r => [r.key, r.payload]));
  return rows.flatMap((row): SchoolCitySource[] => {
    const portal = apps.get(row.code);
    const review = staff.get(row.code);
    const submittedRevision = revision(portal?.submittedRevision ?? row.version);
    const unitId = normalizeCanonicalUnitId(row.unitId);
    const snapshotUnit = normalizeCanonicalUnitId(text(portal?.schoolReviewUnitId));
    if ((row.version && row.version > submittedRevision) || (snapshotUnit && snapshotUnit !== unitId)) return [];
    const complete = ['finalized_recognized', 'finalized_not_recognized'].includes(String(review?.workflowStatus)) ||
      (review?.currentReviewStage === 'CITY' && (
        ['review_completed', 'needs_committee_review'].includes(String(review.workflowStatus)) ||
        review.submittedToCommitteeAt || objectValue(review.committeeSummary).submittedToCommitteeAt
      ));
    return [{
      ...row, kind: 'individual', unitId, submittedRevision, portal, hasPortal,
      isCityReview: row.stage === 'CITY_REVIEW' && normalizedCity.has(row.status) && !row.completed && !complete &&
        !['COMMITTEE', 'COMPLETED'].includes(String(portal?.reviewStage)),
    }];
  });
}

async function collectiveSources(tx: RevisionTx, keys: string[], lock: boolean) {
  const rows: Array<SourceRow & { review: JsonObject | null }> = await tx.$queryRaw`
    SELECT id, "applicationCode" AS code, "seasonId", "schoolReviewUnitId" AS "unitId",
           "forwardingBatchId" AS "batchId", "collectiveNameSnapshot" AS label, "schoolReview" AS review,
           "workflowStatus"::text AS status, "cityReviewCompletedAt" IS NOT NULL AS completed
    FROM "CollectiveApplication"
    WHERE (id IN (${Prisma.join(keys)}) OR "applicationCode" IN (${Prisma.join(keys)}))
      AND "forwardingBatchId" IS NOT NULL AND "workflowStatus" NOT IN ('DRAFT','SCHOOL_REVIEW')
    ORDER BY id ${lock ? Prisma.sql`FOR UPDATE` : Prisma.empty}
  `;
  return rows.flatMap((row): SchoolCitySource[] => {
    const review = row.review;
    if (review && (review.status !== 'forwarded' || review.unitId !== row.unitId ||
        review.seasonId !== row.seasonId || review.forwardingBatchId !== row.batchId)) return [];
    return [{ ...row, kind: 'collective', isCityReview: !row.completed && normalizedCity.has(row.status),
      submittedRevision: revision(review?.submittedRevision) }];
  });
}

async function programSources(
  tx: RevisionTx, track: 'COLLECTIVE' | 'WHITE_BIRD', keys: string[], lock: boolean, includePayload: boolean,
) {
  const collection = track === 'COLLECTIVE' ? 'collective_application' : 'white_bird_application';
  const rows: PortalRow[] = await tx.$queryRaw`
    SELECT record_key AS key, ${includePayload ? Prisma.sql`payload` : Prisma.sql`jsonb_build_object(
      'id',payload->'id','schoolReview',payload->'schoolReview','status',payload->'status',
      'schoolReviewUnitId',payload->'schoolReviewUnitId',
      'studentId',payload->'studentId','collectiveName',payload->'collectiveName','nominationTitle',payload->'nominationTitle',
      'nomineeName',payload->'nomineeName','submittedRevision',payload->'submittedRevision')`} AS payload
    FROM portal_persistent_records WHERE collection = ${collection} AND record_key IN (${Prisma.join(keys)})
    ORDER BY record_key ${lock ? Prisma.sql`FOR UPDATE` : Prisma.empty}
  `;
  return rows.flatMap(({ key, payload }): SchoolCitySource[] => {
    const review = objectValue(payload.schoolReview);
    const unitId = text(review.unitId), seasonId = text(review.seasonId), batchId = text(review.forwardingBatchId);
    if (!batchId || !unitId || !seasonId || review.status !== 'forwarded' || payload.id !== key) return [];
    const snapshotUnit = text(payload.schoolReviewUnitId);
    if (snapshotUnit && normalizeCanonicalUnitId(snapshotUnit) !== normalizeCanonicalUnitId(unitId)) return [];
    return [{
      kind: 'portal', id: key, code: key, seasonId, batchId, unitId,
      isCityReview: portalCity[track].has(String(payload.status)),
      submittedRevision: revision(payload.submittedRevision ?? review.submittedRevision),
      label: track === 'COLLECTIVE' ? text(payload.collectiveName) : text(payload.nomineeName) ?? text(payload.nominationTitle),
      studentCode: text(payload.studentId), portal: payload,
    }];
  });
}

// Apply identical forwarding, season and unit checks for both the inbox and single-file actions.
// Fetch each backing store in bulk instead of making one request per explanation.
export async function findSchoolCityTargets(
  tx: RevisionTx, track: SchoolForwardingTrack, keys: string[], lock = false, includePayload = lock,
): Promise<SchoolCityTarget[]> {
  if (!keys.length) return [];
  const [{ hasPortal }] = await tx.$queryRaw<Array<{ hasPortal: boolean }>>`
    SELECT to_regclass('portal_persistent_records') IS NOT NULL AS "hasPortal"
  `;
  const sources = track === 'INDIVIDUAL' ? await individualSources(tx, keys, lock, hasPortal, includePayload)
    : [...(track === 'COLLECTIVE' ? await collectiveSources(tx, keys, lock) : []),
      ...(hasPortal ? await programSources(tx, track, keys, lock, includePayload) : [])];
  if (!sources.length) return [];
  type Batch = { id: string; schoolReviewUnitId: string; selectedApplicationIds: unknown;
    season: SchoolCitySeason; schoolReviewUnit: { officialName: string } };
  const batches: Batch[] = await tx.schoolForwardingBatch.findMany({
    where: {
      id: { in: [...new Set(sources.map(s => s.batchId))] }, track, status: 'FORWARDED', submittedAt: { not: null },
      schoolReviewUnit: { isActive: true },
    },
    select: {
      id: true, schoolReviewUnitId: true, selectedApplicationIds: true,
      schoolReviewUnit: { select: { officialName: true } },
      season: { select: { id: true, isActive: true, schoolForwardingDeadline: true } },
    },
  });
  const byId = new Map(batches.map(b => [b.id, {
    ...b, selection: new Set(Array.isArray(b.selectedApplicationIds) ? b.selectedApplicationIds : []),
  }]));
  return sources.flatMap((source): SchoolCityTarget[] => {
    const batch = byId.get(source.batchId);
    if (!batch || batch.season.id !== source.seasonId || batch.schoolReviewUnitId !== source.unitId ||
        !(batch.selection.has(source.id) || batch.selection.has(source.code))) return [];
    return [{
      source, track, season: batch.season, unitId: batch.schoolReviewUnitId,
      unitName: batch.schoolReviewUnit.officialName, batchId: batch.id,
      applicationId: track === 'INDIVIDUAL' ? source.code : source.id, submittedRevision: source.submittedRevision,
      isCityReview: source.isCityReview, applicantLabel: source.label,
    }];
  });
}

// City and unit views must not choose one record arbitrarily when a code and ID collide.
// Finalization guards still check the entire set of possible targets.
export function indexSchoolCityTargets(targets: SchoolCityTarget[]) {
  const index = new Map<string, SchoolCityTarget | null>();
  for (const target of targets) {
    for (const key of new Set([target.source.code, target.source.id])) {
      index.set(key, index.has(key) ? null : target);
    }
  }
  return index;
}

export async function findSchoolCityTarget(
  tx: RevisionTx, track: SchoolForwardingTrack, key: string, lock = false,
): Promise<SchoolCityTarget | null> {
  const targets = await findSchoolCityTargets(tx, track, [key], lock);
  return indexSchoolCityTargets(targets).get(key) ?? null;
}
