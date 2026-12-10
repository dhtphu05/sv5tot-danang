import { submittedRevisionOf, type RevisionApplication } from './revisionTypes';
import { canUseApplicationRevision, isApplicationRevisionEnabled } from './revisionPolicy';

const knownSeasons = new Map<string, string>();

export function rememberIndividualRevisionSeason(applicationId: string, seasonId: string): void {
  if (applicationId && seasonId) knownSeasons.set(applicationId, seasonId);
}

export function isProtectedIndividualSnapshot(app?: RevisionApplication): boolean {
  if (!app || !(app.submittedAt || app.submittedToSchoolAt)) return false;
  if (submittedRevisionOf(app) > 1 || app.revisionReviewStartedAt || app.lastUnitAmendment || app.unitPortalWriteVersion) return true;
  const seasonId = knownSeasons.get(app.applicationId);
  return Boolean(seasonId && app.schoolReviewUnitId &&
    (isApplicationRevisionEnabled('individual', seasonId, app.schoolReviewUnitId) ||
      canUseApplicationRevision(process.env.UNIT_AMENDMENTS_ALLOWLIST, { track: 'individual', seasonId, unitId: app.schoolReviewUnitId })));
}
