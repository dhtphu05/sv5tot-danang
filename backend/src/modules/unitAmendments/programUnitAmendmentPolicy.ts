import { ApiError } from '../../shared/errors/apiError';
import type { ProgramSchoolReview } from '../schoolReviews/programSchoolReview.policy';
import type { UnitAmendmentRequest } from './unitAmendmentTypes';

type Officer = { id: string; name: string; unitId?: string };

export function isOpenProgramUnitReview(review: ProgramSchoolReview | null | undefined): boolean {
  return Boolean(review && ['pending', 'supplement_requested', 'supplement_returned'].includes(review.status) &&
    review.seasonId && review.unitId && Number.isSafeInteger(review.version) && review.version > 0 &&
    Number.isFinite(Date.parse(review.submittedAt)) && review.criteria &&
    !review.concludedAt && !review.forwardingBatchId && !review.forwardedAt);
}

export function openProgramUnitRequests(review: ProgramSchoolReview | null | undefined): UnitAmendmentRequest[] {
  const pending = review?.supplement;
  if (review?.status !== 'supplement_requested' || !pending || pending.respondedAt || pending.resolvedAt ||
      !pending.requestedAt || !Array.isArray(pending.criteria) || !pending.criteria.length) return [];
  return [{ id: pending.requestedAt, criteria: [...pending.criteria], note: pending.note }];
}

export function applyProgramUnitAmendment(
  review: ProgramSchoolReview,
  changedCriteria: readonly string[],
  closedRequestIds: readonly string[],
  submittedRevision: number,
  updatedAt: string,
  officer: Officer,
  unitName?: string,
): ProgramSchoolReview {
  if (!isOpenProgramUnitReview(review)) {
    throw ApiError.conflict('Hồ sơ đã kết luận hoặc đã chuyển cấp.', 'UNIT_AMENDMENT_UNAVAILABLE');
  }
  if (closedRequestIds.length > 0) {
    const [openRequest] = openProgramUnitRequests(review);
    if (closedRequestIds.length !== 1 || closedRequestIds[0] !== openRequest?.id) {
      throw ApiError.conflict('Yêu cầu bổ sung đã thay đổi. Vui lòng tải lại hồ sơ.', 'UNIT_AMENDMENT_REQUEST_CONFLICT');
    }
  }
  const affected = new Set(changedCriteria);
  const recheck = new Set(review.recheckCriteria);
  const retained = Object.fromEntries(Object.entries(review.criteria).filter(([code]) => {
    if (!affected.has(code)) return true;
    recheck.add(code);
    return false;
  }));
  const next: ProgramSchoolReview = {
    ...review,
    status: closedRequestIds.length ? 'pending' : review.status,
    criteria: retained,
    recheckCriteria: [...recheck],
    version: review.version + 1,
    submittedRevision,
    startedAt: review.startedAt ?? updatedAt,
  };
  if (closedRequestIds.length && review.supplement) {
    next.supplement = {
      ...review.supplement, resolvedAt: updatedAt, resolvedByUserId: officer.id,
      resolvedByName: officer.name, resolvedByUnitId: officer.unitId, resolvedByUnitName: unitName,
    };
  }
  return next;
}
