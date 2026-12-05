import { ApiError } from '../../shared/errors/apiError';
import type { IndividualApplicationDto } from './individualApplication.types';

type IndividualSubmissionState = Pick<
  IndividualApplicationDto,
  'currentReviewStage' | 'schoolPreliminaryStatus' | 'schoolForwardedAt' | 'submittedToSchoolAt'
>;

export function isIndividualDossierAtCity(application: IndividualSubmissionState): boolean {
  return Boolean(application.schoolForwardedAt) ||
    (application.schoolPreliminaryStatus === 'FORWARDED_TO_CITY' &&
      ['CITY_REVIEW', 'COMMITTEE_FINALIZATION', 'COMPLETED'].includes(application.currentReviewStage));
}

export function isSubmittedIndividualDossier(application: IndividualSubmissionState): boolean {
  return isIndividualDossierAtCity(application) ||
    Boolean(application.submittedToSchoolAt) ||
    (application.currentReviewStage === 'SCHOOL_PRELIMINARY' &&
      application.schoolPreliminaryStatus !== 'NOT_SUBMITTED');
}

export function assertIndividualDossierAtCity(application: IndividualSubmissionState): void {
  if (!isIndividualDossierAtCity(application)) {
    throw ApiError.forbidden('Hồ sơ đang chờ Trường chuyển giao.', 'INDIVIDUAL_NOT_FORWARDED_TO_CITY');
  }
}
