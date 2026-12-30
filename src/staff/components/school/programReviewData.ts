import { WHITE_BIRD_CATEGORIES, type WhiteBirdCategory, type WhiteBirdRequirementsMap } from '../../../components/white-bird/whiteBirdTypes';
import type { ProgramSchoolReview } from '../../../entities/application/programSchoolReview';
import type { ApplicationEvidence } from '../../../entities/application/studentApplicationTypes';
import { COLLECTIVE_REQUIREMENTS_META, type CollectiveApplication, type CollectiveRequirementId } from '../../collectiveTypes';

export type SchoolProgram = 'COLLECTIVE' | 'WHITE_BIRD';
export type SchoolProgramTab = 'INDIVIDUAL' | SchoolProgram;

export const SCHOOL_PROGRAM_LABELS: Record<SchoolProgramTab, string> = {
  INDIVIDUAL: 'Cá nhân',
  COLLECTIVE: 'Tập thể',
  WHITE_BIRD: 'Giải thưởng 9/1',
};

export const SCHOOL_PROGRAM_STATUS_LABELS: Record<ProgramSchoolReview['status'], string> = {
  pending: 'Đang sơ tuyển',
  supplement_requested: 'Chờ bổ sung',
  supplement_returned: 'Đã gửi bổ sung',
  recommended: 'Đề xuất',
  not_recommended: 'Không đề xuất',
  forwarded: 'Đã chuyển Thành phố',
};

export interface ProgramReviewCriterion {
  id: string;
  title: string;
  optional: boolean;
  evidence: Array<Pick<ApplicationEvidence, 'id' | 'name' | 'fileType'>>;
  details?: Array<{ label: string; value: string }>;
}

export interface ProgramReviewApplication {
  id: string;
  code: string;
  title: string;
  institutionName: string;
  preparerName: string;
  categoryName?: string;
  schoolReview: ProgramSchoolReview;
  source: 'portal' | 'relational';
  criteria: ProgramReviewCriterion[];
}

interface ProgramReviewPortalRecord {
  id: string;
  institutionName?: string;
  preparedByUserName?: string;
  schoolReview: ProgramSchoolReview;
}

export interface CollectiveReviewPortalRecord extends ProgramReviewPortalRecord {
  collectiveName?: string;
  tt01?: CollectiveApplication['tt01'];
  tt02?: CollectiveApplication['tt02'];
  tt03?: CollectiveApplication['tt03'];
  tt04?: CollectiveApplication['tt04'];
  requirements?: Partial<Pick<CollectiveApplication, 'tt01' | 'tt02' | 'tt03' | 'tt04'>>;
}

export interface WhiteBirdReviewPortalRecord extends ProgramReviewPortalRecord {
  nominationTitle?: string;
  nomineeName?: string;
  category: WhiteBirdCategory;
  requirements?: Partial<WhiteBirdRequirementsMap>;
}

export interface RelationalCollectiveReviewRecord {
  application: {
    id: string;
    applicationCode: string;
    collectiveNameSnapshot: string;
    institutionName?: string;
    institutionId: string;
    preparerName?: string;
    schoolReview: ProgramSchoolReview;
    totalMembers: number;
    participatingMembers: number;
    recognizedMembers: number;
    tt01IsSchoolRecognized: boolean;
    tt04ViolationStatus: string;
  };
  requirements: Array<{
    requirementCode: CollectiveRequirementId;
    applicantNotes?: string;
    tt01RecognitionStatus?: 'RECOGNIZED' | 'NOT_RECOGNIZED' | 'CLARIFYING';
    tt01RecognizedCollectiveName?: string;
    tt01RecognizedAcademicYear?: string;
    tt01IssuingUnitName?: string;
    tt01DecisionNumber?: string;
    tt01DecisionDate?: string;
    tt02CensusDate?: string;
    tt03IssuingInstitutionName?: string;
    tt03RecognizedAcademicYear?: string;
    tt03RecognitionSource?: string;
    tt04ConfirmingUnitName?: string;
    tt04ConfirmationDocNumber?: string;
    tt04ConfirmationDate?: string;
    tt04ScopeYear?: string;
    evidenceLinks?: Array<{ evidenceObjectId: string; fileName: string; mimeType: string }>;
  }>;
}

