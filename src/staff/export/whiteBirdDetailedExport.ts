import {
  WHITE_BIRD_ANNUAL_AWARD_LEVEL_LABELS, WHITE_BIRD_CATEGORIES, WHITE_BIRD_NOMINATING_UNIT_LABELS,
  WHITE_BIRD_TRUYEN_LUA_CATEGORY_LABELS, type WhiteBirdAnnualAwardLevel, type WhiteBirdApplication,
  type WhiteBirdWB02Declaration, type WhiteBirdWB03Declaration,
} from '../../components/white-bird/whiteBirdTypes';
import { isWhiteBirdCityEligible, isWhiteBirdWaitingForSchoolTransfer } from '../programCityEligibility';
import { synthesizeTruyenLuaWb03Summary } from '../../components/white-bird/whiteBirdStore';
import type { StaffUser } from '../types';
import { cityResult, column, detailedWorkbook, downloadDetailedExcel, field, loadPortalRows, numbered, records, scalar } from './detailedExport';

const columns = [
  column('stt', 'STT', 7), column('nomineeName', 'Cá nhân / tập thể được đề cử', 38), column('applicationId', 'Mã hồ sơ'),
  column('studentId', 'MSSV', 18), column('category', 'Hạng mục', 45), column('type', 'Loại đề cử', 18),
  column('title', 'Tên đề cử', 54), column('year', 'Năm học', 16), column('institution', 'Trường đào tạo', 44),
  column('unit', 'Đơn vị sơ tuyển', 40), column('progress', 'Thẩm định cấp Thành phố'), column('failed', 'Thành phần không đạt'),
  column('committee', 'Kết quả Hội đồng'), column('gender', 'Giới tính', 13), column('birth', 'Ngày sinh', 18),
  column('ethnicity', 'Dân tộc', 17), column('religion', 'Tôn giáo', 18), column('hometown', 'Quê quán'),
  column('faculty', 'Khoa / Viện'), column('className', 'Lớp, khóa', 21), column('study', 'Sinh viên năm thứ', 22),
  column('political', 'Diện tổ chức chính trị'), column('position', 'Chức vụ Đoàn, Hội'),
  column('phone', 'Điện thoại người được đề cử', 30), column('email', 'Email người được đề cử'),
  column('preparer', 'Người lập hồ sơ'), column('contact', 'Điện thoại liên hệ', 23), column('preparerEmail', 'Email người lập'),
  column('wb01', 'Văn bản đề nghị xét trao', 72), column('wb02', 'Báo cáo thành tích', 90),
  column('wb03', 'Minh chứng và thông tin ghi nhận', 80),
];

function report(b: WhiteBirdWB02Declaration) {
  const academic = b?.academicAndPriority;
  return numbered([
    field('Tiêu đề', b?.reportTitle), field('Thời gian', b?.implementationPeriod),
    field('Bối cảnh và mục tiêu', b?.contextAndObjectives), field('Giải pháp và triển khai', b?.solutionAndExecution),
    field('Kết quả và tác động', b?.impactAndResults), field('Khả năng nhân rộng', b?.scalabilityAndSpread),
    field('Tính tiêu biểu', b?.exemplaryNature), field('Đại diện', b?.leadRepresentative), field('Đơn vị', b?.leadUnit),
    field('Điện thoại', b?.leadPhone), field('Email', b?.leadEmail), field('Liên kết trình bày', b?.presentationLink),
    field('Đồng tác giả / thành viên', b?.coAuthorsOrTeamMembers),
    ...records(b?.officerTerms).map(term => field('Nhiệm kỳ', [
      term.startMonthYear, term.isCurrent ? 'Hiện nay' : term.endMonthYear, term.position, term.unit,
      term.unitType === 'WITH_HOI' ? 'Có tổ chức Hội' : term.unitType === 'WITHOUT_HOI' ? 'Chưa có tổ chức Hội' : '', term.notes,
    ].map(scalar).filter(Boolean).join(' · '))),
    ...records(b?.annualAchievements).map(item => field('Thành tích', [
      item.academicYear, item.roleOrPosition, item.achievementSummary,
      WHITE_BIRD_ANNUAL_AWARD_LEVEL_LABELS[item.awardLevel as WhiteBirdAnnualAwardLevel] || item.awardLevel,
      item.documentReference,
    ].map(scalar).filter(Boolean).join(' · '))),
    field('Điểm học tập', academic?.gpaText), field('Điểm rèn luyện', academic?.trainingScoreText),
    field('Danh hiệu SV5T', academic?.sv5tRecognitions), field('Tình nguyện', academic?.volunteerActivities),
    field('Nghiên cứu khoa học', academic?.scientificResearch), field('Thành tích khác', academic?.otherAwards),
    b?.commitmentConfirmed == null ? undefined : field('Cam kết', b.commitmentConfirmed ? 'Đã xác nhận' : 'Chưa xác nhận'),
  ]);
}

