import type { StudentApplicationData } from './studentApplicationTypes';

export function isStudentApplicationDraft(
  application: Pick<StudentApplicationData, 'status' | 'schoolPreliminaryStatus' | 'reviewStage' | 'submittedAt' | 'submittedToSchoolAt' | 'submittedRevision'>
): boolean {
  if (application.submittedAt || application.submittedToSchoolAt || (application.submittedRevision ?? 1) > 1 ||
    application.reviewStage === 'CITY' || application.reviewStage === 'COMPLETED') return false;
  const status = application.status?.trim() ?? '';
  const schoolStatus = application.schoolPreliminaryStatus?.trim() ?? '';
  return ['', 'draft', 'Đang hoàn thiện', 'Đang hoàn thiện hồ sơ', 'Chưa bắt đầu'].includes(status) &&
    ['', 'draft', 'school_not_submitted', 'NOT_SUBMITTED'].includes(schoolStatus);
}
