import { CRITERIA_DEFINITIONS_LIST } from '../../demo/fixtures/criteriaDefinitions';
import type { StudentProfileDto } from '../../entities/application/studentApplicationTypes';
import { criterionOutcome } from '../criteriaProgress';
import type { StaffCriterionReviewSummary, StaffUser } from '../types';
import { cityResult, detailedWorkbook, downloadDetailedExcel, loadPortalRows, numbered } from './detailedExport';

type Declaration = { value?: string; detail?: string; organizer?: string; duration?: string };
type Review = Pick<StaffCriterionReviewSummary, 'conclusion' | 'noteSummary'> & {
  criterionId: string;
  status: StaffCriterionReviewSummary['status'] | 'pass' | 'fail';
};

export interface IndividualExportDossier {
  applicationId: string;
  profile: Partial<StudentProfileDto>;
  schoolReviewUnitName?: string;
  cityReviewReadOnly?: boolean;
  criteriaReview?: Review[];
  criteria: Array<{
    id: string;
    requirements: Array<{ id: string; code?: string; declarations: Declaration[] }>;
  }>;
  otherAchievements: Declaration[];
}

const columns = [
  { key: 'stt', label: 'STT', excelWidth: 7 },
  { key: 'fullName', label: 'Họ và tên', excelWidth: 29 },
  { key: 'studentCode', label: 'MSSV', excelWidth: 19 },
  { key: 'institutionName', label: 'Trường đào tạo', excelWidth: 42 },
  { key: 'progress', label: 'Thẩm định cấp Thành phố', excelWidth: 29 },
  { key: 'failed', label: 'Tiêu chí không đạt', excelWidth: 26 },
  { key: 'gender', label: 'Giới tính', excelWidth: 12 },
  { key: 'dateOfBirth', label: 'Ngày sinh', excelWidth: 16 },
  { key: 'ethnicity', label: 'Dân tộc', excelWidth: 15 },
  { key: 'homeProvince', label: 'Quê quán', excelWidth: 25 },
  { key: 'facultyName', label: 'Khoa / Viện / Ngành', excelWidth: 34 },
  { key: 'className', label: 'Lớp, khóa', excelWidth: 23 },
  { key: 'academicYearNumber', label: 'Sinh viên năm thứ', excelWidth: 21 },
  { key: 'educationLevel', label: 'Trình độ đào tạo', excelWidth: 24 },
  { key: 'unionPosition', label: 'Chức vụ Đoàn, Hội', excelWidth: 32 },
  { key: 'politicalStatus', label: 'Diện tổ chức chính trị', excelWidth: 26 },
  { key: 'phoneNumber', label: 'Số điện thoại', excelWidth: 19 },
  { key: 'email', label: 'Email', excelWidth: 35 },
  { key: 'schoolReviewUnitName', label: 'Đơn vị sơ tuyển', excelWidth: 36 },
  { key: 'applicationId', label: 'Mã hồ sơ', excelWidth: 33 },
  ...CRITERIA_DEFINITIONS_LIST.map(({ id, name }) => ({ key: id, label: name, excelWidth: 75 })),
  { key: 'otherAchievements', label: 'Thành tích khác', excelWidth: 75 },
];

function declarationsText(items: Declaration[]) {
  return numbered(items.map(({ value, detail, organizer, duration }) => {
    const content = String(value ?? '').trim();
    const extra = String(detail ?? '').trim();
    const title = content && extra && extra !== content ? `${content} (${extra})` : content || extra;
    return [title, organizer, duration].filter(Boolean).join(' · ');
  }));
}

function detailedRow(app: IndividualExportDossier) {
  const results = CRITERIA_DEFINITIONS_LIST.map(({ id, name }) => {
    const review = app.criteriaReview?.find(item => item.criterionId === id);
    const status = review?.status;
    const outcome = status === 'pass' || status === 'fail'
      ? review?.conclusion ?? status
      : criterionOutcome({ ...review, status: status ?? 'not_reviewed' });
    return { name, outcome };
  });
  const declarations = CRITERIA_DEFINITIONS_LIST.map(({ id, groups }) => {
    const requirements = app.criteria.find(item => item.id === id)?.requirements ?? [];
    const order = groups.flatMap(group => group.requirements);
    const rank = (req: typeof requirements[number]) => {
      const index = order.findIndex(item => item.id === req.id || item.code === req.code || item.code === req.id);
      return index < 0 ? order.length : index;
    };
    const items = [...requirements].sort((a, b) => rank(a) - rank(b)).flatMap(req => req.declarations);
    return [id, declarationsText(items)];
  });
  return {
    ...app.profile,
    applicationId: app.applicationId,
    schoolReviewUnitName: app.schoolReviewUnitName,
    ...cityResult(app.cityReviewReadOnly, results),
    ...Object.fromEntries(declarations),
    otherAchievements: declarationsText(app.otherAchievements),
  };
}

export function buildIndividualDetailedWorkbook(
  applications: IndividualExportDossier[], exporter: StaffUser, schoolYear?: string
) {
  return detailedWorkbook('Sinh viên 5 tốt cá nhân', [5], columns, applications.map(detailedRow), exporter, schoolYear);
}

export function downloadIndividualDetailedExcel(exporter: StaffUser, schoolYear: string) {
  return downloadDetailedExcel(exporter, schoolYear, 'SV5T_CaNhan',
    () => loadPortalRows<IndividualExportDossier>('individual/city-export'), buildIndividualDetailedWorkbook);
}