function displayFields(items: Array<[string, string | number | undefined]>): NonNullable<ProgramReviewCriterion['details']> {
  return items.flatMap(([label, value]) => value == null || value === '' ? [] : [{ label, value: String(value) }]);
}

export function normalizeCollectiveReview(record: CollectiveReviewPortalRecord): ProgramReviewApplication {
  const tt01 = { ...record.requirements?.tt01, ...record.tt01 };
  const tt02 = { ...record.requirements?.tt02, ...record.tt02 };
  const tt03 = { ...record.requirements?.tt03, ...record.tt03 };
  const tt04 = { ...record.requirements?.tt04, ...record.tt04 };
  const details: Record<CollectiveRequirementId, ReturnType<typeof displayFields>> = {
    TT01: displayFields([
      ['Công nhận cấp Trường', tt01.isRecognizedSchoolLevel ? 'Đã công nhận' : 'Chưa công nhận'],
      ['Đơn vị ban hành', tt01.issuingUnitName], ['Số quyết định', tt01.decisionNumber],
      ['Ngày quyết định', tt01.decisionDate], ['Năm học', tt01.recognizedAcademicYear],
      ['Ghi chú kê khai', tt01.referenceNotes],
    ]),
    TT02: displayFields([
      ['Tổng số thành viên', tt02.totalMembers], ['Số thành viên tham gia', tt02.participatingCount],
      ['Ngày chốt số liệu', tt02.censusDate], ['Ghi chú kê khai', tt02.notes],
    ]),
    TT03: displayFields([
      ['Tổng số thành viên', tt02.totalMembers], ['Số thành viên đạt danh hiệu', tt03.recognizedCount],
      ['Đơn vị công nhận', tt03.issuingInstitutionName], ['Năm học', tt03.recognizedAcademicYear],
      ['Ghi chú kê khai', tt03.notes],
    ]),
    TT04: displayFields([
      ['Xác nhận không vi phạm', tt04.noViolationsConfirmed ? 'Đã xác nhận' : 'Chờ xác nhận'],
      ['Đơn vị xác nhận', tt04.confirmingUnitName], ['Số văn bản', tt04.confirmationDocNumber],
      ['Ngày xác nhận', tt04.confirmationDate], ['Ghi chú kê khai', tt04.notes],
    ]),
  };
  const declarations = { TT01: tt01, TT02: tt02, TT03: tt03, TT04: tt04 };
  return {
    id: record.id,
    code: record.id,
    title: record.collectiveName || record.id,
    institutionName: record.institutionName || '',
    preparerName: record.preparedByUserName || '',
    schoolReview: record.schoolReview,
    source: 'portal',
    criteria: Object.values(COLLECTIVE_REQUIREMENTS_META).map(({ id, title }) => ({
      id, title, optional: false, evidence: declarations[id].evidenceFiles || [], details: details[id],
    })),
  };
}

export function normalizeWhiteBirdReview(record: WhiteBirdReviewPortalRecord): ProgramReviewApplication {
  const category = WHITE_BIRD_CATEGORIES[record.category];
  const { wb01, wb02, wb03 } = record.requirements || {};
  const details = {
    wb01: displayFields([
      ['Đơn vị đề cử', wb01?.nominatingUnitName], ['Số văn bản', wb01?.nominatingDocumentNumber],
      ['Người ký', wb01?.nominatorSignerName], ['Nội dung đề cử', wb01?.endorsementSummary],
    ]),
    wb02: displayFields([
      ['Tiêu đề báo cáo', wb02?.reportTitle], ['Thời gian thực hiện', wb02?.implementationPeriod],
      ['Chức vụ hiện tại', wb02?.nomineeCurrentRole], ['Bối cảnh và mục tiêu', wb02?.contextAndObjectives],
      ['Giải pháp và triển khai', wb02?.solutionAndExecution], ['Hiệu quả', wb02?.impactAndResults],
      ['Khả năng lan tỏa', wb02?.scalabilityAndSpread], ['Tính điển hình', wb02?.exemplaryNature],
    ]),
    wb03: displayFields([
      ['Thành tích và công nhận', wb03?.awardOrRecognitionSummary], ['Mức giải cao nhất', wb03?.highestAwardLevel],
      ['Số và ngày quyết định', wb03?.decisionNumbersAndDates], ['Sản phẩm minh họa', wb03?.mediaAndProductLinks],
      ['Ứng dụng thực tiễn', wb03?.practicalApplicationNote],
    ]),
  };
  return {
    id: record.id,
    code: record.id,
    title: record.nominationTitle || record.nomineeName || record.id,
    institutionName: record.institutionName || '',
    preparerName: record.preparedByUserName || record.nomineeName || '',
    categoryName: category?.shortName,
    schoolReview: record.schoolReview,
    source: 'portal',
    criteria: (category?.dossierItems || WHITE_BIRD_CATEGORIES.TRUYEN_LUA.dossierItems).map(({ code, title, isOptional }) => {
      const key = code.toLowerCase() as keyof WhiteBirdRequirementsMap;
      return { id: code, title, optional: Boolean(isOptional), evidence: record.requirements?.[key]?.evidenceFiles || [], details: details[key] };
    }),
  };
}

