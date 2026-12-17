import { getCollectiveReviewProgress } from '../collective/collectiveReviewOperations';
import {
  COLLECTIVE_STATUS_LABELS,
  COLLECTIVE_TYPE_LABELS,
  type CityRequirementJudgment,
  type CollectiveApplication,
} from '../collectiveTypes';
import { isRelationalCityCollective } from '../components/review/relationalCollectiveCity';
import {
  isCollectiveWaitingForSchoolTransfer,
  WAITING_FOR_SCHOOL_TRANSFER_LABEL,
} from '../programCityEligibility';
import type { StaffUser } from '../types';
import { generateXlsxBinary, triggerBrowserDownload } from './exportGenerators';

export const COLLECTIVE_LIST_STATUS_OPTIONS = [
  'city_unassigned',
  'city_assigned',
  'city_in_review',
  'city_supplement_pending',
  'city_supplement_returned',
  'city_review_completed',
  'committee_pending',
  'finalized',
  'published',
] as const;

export function collectiveListStatus(app: CollectiveApplication): string {
  if (isCollectiveWaitingForSchoolTransfer(app)) return 'waiting_school_transfer';
  switch (app.status) {
    case 'unit_confirmed_and_forwarded':
      return 'city_unassigned';
    case 'city_under_review':
      return 'city_in_review';
    case 'city_assigned':
      return getCollectiveReviewProgress(app).reviewedRequirementsCount > 0 ? 'city_in_review' : app.status;
    case 'city_supplement_requested':
      return 'city_supplement_pending';
    default:
      return app.status;
  }
}

export function collectiveListStatusLabel(status: string): string {
  if (status === 'all') return 'Tất cả trạng thái';
  if (status === 'waiting_school_transfer') return WAITING_FOR_SCHOOL_TRANSFER_LABEL;
  if (status === 'city_unassigned') return 'Thành phố tiếp nhận';
  if (status === 'city_assigned') return 'Chờ xét';
  if (status === 'city_in_review') return 'Đang xét';
  if (status === 'city_supplement_pending') return 'Cần bổ sung';
  if (status === 'city_supplement_returned') return 'Đã nhận bổ sung';
  if (status === 'city_review_completed') return 'Đã hoàn tất xét';
  return COLLECTIVE_STATUS_LABELS[status] || status;
}

export function filterCollectiveList(
  applications: CollectiveApplication[],
  filters: { searchQuery: string; statusFilter: string; institutionFilter?: string }
): CollectiveApplication[] {
  const query = filters.searchQuery.trim().toLowerCase();
  return applications.filter((app) =>
    (filters.statusFilter === 'all' || collectiveListStatus(app) === filters.statusFilter) &&
    (!filters.institutionFilter || filters.institutionFilter === 'all' || app.institutionId === filters.institutionFilter) &&
    (!query || [app.collectiveName, app.institutionName, app.academicYear, collectiveApplicationCode(app), app.id]
      .some((value) => value?.toLowerCase().includes(query)))
  );
}

function collectiveApplicationCode(app: CollectiveApplication): string {
  return app.applicationCode || (isRelationalCityCollective(app) ? app.relationalCityRecord.applicationCode : app.id);
}

const judgmentLabels: Record<CityRequirementJudgment, string> = {
  not_reviewed: 'Chưa xét',
  reviewing: 'Đang xét',
  suitable: 'Đạt',
  passed: 'Đạt',
  unsuitable: 'Không đạt',
  failed: 'Không đạt',
  needs_supplement: 'Cần bổ sung',
  needs_consideration: 'Cần xem xét thêm',
};

