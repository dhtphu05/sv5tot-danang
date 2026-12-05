interface ProgramApplication {
  status?: string;
  schoolReview?: { status?: string; forwardingBatchId?: string };
  cityReviewReadOnly?: boolean;
}

export const WAITING_FOR_SCHOOL_TRANSFER_LABEL = 'Chờ Trường chuyển giao';

const COLLECTIVE_CITY_STATUSES = new Set([
  'unit_confirmed_and_forwarded',
  'city_unassigned',
  'city_assigned',
  'city_in_review',
  'city_under_review',
  'city_supplement_pending',
  'city_supplement_requested',
  'city_supplement_returned',
  'city_review_completed',
  'committee_pending',
  'finalized',
  'published',
]);

const WHITE_BIRD_CITY_STATUSES = new Set([
  'submitted',
  'under_review',
  'supplement_requested',
  'supplement_returned',
  'awaiting_committee',
  'recognized',
  'not_recognized',
]);

function isAtCity(application: ProgramApplication, statuses: ReadonlySet<string>): boolean {
  if (application.cityReviewReadOnly || !application.status || !statuses.has(application.status)) return false;
  const review = application.schoolReview;
  return !review || (review.status === 'forwarded' && Boolean(review.forwardingBatchId));
}

export function isCollectiveCityEligible(application: ProgramApplication): boolean {
  return isAtCity(application, COLLECTIVE_CITY_STATUSES);
}

export function isWhiteBirdCityEligible(application: ProgramApplication): boolean {
  return isAtCity(application, WHITE_BIRD_CITY_STATUSES);
}

export function isCollectiveWaitingForSchoolTransfer(application: ProgramApplication): boolean {
  return application.cityReviewReadOnly === true && (
    application.status === 'school_review' || application.status === 'submitted_for_unit_confirmation' ||
    application.status === 'returned_for_correction'
  );
}

export function isWhiteBirdWaitingForSchoolTransfer(application: ProgramApplication): boolean {
  return application.cityReviewReadOnly === true && application.status === 'school_review';
}