export function normalizeRelationalCollective(record: RelationalCollectiveReviewRecord): ProgramReviewApplication {
  const { application } = record;
  return {
    id: application.id,
    code: application.applicationCode,
    title: application.collectiveNameSnapshot,
    institutionName: application.institutionName || application.institutionId,
    preparerName: application.preparerName || '',
    schoolReview: application.schoolReview,
    source: 'relational',
    criteria: getRelationalCollectiveCriteria(record),
  };
}

export function getRelationalCollectiveCriteria(record: {
  application: Omit<RelationalCollectiveReviewRecord['application'], 'schoolReview'>;
  requirements: RelationalCollectiveReviewRecord['requirements'];
}): ProgramReviewCriterion[] {
  const { application } = record;
  const requirements = new Map(record.requirements.map((row) => [row.requirementCode, row]));
  const tt01 = requirements.get('TT01');
  const tt02 = requirements.get('TT02');
  const tt03 = requirements.get('TT03');
  const tt04 = requirements.get('TT04');
  const details: Record<CollectiveRequirementId, ReturnType<typeof displayFields>> = {
    TT01: displayFields([
      ['Công nhận cấp Trường', application.tt01IsSchoolRecognized ? 'Đã công nhận' : 'Chưa công nhận'],
      ['Đơn vị ban hành', tt01?.tt01IssuingUnitName], ['Số quyết định', tt01?.tt01DecisionNumber],
      ['Ngày quyết định', tt01?.tt01DecisionDate],
    ]),
    TT02: displayFields([
      ['Tổng số thành viên', application.totalMembers], ['Số thành viên tham gia', application.participatingMembers],
      ['Ngày chốt số liệu', tt02?.tt02CensusDate],
    ]),
    TT03: displayFields([
      ['Tổng số thành viên', application.totalMembers], ['Số thành viên đạt danh hiệu', application.recognizedMembers],
      ['Đơn vị công nhận', tt03?.tt03IssuingInstitutionName], ['Năm học', tt03?.tt03RecognizedAcademicYear],
      ['Nguồn công nhận', tt03?.tt03RecognitionSource],
    ]),
    TT04: displayFields([
      ['Xác nhận không vi phạm', application.tt04ViolationStatus === 'NO_VIOLATIONS' ? 'Đã xác nhận' : 'Cần xem xét'],
      ['Đơn vị xác nhận', tt04?.tt04ConfirmingUnitName], ['Số văn bản', tt04?.tt04ConfirmationDocNumber],
      ['Ngày xác nhận', tt04?.tt04ConfirmationDate],
    ]),
  };
  return Object.values(COLLECTIVE_REQUIREMENTS_META).map(({ id, title }) => {
    const row = requirements.get(id);
    return {
      id,
      title,
      optional: false,
      evidence: (row?.evidenceLinks || []).map(({ evidenceObjectId, fileName, mimeType }) => ({ id: evidenceObjectId, name: fileName, fileType: mimeType })),
      details: [...details[id], ...displayFields([['Ghi chú kê khai', row?.applicantNotes]])],
    };
  });
}

export function eligibleProgramSelection(records: ProgramReviewApplication[], selectedIds: string[]): string[] {
  const eligible = new Set(records.filter(({ schoolReview }) => schoolReview.status === 'recommended' && (
    !schoolReview.supplement || Boolean(schoolReview.supplement.respondedAt || schoolReview.supplement.resolvedAt)
  )).map(({ id }) => id));
  return [...new Set(selectedIds)].filter((id) => eligible.has(id));
}
