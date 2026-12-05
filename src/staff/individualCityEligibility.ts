import { isApplicationForwardedToCityScope } from './committeeSelectors';
import type { StaffApplicationRecord } from './types';

export function isIndividualAtCityForReview(app: StaffApplicationRecord): boolean {
  if (app.cityReviewReadOnly) return false;
  if (app.schoolPreliminaryStatus === 'forwarded_to_city' || app.schoolReviewSummary?.isForwardedToCity) {
    return true;
  }
  if (app.currentReviewStage === 'SCHOOL' || app.schoolPreliminaryStatus) return false;
  return isApplicationForwardedToCityScope(app);
}

export function canCityOfficerListIndividual(app: StaffApplicationRecord): boolean {
  return app.cityReviewReadOnly === true || isIndividualAtCityForReview(app);
}
