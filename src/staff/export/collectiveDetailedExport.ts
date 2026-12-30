import {
  COLLECTIVE_REQUIREMENTS_META, COLLECTIVE_STATUS_LABELS, COLLECTIVE_TYPE_LABELS,
  type CollectiveApplication, type CollectiveRequirementId, type CityRequirementJudgment, type StructuredMemberRecord,
} from '../collectiveTypes';
import { apiRequest } from '../../shared/api/httpClient';
import { isRelationalCityCollective, projectRelationalCityCollective, type RelationalCityDetail } from '../components/review/relationalCollectiveCity';
import { isCollectiveCityEligible, isCollectiveWaitingForSchoolTransfer } from '../programCityEligibility';
import type { StaffUser } from '../types';
import { cityResult, column, DetailedExportError, detailedWorkbook, downloadDetailedExcel, field, loadPortalRows, numbered, records, scalar } from './detailedExport';

type CollectiveRecord = CollectiveApplication & {
  requirements?: Partial<Pick<CollectiveApplication, 'tt01' | 'tt02' | 'tt03' | 'tt04'>>;
  requirementJudgments?: Partial<Record<CollectiveRequirementId, { judgment: CityRequirementJudgment }>>;
};

const codes = ['TT01', 'TT02', 'TT03', 'TT04'] as const;
const columns = [
  column('stt', 'STT', 7), column('name', 'Tên tập thể', 42), column('applicationId', 'Mã hồ sơ'),
  column('type', 'Loại tập thể', 20), column('school', 'Trường đào tạo', 43), column('faculty', 'Khoa / Viện'),
  column('unit', 'Đơn vị sơ tuyển', 38), column('year', 'Năm học', 16), column('status', 'Trạng thái hồ sơ'),
  column('progress', 'Thẩm định cấp Thành phố'), column('failed', 'Tiêu chuẩn không đạt'),
  column('representative', 'Người đại diện'), column('studentCode', 'MSSV đại diện', 19),
  column('position', 'Chức vụ đại diện'), column('phone', 'Điện thoại đại diện', 22), column('email', 'Email đại diện'),
  column('preparer', 'Người lập hồ sơ'), column('contact', 'Số điện thoại liên hệ', 23), column('preparerEmail', 'Email người lập'),
  ...codes.map(code => column(code, COLLECTIVE_REQUIREMENTS_META[code].shortTitle, 75)),
];

const recognition = { recognized: 'Đã công nhận', not_recognized: 'Chưa được công nhận', clarifying: 'Cần làm rõ' };
const violation = { no_violations: 'Không vi phạm', has_violations: 'Có vi phạm', needs_clarification: 'Cần làm rõ' };

type Member = StructuredMemberRecord & { recognitionAcademicYear?: string; roleInCollective?: string };
function memberLine(member: Member, recognitionOnly: boolean) {
  const participation = member.isParticipatingMovement === true ? 'Có tham gia' :
    member.isParticipatingMovement === false ? 'Không tham gia' : '';
  return [
    member.fullName, member.studentCode, member.className, member.roleInCollective,
    ...(recognitionOnly ? [member.recognitionDecisionNumber, member.recognitionAcademicYear] : [participation]),
    member.notes,
  ].map(scalar).filter(Boolean).join(' · ');
}

function declarations(app: CollectiveRecord) {
  const a = { ...app.requirements?.tt01, ...app.tt01 };
  const b = { ...app.requirements?.tt02, ...app.tt02 };
  const c = { ...app.requirements?.tt03, ...app.tt03 };
  const d = { ...app.requirements?.tt04, ...app.tt04 };
  const count = (n: number) => n == null || b.totalMembers == null ? n : `${n}/${b.totalMembers}`;
  return {
    TT01: numbered([
      a.recognitionStatus ? recognition[a.recognitionStatus] : a.isRecognizedSchoolLevel ? 'Đã công nhận' :
        a.isRecognizedSchoolLevel === false ? 'Chưa được công nhận' : undefined,
      field('Tên tập thể', a.recognizedCollectiveName), field('Năm học', a.recognizedAcademicYear),
      field('Đơn vị công nhận', a.issuingUnitName), field('Số quyết định', a.decisionNumber),
      field('Ngày ban hành', a.decisionDate), a.referenceNotes,
    ]),
    TT02: numbered([
      field('Tổng số thành viên', b.totalMembers), field('Tham gia phong trào', count(b.participatingCount)),
      field('Ngày thống kê', b.censusDate), b.notes,
      ...records(b.structuredMembers).map(member => memberLine(member, false)),
    ]),
    TT03: numbered([
      field('Thành viên đạt SV5T', count(c.recognizedCount)), field('Năm học', c.recognizedAcademicYear),
      field('Đơn vị công nhận', c.issuingInstitutionName), field('Căn cứ', c.recognitionSource), c.notes,
      ...records(c.structuredRecognizedMembers).map(member => memberLine(member, true)),
    ]),
    TT04: numbered([
      d.violationStatus ? violation[d.violationStatus] : d.noViolationsConfirmed ? 'Không vi phạm' :
        d.noViolationsConfirmed === false ? 'Chưa xác nhận' : undefined,
      field('Đơn vị xác nhận', d.confirmingUnitName), field('Số văn bản', d.confirmationDocNumber),
      field('Ngày xác nhận', d.confirmationDate), field('Năm học', d.scopeYear), d.notes,
    ]),
  };
}

