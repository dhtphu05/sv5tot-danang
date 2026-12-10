import { uploadScopedRevisionEvidence, type RevisionTrack } from './revisionEvidence';
import type { ApplicationEvidence } from './studentApplicationTypes';

export function uploadUnitAmendmentEvidence(
  track: RevisionTrack,
  applicationId: string,
  criterionId: string,
  file: File
): Promise<ApplicationEvidence> {
  return uploadScopedRevisionEvidence('unit-amendment-evidence', track, applicationId, criterionId, file);
}
