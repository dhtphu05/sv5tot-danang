import { submittedRevisionOf, type RevisionApplication } from './revisionTypes';
import { canUseApplicationRevision, isApplicationRevisionEnabled } from './revisionPolicy';

const knownSeasons = new Map<string, string>();
const individualReviewStages = ['SCHOOL', 'CITY', 'COMMITTEE', 'COMPLETED'];

export function isNewerIndividualSubmission(
  current: RevisionApplication | undefined,
  incoming: RevisionApplication
): boolean {
  const currentVersion = submittedRevisionOf(current ?? {});
  const incomingVersion = submittedRevisionOf(incoming);
  if (incomingVersion !== currentVersion) return incomingVersion > currentVersion;
  // An explicit city recall legitimately moves the same submission back from committee.
  if ((incoming.cityReviewCycle ?? 0) !== (current?.cityReviewCycle ?? 0)) {
    return (incoming.cityReviewCycle ?? 0) > (current?.cityReviewCycle ?? 0);
  }
  if (!(incoming.submittedToSchoolAt || incoming.submittedAt)) return false;
  return !(current?.submittedToSchoolAt || current?.submittedAt) ||
    individualReviewStages.indexOf(incoming.reviewStage) > individualReviewStages.indexOf(current.reviewStage);
}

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
