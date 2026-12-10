import { isDeepStrictEqual } from 'node:util';
import { ApiError } from '../../shared/errors/apiError';
import type { PortalProgramTrack } from '../domainPortal/programSchoolReview.store';
import type { ProgramSchoolReview } from '../schoolReviews/programSchoolReview.policy';
import { isOpenProgramUnitReview } from '../unitAmendments/programUnitAmendmentPolicy';
import type { RevisionApplication } from './revisionTypes';

export const programRevisionRequirementKeys = {
  'white-bird': ['wb01', 'wb02', 'wb03'],
  collective: ['tt01', 'tt02', 'tt03', 'tt04'],
} as const;

function requirementAt(track: PortalProgramTrack, application: RevisionApplication, key: string) {
  return (track === 'collective' ? application[key] ?? application.requirements?.[key] : application.requirements?.[key]) ?? {};
}

export function changedProgramRevisionCriteria(
  track: PortalProgramTrack, official: RevisionApplication, candidate: RevisionApplication,
): string[] {
  const affected = new Set<string>();
  for (const key of programRevisionRequirementKeys[track]) {
    if (!isDeepStrictEqual(requirementAt(track, official, key), requirementAt(track, candidate, key))) {
      affected.add(key.toUpperCase());
    }
  }
  if (track === 'collective') {
    const before02 = requirementAt(track, official, 'tt02');
    const before03 = requirementAt(track, official, 'tt03');
    const next02 = requirementAt(track, candidate, 'tt02');
    const next03 = requirementAt(track, candidate, 'tt03');
    if (before02.totalMembers !== next02.totalMembers ||
        !isDeepStrictEqual(before02.structuredMembers, next02.structuredMembers) ||
        !isDeepStrictEqual(before03.structuredRecognizedMembers, next03.structuredRecognizedMembers)) {
      affected.add('TT02');
      affected.add('TT03');
    }
  }
  return programRevisionRequirementKeys[track].map((key) => key.toUpperCase()).filter((code) => affected.has(code));
}

export function projectProgramStudentRevision(
  review: ProgramSchoolReview,
  changedCriteria: readonly string[],
  version: number,
  now: Date,
): ProgramSchoolReview {
  if (!isOpenProgramUnitReview(review)) {
    throw ApiError.conflict('Hồ sơ đã có kết luận hoặc không còn ở bước xét sơ tuyển.', 'REVISION_REVIEW_STARTED');
  }
  const affected = new Set(changedCriteria);
  const recheck = new Set(review.recheckCriteria);
  const criteria = Object.fromEntries(Object.entries(review.criteria).filter(([code]) => {
    if (!affected.has(code)) return true;
    recheck.add(code);
    return false;
  }));
  return {
    ...review,
    criteria,
    ...(recheck.size > 0 && { recheckCriteria: [...recheck] }),
    version: review.version + 1,
    submittedRevision: version,
    lastResubmittedAt: now.toISOString(),
  };
}