function recognition(category: WhiteBirdApplication['category'], c?: WhiteBirdWB03Declaration) {
  const summary = scalar(c?.awardOrRecognitionSummary);
  const files = records(c?.evidenceFiles).map(file => ({
    ...file, name: scalar(file.name), documentReference: scalar(file.documentReference), academicYear: scalar(file.academicYear),
  }));
  // Truyền lửa saves a numbered summary generated from the attachments.
  const generated = category === 'TRUYEN_LUA' && summary === synthesizeTruyenLuaWb03Summary(files);
  return numbered([
    generated ? undefined : field('Thành tích', summary), field('Cấp khen thưởng cao nhất', c?.highestAwardLevel),
    field('Số, ngày quyết định', c?.decisionNumbersAndDates), field('Liên kết', c?.mediaAndProductLinks),
    field('Ứng dụng thực tế', c?.practicalApplicationNote),
    ...files.map(file => [
      file.customCategoryLabel || (file.evidenceCategory && WHITE_BIRD_TRUYEN_LUA_CATEGORY_LABELS[file.evidenceCategory]),
      file.name, file.documentReference, file.academicYear, file.notes,
    ].map(scalar).filter(Boolean).join(' · ')),
  ]);
}

const genders: Record<string, string> = { NAM: 'Nam', NU: 'Nữ', KHAC: 'Khác' };
const politics: Record<string, string> = { DOAN_VIEN: 'Đoàn viên', DANG_VIEN: 'Đảng viên', CHUA_KET_NAP: 'Chưa kết nạp' };

function detailedRow(app: WhiteBirdApplication) {
  const { wb01: a, wb02: b, wb03: c } = app.requirements ?? {};
  const judgments = [app.wb01Judgment, app.wb02Judgment, app.wb03Judgment];
  const results = judgments.slice(0, app.category === 'UOM_MAM' ? 2 : 3).map((value, i) => ({
    name: ['Văn bản đề nghị', 'Báo cáo thành tích', 'Minh chứng'][i],
    outcome: value === 'approved' ? 'pass' : value === 'rejected' ? 'fail' : undefined,
  } as const));
  return {
    applicationId: app.id, nomineeName: app.nomineeName, studentId: app.studentId, title: app.nominationTitle,
    category: WHITE_BIRD_CATEGORIES[app.category]?.name ?? app.category, type: app.nomineeType === 'COLLECTIVE' ? 'Tập thể' : 'Cá nhân',
    year: app.academicYear, institution: app.institutionName, unit: app.schoolReviewUnitName,
    ...cityResult(app.cityReviewReadOnly, results),
    committee: app.status === 'recognized' ? 'Được công nhận' : app.status === 'not_recognized' ? 'Không được công nhận' :
      app.status === 'awaiting_committee' ? 'Chờ Hội đồng xem xét' : '',
    gender: genders[b?.nomineeGender || ''] || b?.nomineeGender, birth: b?.nomineeDateOfBirth, ethnicity: b?.nomineeEthnicity,
    religion: b?.nomineeReligion, hometown: b?.nomineeHometown, faculty: b?.nomineeFaculty || app.facultyName,
    className: b?.nomineeClass || app.className, study: b?.nomineeYearOfStudy,
    political: politics[b?.nomineePoliticalStatus || ''] || b?.nomineePoliticalStatus, position: b?.nomineeCurrentRole,
    phone: b?.nomineePhone, email: b?.nomineeEmail, preparer: app.preparedByUserName,
    contact: app.contactPhone, preparerEmail: app.preparedByUserEmail,
    wb01: numbered([
      field('Loại đơn vị', WHITE_BIRD_NOMINATING_UNIT_LABELS[a?.nominatingUnitType] || a?.nominatingUnitType),
      field('Đơn vị đề cử', a?.nominatingUnitName), field('Số văn bản', a?.nominatingDocumentNumber),
      field('Ngày ký', a?.nominatingDate), field('Người ký', a?.nominatorSignerName), field('Nội dung', a?.endorsementSummary),
    ]),
    wb02: report(b), wb03: recognition(app.category, c),
  };
}

export function buildWhiteBirdDetailedWorkbook(apps: WhiteBirdApplication[], user: StaffUser, year: string) {
  return detailedWorkbook('Giải thưởng 9/1', [3, 2], columns, apps.map(detailedRow), user, year);
}

export function downloadWhiteBirdDetailedExcel(user: StaffUser, year: string) {
  return downloadDetailedExcel(user, year, 'GiaiThuong_9-1', async () => {
    const rows = await loadPortalRows<WhiteBirdApplication>('white-bird/applications?includeWaiting=true');
    return rows.filter(app => isWhiteBirdCityEligible(app) || isWhiteBirdWaitingForSchoolTransfer(app));
  }, buildWhiteBirdDetailedWorkbook);
}
