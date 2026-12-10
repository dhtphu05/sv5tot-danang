import {
  WHITE_BIRD_ANNUAL_AWARD_LEVEL_LABELS, WHITE_BIRD_NOMINATING_UNIT_LABELS,
} from '../../../components/white-bird/whiteBirdTypes';
import type { UnitApplication } from './unitAmendmentEditorModel';

export interface ProgramAmendmentField {
  key: string;
  label: string;
  kind?: 'long' | 'number' | 'boolean';
  choices?: Record<string, string>;
}

export interface ProgramAmendmentList {
  key: string;
  label: string;
  itemLabel: string;
  fields: ProgramAmendmentField[];
  defaults: UnitApplication;
}

const recognitionStatus = {
  recognized: 'Đã có quyết định công nhận',
  not_recognized: 'Chưa có quyết định công nhận',
  clarifying: 'Cần làm rõ',
};
const violationStatus = {
  no_violations: 'Không ghi nhận vi phạm',
  has_violations: 'Ghi nhận vi phạm',
  needs_clarification: 'Cần làm rõ',
};

export const programAmendmentFields: Record<string, ProgramAmendmentField[]> = {
  TT01: [
    { key: 'recognitionStatus', label: 'Tình trạng công nhận cấp Trường', choices: recognitionStatus },
    { key: 'recognizedCollectiveName', label: 'Tên tập thể ghi trong quyết định' },
    { key: 'recognizedAcademicYear', label: 'Năm học công nhận' },
    { key: 'issuingUnitName', label: 'Đơn vị ban hành' },
    { key: 'decisionNumber', label: 'Số quyết định' },
    { key: 'decisionDate', label: 'Ngày quyết định' },
    { key: 'referenceNotes', label: 'Ghi chú kê khai', kind: 'long' },
  ],
  TT02: [
    { key: 'totalMembers', label: 'Tổng số thành viên (dùng chung TT02 và TT03)', kind: 'number' },
    { key: 'participatingCount', label: 'Số thành viên tham gia', kind: 'number' },
    { key: 'censusDate', label: 'Ngày chốt số liệu' },
    { key: 'notes', label: 'Ghi chú kê khai', kind: 'long' },
  ],
  TT03: [
    { key: 'recognizedCount', label: 'Số thành viên đạt danh hiệu', kind: 'number' },
    { key: 'recognizedAcademicYear', label: 'Năm học công nhận' },
    { key: 'issuingInstitutionName', label: 'Đơn vị công nhận' },
    { key: 'recognitionSource', label: 'Nguồn công nhận' },
    { key: 'notes', label: 'Ghi chú kê khai', kind: 'long' },
  ],
  TT04: [
    { key: 'violationStatus', label: 'Tình trạng xác nhận vi phạm', choices: violationStatus },
    { key: 'confirmingUnitName', label: 'Đơn vị xác nhận' },
    { key: 'confirmationDate', label: 'Ngày xác nhận' },
    { key: 'scopeYear', label: 'Năm học được xác nhận' },
    { key: 'confirmationDocNumber', label: 'Số văn bản xác nhận' },
    { key: 'notes', label: 'Ghi chú kê khai', kind: 'long' },
  ],
  WB01: [
    { key: 'nominatingUnitType', label: 'Loại đơn vị đề cử', choices: WHITE_BIRD_NOMINATING_UNIT_LABELS },
    { key: 'nominatingUnitName', label: 'Đơn vị đề cử' },
    { key: 'nominatingDocumentNumber', label: 'Số văn bản đề cử' },
    { key: 'nominatingDate', label: 'Ngày đề cử' },
    { key: 'nominatorSignerName', label: 'Người ký' },
    { key: 'endorsementSummary', label: 'Nội dung đề cử', kind: 'long' },
  ],
  WB02: [
    { key: 'reportTitle', label: 'Tiêu đề báo cáo' },
    { key: 'implementationPeriod', label: 'Thời gian thực hiện' },
    { key: 'contextAndObjectives', label: 'Bối cảnh và mục tiêu', kind: 'long' },
    { key: 'solutionAndExecution', label: 'Giải pháp và triển khai', kind: 'long' },
    { key: 'impactAndResults', label: 'Hiệu quả và kết quả', kind: 'long' },
    { key: 'scalabilityAndSpread', label: 'Khả năng lan tỏa', kind: 'long' },
    { key: 'exemplaryNature', label: 'Tính điển hình', kind: 'long' },
    { key: 'leadRepresentative', label: 'Đại diện thực hiện' },
    { key: 'leadUnit', label: 'Đơn vị thực hiện' },
    { key: 'leadPhone', label: 'Điện thoại liên hệ' },
    { key: 'leadEmail', label: 'Email liên hệ' },
    { key: 'presentationLink', label: 'Liên kết trình bày' },
    { key: 'coAuthorsOrTeamMembers', label: 'Thành viên nhóm thực hiện', kind: 'long' },
  ],
  WB03: [
    { key: 'awardOrRecognitionSummary', label: 'Thành tích và công nhận', kind: 'long' },
    { key: 'highestAwardLevel', label: 'Mức giải cao nhất' },
    { key: 'decisionNumbersAndDates', label: 'Số và ngày quyết định', kind: 'long' },
    { key: 'mediaAndProductLinks', label: 'Sản phẩm minh họa' },
    { key: 'practicalApplicationNote', label: 'Ứng dụng thực tiễn', kind: 'long' },
  ],
};

