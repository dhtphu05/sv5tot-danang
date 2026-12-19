import type { SchoolForwardingTrack } from '../schoolReviews/schoolForwardingBatch.types';
import { dbManager } from '../../shared/database/prismaClient';
import { ApiError } from '../../shared/errors/apiError';
import type { RevisionTx } from '../applicationRevisions/revisionTypes';
import { findSchoolCityWindow, readSchoolCityWindows } from './policy';
import { findSchoolCityTargets } from './targets';

export function schoolCityExplanationsConfigured(track: SchoolForwardingTrack): boolean {
  return readSchoolCityWindows().some((window) => window.track === track);
}

export async function assertLegacyCitySupplementAllowed(
  tx: RevisionTx | undefined,
  track: SchoolForwardingTrack,
  applicationId: string,
  evidenceId?: string,
): Promise<void> {
  const windows = readSchoolCityWindows().filter((window) => window.track === track);
  if (!windows.length) return;
  const db = tx ?? await dbManager.getClient();
  const keys = [applicationId];
  // Old aliases carry the sample code. Protect the actual forwarded dossier that still links the file.
  if (track === 'INDIVIDUAL' && applicationId === 'APP-2026-DN-00142' && evidenceId) {
    const linked = await db.$queryRaw`
      SELECT a."applicationCode" AS code
      FROM "IndividualApplication" a
      JOIN portal_persistent_records p ON p.collection = 'student_application' AND p.record_key = a."applicationCode"
      WHERE a."forwardingBatchId" IS NOT NULL AND (
        jsonb_path_exists(p.payload, 'lax $.**.evidenceFiles[*] ? (@.id == $file)', jsonb_build_object('file', ${evidenceId}::text))
        OR jsonb_path_exists(p.payload, 'lax $.**.evidence[*] ? (@.id == $file)', jsonb_build_object('file', ${evidenceId}::text))
      )
    ` as Array<{ code: string }>;
    keys.push(...linked.map(row => row.code));
  }
  const targets = await findSchoolCityTargets(db, track, keys, Boolean(tx), false);
  if (!targets.some((target) => {
    const window = findSchoolCityWindow(windows, target.season, track, target.unitId);
    return window && new Date() >= window.opensAt;
  })) return;
  throw ApiError.conflict(
    'Minh chứng của hồ sơ đã chuyển được giữ nguyên. Cấp trường giải trình trực tiếp trên hồ sơ khi Thành phố yêu cầu.',
    'SCHOOL_CITY_EXPLANATION_EVIDENCE_LOCKED',
  );
}

export async function assertSchoolCityExplanationsComplete(
  tx: RevisionTx | undefined,
  track: SchoolForwardingTrack,
  applicationId: string | string[],
): Promise<void> {
  const windows = readSchoolCityWindows().filter((window) => window.track === track);
  if (!windows.length) return;
  if (!tx) {
    const db = await dbManager.getClient();
    return db.$transaction((transaction) => assertSchoolCityExplanationsComplete(transaction, track, applicationId));
  }
  // Same dossier lock as request creation. Expiry ends the school's response period only.
  const keys = Array.isArray(applicationId) ? applicationId : [applicationId];
  const targets = (await findSchoolCityTargets(tx, track, keys, true, false))
    .filter((target) => findSchoolCityWindow(windows, target.season, track, target.unitId));
  if (!targets.length) return;
  const pending = await tx.schoolCityExplanation.findFirst({
    where: {
      track,
      OR: targets.map((target) => ({
        applicationId: target.applicationId,
        seasonId: target.season.id,
        forwardingBatchId: target.batchId,
        schoolReviewUnitId: target.unitId,
        submittedRevision: target.submittedRevision,
      })),
      status: { in: ['REQUESTED', 'RESPONDED'] },
    },
    select: { id: true },
  });
  if (pending) {
    throw ApiError.conflict(
      'Hồ sơ còn yêu cầu giải trình cần xử lý trước khi trình Hội đồng.',
      'SCHOOL_CITY_EXPLANATION_PENDING_REVIEW',
    );
  }
}
