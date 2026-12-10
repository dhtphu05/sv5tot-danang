import { ApiError } from '../../shared/errors/apiError';
import type { AwardSeasonDto } from '../seasons/season.types';
import type { UnitAmendmentRequest } from './unitAmendmentTypes';

type SchoolReviewWindow = Pick<AwardSeasonDto, 'isActive' | 'schoolReviewStartAt' |
  'schoolReviewEndAt' | 'individualSubmissionStart' | 'schoolForwardingDeadline'>;

export function unitAmendmentBlockReason(eligible: boolean, season: SchoolReviewWindow | null, now: Date) {
  if (!eligible) return 'UNIT_AMENDMENT_REVIEW_LOCKED';
  if (!season?.isActive) return 'UNIT_AMENDMENT_T02_CLOSED';
  const opens = new Date(season.schoolReviewStartAt ?? season.individualSubmissionStart).getTime();
  const closes = new Date(season.schoolReviewEndAt ?? season.schoolForwardingDeadline).getTime();
  const time = now.getTime();
  if (!Number.isFinite(opens) || !Number.isFinite(closes) || !(opens <= time && time <= closes)) {
    return 'UNIT_AMENDMENT_T02_CLOSED';
  }
  return null;
}

export function assertUnitAmendmentRequestSelection(
  openRequests: UnitAmendmentRequest[], selectedIds: string[]
): UnitAmendmentRequest[] {
  const selected = new Set(selectedIds);
  const requests = openRequests.filter(({ id }) => selected.has(id));
  if (selected.size !== selectedIds.length || requests.length !== selected.size) {
    throw ApiError.conflict(
      'Yêu cầu bổ sung đã thay đổi. Vui lòng tải lại hồ sơ.',
      'UNIT_AMENDMENT_SUPPLEMENT_CONFLICT'
    );
  }
  return requests;
}