export const whiteBirdPriorityFields: ProgramAmendmentField[] = [
  { key: 'gpaText', label: 'Kết quả học tập' },
  { key: 'trainingScoreText', label: 'Điểm rèn luyện' },
  { key: 'sv5tRecognitions', label: 'Danh hiệu Sinh viên 5 tốt', kind: 'long' },
  { key: 'volunteerActivities', label: 'Hoạt động tình nguyện', kind: 'long' },
  { key: 'scientificResearch', label: 'Nghiên cứu khoa học', kind: 'long' },
  { key: 'otherAwards', label: 'Giải thưởng khác', kind: 'long' },
];

const rosterFields: ProgramAmendmentField[] = [
  { key: 'fullName', label: 'Họ và tên' },
  { key: 'studentCode', label: 'Mã số sinh viên' },
  { key: 'className', label: 'Lớp' },
  { key: 'recognitionDecisionNumber', label: 'Số quyết định công nhận' },
  { key: 'isParticipatingMovement', label: 'Tham gia phong trào', kind: 'boolean' },
  { key: 'isSchoolSv5tRecognized', label: 'Đạt danh hiệu SV5T cấp Trường', kind: 'boolean' },
  { key: 'notes', label: 'Ghi chú' },
];

const rosterDefaults = {
  fullName: '', studentCode: '', className: '', isParticipatingMovement: true,
  isSchoolSv5tRecognized: false, dataOrigin: 'MANUAL',
};

export const programAmendmentLists: Record<string, ProgramAmendmentList[]> = {
  TT02: [{
    key: 'structuredMembers', label: 'Danh sách thành viên tham gia', itemLabel: 'thành viên',
    fields: rosterFields, defaults: rosterDefaults,
  }],
  TT03: [{
    key: 'structuredRecognizedMembers', label: 'Danh sách thành viên đạt danh hiệu', itemLabel: 'thành viên',
    fields: rosterFields, defaults: { ...rosterDefaults, isSchoolSv5tRecognized: true },
  }],
  WB02: [
    {
      key: 'officerTerms', label: 'Thời gian công tác Đoàn – Hội', itemLabel: 'nhiệm kỳ',
      fields: [
        { key: 'position', label: 'Chức vụ' },
        { key: 'unit', label: 'Đơn vị' },
        { key: 'unitType', label: 'Tổ chức', choices: { WITH_HOI: 'Có Hội Sinh viên', WITHOUT_HOI: 'Chưa có Hội Sinh viên' } },
        { key: 'startMonthYear', label: 'Bắt đầu (MM/YYYY)' },
        { key: 'endMonthYear', label: 'Kết thúc (MM/YYYY)' },
        { key: 'isCurrent', label: 'Đang giữ chức vụ này', kind: 'boolean' },
        { key: 'notes', label: 'Ghi chú' },
      ],
      defaults: { position: '', unit: '', unitType: 'WITH_HOI', startMonthYear: '', endMonthYear: '', isCurrent: false },
    },
    {
      key: 'annualAchievements', label: 'Thành tích theo năm học', itemLabel: 'thành tích',
      fields: [
        { key: 'academicYear', label: 'Năm học' },
        { key: 'roleOrPosition', label: 'Vai trò, chức vụ' },
        { key: 'achievementSummary', label: 'Nội dung thành tích', kind: 'long' },
        { key: 'awardLevel', label: 'Cấp công nhận', choices: WHITE_BIRD_ANNUAL_AWARD_LEVEL_LABELS },
        { key: 'documentReference', label: 'Số văn bản công nhận' },
      ],
      defaults: { academicYear: '', roleOrPosition: '', achievementSummary: '', awardLevel: 'TRUONG' },
    },
  ],
};

export function applyProgramAmendmentField(section: UnitApplication, key: string, value: unknown): UnitApplication {
  if (key === 'recognitionStatus') {
    return { ...section, recognitionStatus: value, isRecognizedSchoolLevel: value === 'recognized' };
  }
  if (key === 'violationStatus') {
    return { ...section, violationStatus: value, noViolationsConfirmed: value === 'no_violations' };
  }
  return { ...section, [key]: value };
}