function applicationCode(app: CollectiveApplication) {
  return (isRelationalCityCollective(app) ? app.relationalCityRecord.applicationCode : app.applicationCode) || app.id;
}

function detailedRow(app: CollectiveRecord) {
  const results = codes.map(code => {
    const value = (app.cityRequirementReviews?.[code] ?? app.requirementJudgments?.[code])?.judgment;
    const outcome = value === 'passed' || value === 'suitable' ? 'pass' :
      value === 'failed' || value === 'unsuitable' ? 'fail' : undefined;
    return { name: COLLECTIVE_REQUIREMENTS_META[code].shortTitle, outcome } as const;
  });
  return {
    name: app.collectiveName, applicationId: applicationCode(app), type: COLLECTIVE_TYPE_LABELS[app.collectiveType],
    school: app.institutionName, faculty: app.facultyName, unit: app.schoolReviewUnitName, year: app.academicYear,
    status: app.status === 'unit_confirmed_and_forwarded' ? 'Đã chuyển Thành phố' : COLLECTIVE_STATUS_LABELS[app.status],
    representative: app.representative?.fullName,
    studentCode: app.representative?.studentCode, position: app.representative?.position,
    phone: app.representative?.phone, email: app.representative?.email,
    preparer: app.preparedByUserName, contact: app.contactPhone, preparerEmail: app.preparedByUserEmail,
    ...cityResult(app.cityReviewReadOnly, results), ...declarations(app),
  };
}

export function buildCollectiveDetailedWorkbook(apps: CollectiveRecord[], user: StaffUser, year: string) {
  return detailedWorkbook('Tập thể Sinh viên 5 tốt', [4], columns, apps.map(detailedRow), user, year);
}

type Roster = { data: Member[]; pagination: { hasMore: boolean; totalCount: number } };
type CityDetail = RelationalCityDetail & { memberRosterPreview?: Roster };

async function fullRoster(id: string, preview: Roster) {
  const expected = preview.pagination.totalCount;
  const members = preview.pagination.hasMore ? [] : preview.data;
  if (preview.pagination.hasMore) {
    for (let page = 1; page <= Math.ceil(expected / 100); page++) {
      const { data } = await apiRequest<{ data: Roster }>(
        `/api/v2/collective-applications/${encodeURIComponent(id)}/roster?page=${page}&limit=100`
      );
      if (data.pagination.totalCount !== expected) throw new DetailedExportError('Danh sách thành viên đã thay đổi. Vui lòng thử lại.');
      members.push(...data.data);
    }
  }
  if (members.length !== expected || new Set(members.map(member => member.id)).size !== expected) {
    throw new DetailedExportError('Chưa tải đủ danh sách thành viên. Vui lòng thử lại.');
  }
  return members;
}

export async function loadDetailedCollectives() {
  const [portal, { data: details }] = await Promise.all([
    loadPortalRows<CollectiveRecord>('collective/applications?includeWaiting=true'),
    apiRequest<{ data: CityDetail[] }>('/api/v2/collective-applications/city-review?includeWaiting=true'),
  ]);
  const previews = new Map(details.map(row => [row.application.id, row.memberRosterPreview]));
  const apps = [...portal, ...details.map(projectRelationalCityCollective).filter(app => app !== null)];
  const seen = new Set<string>();
  // Prefer a transferred record over a waiting copy, then the portal snapshot for matching codes.
  const unique = [...apps.filter(isCollectiveCityEligible), ...apps.filter(isCollectiveWaitingForSchoolTransfer)].filter(app => {
    const code = applicationCode(app);
    const duplicate = seen.has(app.id) || seen.has(code);
    seen.add(app.id);
    seen.add(code);
    return !duplicate;
  });
  const rows: CollectiveRecord[] = [];
  for (const app of unique) {
    const preview = isRelationalCityCollective(app) && previews.get(app.id);
    if (!preview) {
      rows.push(app);
      continue;
    }
    const members = await fullRoster(app.id, preview);
    rows.push({
      ...app,
      tt02: { ...app.tt02, structuredMembers: members },
      tt03: { ...app.tt03, structuredRecognizedMembers: members.filter(member => member.isSchoolSv5tRecognized) },
    });
  }
  return rows;
}

export function downloadCollectiveDetailedExcel(user: StaffUser, year: string) {
  return downloadDetailedExcel(user, year, 'SV5T_TapThe', loadDetailedCollectives, buildCollectiveDetailedWorkbook);
}