const columns = [
  { key: 'stt', label: 'STT', excelWidth: 7 },
  { key: 'applicationId', label: 'Mã hồ sơ', excelWidth: 30 },
  { key: 'collectiveName', label: 'Tên tập thể', excelWidth: 40 },
  { key: 'collectiveType', label: 'Loại hình', excelWidth: 22 },
  { key: 'institutionName', label: 'Trường / đơn vị đào tạo', excelWidth: 40 },
  { key: 'facultyName', label: 'Khoa / Viện', excelWidth: 25 },
  { key: 'schoolReviewUnit', label: 'Đơn vị sơ tuyển', excelWidth: 36 },
  { key: 'academicYear', label: 'Năm học', excelWidth: 14 },
  { key: 'representativeName', label: 'Người đại diện', excelWidth: 29 },
  { key: 'representativeStudentCode', label: 'MSSV người đại diện', excelWidth: 22 },
  { key: 'status', label: 'Trạng thái', excelWidth: 30 },
  { key: 'officerName', label: 'Cán bộ phụ trách', excelWidth: 28 },
  { key: 'submittedAt', label: 'Ngày nộp hồ sơ', excelWidth: 24 },
  { key: 'forwardedAt', label: 'Ngày chuyển Thành phố', excelWidth: 24 },
  { key: 'reviewProgress', label: 'Tiến độ xét tiêu chí', excelWidth: 21 },
  { key: 'evidenceCount', label: 'Số minh chứng', excelWidth: 17 },
  { key: 'tt01', label: 'TT01', excelWidth: 21 },
  { key: 'tt02', label: 'TT02', excelWidth: 21 },
  { key: 'tt03', label: 'TT03', excelWidth: 21 },
  { key: 'tt04', label: 'TT04', excelWidth: 21 },
];

function formatCollectiveExportDate(value?: string): string {
  if (!value) return '—';
  // Legacy dates are already display strings, such as "15/12/2026".
  if (!/^\d{4}-\d{2}-\d{2}T/.test(value)) return value;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' });
}

export function buildCollectiveListWorkbook(
  applications: CollectiveApplication[],
  exporter: StaffUser,
  filterSummaryLabel: string,
  schoolYear?: string,
  now = new Date()
): Uint8Array {
  const rows = applications.map((app) => {
    const waiting = isCollectiveWaitingForSchoolTransfer(app);
    const progress = getCollectiveReviewProgress(app);
    const judgment = (code: 'TT01' | 'TT02' | 'TT03' | 'TT04') =>
      waiting ? '—' : judgmentLabels[app.cityRequirementReviews?.[code]?.judgment ?? 'not_reviewed'];
    return {
      applicationId: collectiveApplicationCode(app),
      collectiveName: app.collectiveName,
      collectiveType: COLLECTIVE_TYPE_LABELS[app.collectiveType] || app.collectiveType,
      institutionName: app.institutionName,
      facultyName: app.facultyName,
      schoolReviewUnit: app.schoolReviewUnitName,
      academicYear: app.academicYear,
      representativeName: app.representative?.fullName || app.preparedByUserName,
      representativeStudentCode: app.representative?.studentCode,
      status: collectiveListStatusLabel(collectiveListStatus(app)),
      officerName: app.assignedOfficerName || 'Chưa phân công',
      submittedAt: formatCollectiveExportDate(app.schoolReview?.submittedAt || app.submittedAt),
      forwardedAt: waiting ? '—' : formatCollectiveExportDate(
        app.schoolReview?.forwardedAt || app.submittedDirectlyToCityAt || app.institutionalSignOff?.confirmedAt
      ),
      reviewProgress: waiting ? '—' : `${progress.reviewedRequirementsCount}/${progress.totalRequirementsCount}`,
      evidenceCount: progress.totalEvidenceCount,
      tt01: judgment('TT01'),
      tt02: judgment('TT02'),
      tt03: judgment('TT03'),
      tt04: judgment('TT04'),
    };
  });
  return generateXlsxBinary({
    report: { label: 'Danh sách hồ sơ Tập thể Sinh viên 5 tốt' },
    columns,
    rows,
    scopeLabel: `Danh sách đã lọc (${rows.length} hồ sơ)`,
    filterSummaryLabel,
    exporter,
    exportedAt: now.toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' }),
    schoolYear,
  });
}

export function downloadCollectiveListExcel(
  applications: CollectiveApplication[],
  exporter: StaffUser,
  filterSummaryLabel: string,
  schoolYear?: string
): void {
  const now = new Date();
  const bytes = buildCollectiveListWorkbook(applications, exporter, filterSummaryLabel, schoolYear, now);
  const blob = new Blob([bytes.buffer as ArrayBuffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  triggerBrowserDownload(blob, `DanhSach_TapThe_SV5T_${now.toLocaleDateString('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' })}.xlsx`);
}
