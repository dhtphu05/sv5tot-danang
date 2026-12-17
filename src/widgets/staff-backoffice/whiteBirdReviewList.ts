import { formatVietnamTimestampVi } from '@5tot/contracts';
import {
  WHITE_BIRD_CATEGORIES,
  type WhiteBirdApplication,
  type WhiteBirdApplicationStatus,
  type WhiteBirdCategory,
  type WhiteBirdRequirementJudgment,
} from '../../components/white-bird/whiteBirdTypes';
import { generateXlsxBinary } from '../../staff/exportService';
import {
  isWhiteBirdWaitingForSchoolTransfer,
  WAITING_FOR_SCHOOL_TRANSFER_LABEL,
} from '../../staff/programCityEligibility';
import type { StaffUser } from '../../staff/types';

export type WhiteBirdReviewListStatus = WhiteBirdApplicationStatus | 'waiting_for_transfer';

type WhiteBirdReviewListFilters = {
  searchQuery: string;
  category: WhiteBirdCategory | 'ALL';
  status: WhiteBirdReviewListStatus | 'ALL';
};

export const WHITE_BIRD_REVIEW_STATUS_LABELS: Record<WhiteBirdReviewListStatus, string> = {
  draft: 'Bản nháp',
  school_review: 'Đang sơ tuyển cấp đơn vị',
  waiting_for_transfer: WAITING_FOR_SCHOOL_TRANSFER_LABEL,
  submitted: 'Thành phố mới tiếp nhận',
  under_review: 'Đang thẩm định cấp Thành phố',
  supplement_requested: 'Đã yêu cầu SV bổ sung',
  supplement_returned: 'SV đã gửi bổ sung · Chờ xét lại',
  awaiting_committee: 'Chờ Hội đồng Thành phố quyết định',
  recognized: 'Đạt Giải thưởng 9/1',
  not_recognized: 'Chưa đạt Giải thưởng',
};

const JUDGMENT_LABELS: Record<WhiteBirdRequirementJudgment, string> = {
  not_reviewed: 'Chưa thẩm định',
  approved: 'Đạt',
  needs_supplement: 'Cần bổ sung',
  rejected: 'Không đạt',
};

const XLSX_COLUMNS = [
  { key: 'stt', label: 'STT', excelWidth: 6 },
  { key: 'id', label: 'Mã hồ sơ', excelWidth: 28 },
  { key: 'nominationTitle', label: 'Tên đề cử', excelWidth: 50 },
  { key: 'category', label: 'Hạng mục', excelWidth: 40 },
  { key: 'nomineeName', label: 'Cá nhân / tập thể được đề cử', excelWidth: 34 },
  { key: 'nomineeType', label: 'Loại đề cử', excelWidth: 19 },
  { key: 'studentId', label: 'MSSV', excelWidth: 17 },
  { key: 'institutionName', label: 'Cơ sở đào tạo', excelWidth: 44 },
  { key: 'facultyName', label: 'Khoa / viện', excelWidth: 29 },
  { key: 'className', label: 'Lớp', excelWidth: 17 },
  { key: 'reviewUnit', label: 'Đơn vị sơ tuyển', excelWidth: 38 },
  { key: 'status', label: 'Trạng thái', excelWidth: 33 },
  { key: 'submittedAt', label: 'Nộp cho đơn vị', excelWidth: 23 },
  { key: 'forwardedAt', label: 'Chuyển Thành phố', excelWidth: 23 },
  { key: 'wb01', label: 'Thẩm định WB01', excelWidth: 19 },
  { key: 'wb02', label: 'Thẩm định WB02', excelWidth: 19 },
  { key: 'wb03', label: 'Thẩm định WB03', excelWidth: 19 },
  { key: 'reviewer', label: 'Cán bộ đã thẩm định', excelWidth: 28 },
  { key: 'reviewedAt', label: 'Thời điểm thẩm định', excelWidth: 23 },
];

export function getWhiteBirdReviewListStatus(app: WhiteBirdApplication): WhiteBirdReviewListStatus {
  return isWhiteBirdWaitingForSchoolTransfer(app) ? 'waiting_for_transfer' : app.status;
}

export function filterWhiteBirdReviewList(
  applications: readonly WhiteBirdApplication[],
  { searchQuery, category, status }: WhiteBirdReviewListFilters,
): WhiteBirdApplication[] {
  const query = searchQuery.trim().toLowerCase();
  return applications.filter((app) => {
    if (category !== 'ALL' && app.category !== category) return false;
    if (status !== 'ALL' && getWhiteBirdReviewListStatus(app) !== status) return false;
    return !query || [
      app.id, app.nominationTitle, app.nomineeName, app.studentId, app.institutionName, app.facultyName,
    ].join(' ').toLowerCase().includes(query);
  });
}

export function generateWhiteBirdReviewListXlsx({
  applications,
  filters,
  exporter,
  exportedAt,
  schoolYear,
}: {
  applications: readonly WhiteBirdApplication[];
  filters: WhiteBirdReviewListFilters;
  exporter: StaffUser;
  exportedAt: Date;
  schoolYear: string;
}): Uint8Array {
  const rows = applications.map((app) => {
    const status = getWhiteBirdReviewListStatus(app);
    const submittedAt = app.schoolReview?.submittedAt || app.submittedAt;
    const forwardedAt = status === 'waiting_for_transfer' ? undefined : app.schoolReview?.forwardedAt;
    return {
      id: app.id,
      nominationTitle: app.nominationTitle,
      category: WHITE_BIRD_CATEGORIES[app.category].shortName,
      nomineeName: app.nomineeName,
      nomineeType: app.nomineeType === 'INDIVIDUAL' ? 'Cá nhân' : 'Tập thể / Nhóm',
      studentId: app.studentId,
      institutionName: app.institutionName,
      facultyName: app.facultyName,
      className: app.className,
      reviewUnit: app.schoolReviewUnitName || app.schoolReviewUnitId,
      status: WHITE_BIRD_REVIEW_STATUS_LABELS[status],
      submittedAt: submittedAt ? formatVietnamTimestampVi(submittedAt) : '',
      forwardedAt: forwardedAt ? formatVietnamTimestampVi(forwardedAt) : '',
      wb01: JUDGMENT_LABELS[app.wb01Judgment ?? 'not_reviewed'],
      wb02: JUDGMENT_LABELS[app.wb02Judgment ?? 'not_reviewed'],
      wb03: JUDGMENT_LABELS[app.wb03Judgment ?? 'not_reviewed'],
      reviewer: app.reviewedByOfficerName,
      reviewedAt: app.reviewedAt ? formatVietnamTimestampVi(app.reviewedAt) : '',
    };
  });
  return generateXlsxBinary({
    report: { label: 'Danh sách hồ sơ Giải thưởng 9/1' },
    columns: XLSX_COLUMNS,
    rows,
    scopeLabel: `Danh sách theo bộ lọc (${rows.length} hồ sơ)`,
    filterSummaryLabel: [
      `Tìm kiếm: ${filters.searchQuery.trim() || 'Tất cả'}`,
      `Hạng mục: ${filters.category === 'ALL' ? 'Tất cả' : WHITE_BIRD_CATEGORIES[filters.category].shortName}`,
      `Trạng thái: ${filters.status === 'ALL' ? 'Tất cả' : WHITE_BIRD_REVIEW_STATUS_LABELS[filters.status]}`,
    ].join(' · '),
    exporter,
    exportedAt: formatVietnamTimestampVi(exportedAt),
    schoolYear,
  });
}
