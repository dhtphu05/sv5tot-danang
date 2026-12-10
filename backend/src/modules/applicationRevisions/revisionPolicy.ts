import type { AwardSeasonDto } from '../seasons/season.types';
import type { RevisionTrack } from './revisionTypes';

type RevisionWindow = Pick<AwardSeasonDto, 'isActive' | 'individualSubmissionStart' | 'individualSubmissionEnd' |
  'collectiveSubmissionStart' | 'collectiveSubmissionEnd'>;

export function canUseApplicationRevision(
  allowlist: string | undefined,
  dossier: { track: RevisionTrack; seasonId: string; unitId: string }
): boolean {
  if (!dossier.seasonId || !dossier.unitId) return false;
  const entry = [dossier.track, dossier.seasonId, dossier.unitId].join(':');
  return (allowlist ?? '').split(';').some((configured) => configured.trim() === entry);
}

export function isApplicationRevisionEnabled(track: RevisionTrack, seasonId: string, unitId: string): boolean {
  return canUseApplicationRevision(process.env.APPLICATION_REVISIONS_ALLOWLIST, { track, seasonId, unitId });
}

export function getRevisionWindowReason(track: RevisionTrack, season: RevisionWindow | null, now: Date) {
  if (!season?.isActive) return 'INACTIVE_SEASON';
  const individual = track === 'individual';
  const start = new Date(individual ? season.individualSubmissionStart : season.collectiveSubmissionStart).getTime();
  const end = new Date(individual ? season.individualSubmissionEnd : season.collectiveSubmissionEnd).getTime();
  const time = now.getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end) || !(start <= time && time <= end)) {
    return individual ? 'INDIVIDUAL_SUBMISSION_WINDOW_CLOSED' : 'COLLECTIVE_SUBMISSION_WINDOW_CLOSED';
  }
  return null;
}
