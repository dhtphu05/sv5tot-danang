/**
 * 5TOT Đà Nẵng — Admin Control Plane Backend V2 Sync Helper
 * Bridges `useAdminControlPlane` with Backend V2 (`/api/v2/admin/*`, `/api/v2/seasons/*`,
 * `/api/v2/institutions/*`, `/api/v2/school-review-units/*`) when running in Real Backend Mode.
 */

import { apiRequest, getApiActorContext } from '../../shared/api/httpClient';
import {
  formatShortAcademicYear,
  formatVietnamTimestampVi,
  normalizeAcademicYearCode,
  parseVietnamTimestampToIso,
  validateSeasonTimeline,
} from '@5tot/contracts';
import { isBackendMode } from '../../shared/config/executionMode';
import type {
  AdminControlPlaneSnapshot,
  CollectiveCriterionConfigItem,
  CriteriaVersion,
  Institution,
  NotificationTemplateConfig,
  SchoolReviewUnitConfig,
  Season,
  SeasonReadinessReport,
  StaffAccount,
  StaffAccountStatus,
  SystemIntegrationHealthItem,
  WorkflowOperationalPolicy,
} from '../../staff/adminTypes';
import type { StaffRole } from '../../staff/types';
import {
  INITIAL_INSTITUTIONS,
  INITIAL_NOTIFICATION_TEMPLATES,
  INITIAL_SEASONS,
  INITIAL_STAFF_ACCOUNTS,
  INITIAL_WORKFLOW_POLICY,
} from '../../staff/fixtures/adminDataset';

export function isRealBackendActive(): boolean {
  try {
    return isBackendMode();
  } catch {
    return false;
  }
}

const seasonDateFields = [
  ['submissionStart', 'individualSubmissionStart'],
  ['submissionDeadline', 'individualSubmissionEnd', true],
  ['schoolReviewStart', 'schoolReviewStartAt'],
  ['schoolReviewDeadline', 'schoolReviewEndAt', true],
  ['schoolForwardingDeadline', 'schoolForwardingDeadline', true],
  ['collectiveSubmissionStart', 'collectiveSubmissionStart'],
  ['collectiveSubmissionDeadline', 'collectiveSubmissionEnd', true],
  ['reviewStart', 'cityReviewStartAt'],
  ['reviewDeadline', 'cityReviewEndAt', true],
  ['committeeDate', 'committeeMeetingStartAt'],
  ['publicationTargetDate', 'resultAnnouncementAt', true],
] as const;

type SeasonDateField = typeof seasonDateFields[number][1];
type ServerSeason = Partial<Record<SeasonDateField, string | null>> & {
  id: string;
  code: string;
  name: string;
  isActive: boolean;
  lifecycleStatus?: 'DRAFT' | 'ACTIVE' | 'CLOSED' | 'ARCHIVED';
  copiedFromSeasonId?: string | null;
  defaultSupplementWindowHours?: number;
  createdAt?: string;
  updatedAt?: string;
};

export function toSeasonSchedulePayload(season: Partial<Season>): Partial<Record<SeasonDateField, string>> {
  const payload: Partial<Record<SeasonDateField, string>> = {};
  for (const [formField, wireField, isEndOfDay] of seasonDateFields) {
    const input = season[formField];
    if (input === undefined) continue;
    const date = parseVietnamTimestampToIso(input, { isEndOfDay });
    if (!date) throw new Error('Có mốc thời gian chưa được thiết lập hoặc không hợp lệ.');
    payload[wireField] = new Date(date).toISOString();
  }
  return payload;
}

export function validateSeasonSchedule(season: Partial<Season>): string[] {
  const validation = validateSeasonTimeline({
    individualSubmissionOpenAt: season.submissionStart,
    individualSubmissionCloseAt: season.submissionDeadline,
    schoolReviewStartAt: season.schoolReviewStart,
    schoolReviewEndAt: season.schoolReviewDeadline,
    schoolForwardingCloseAt: season.schoolForwardingDeadline,
    collectiveSubmissionOpenAt: season.collectiveSubmissionStart,
    collectiveSubmissionCloseAt: season.collectiveSubmissionDeadline,
    cityReviewStartAt: season.reviewStart,
    cityReviewEndAt: season.reviewDeadline,
    committeeMeetingStartAt: season.committeeDate,
    resultAnnouncementAt: season.publicationTargetDate,
  });
  const errors = validation.issues.map((issue) => issue.messageVi);
  const reviewStart = parseVietnamTimestampToIso(season.schoolReviewStart);
  const reviewEnd = parseVietnamTimestampToIso(season.schoolReviewDeadline, { isEndOfDay: true });
  if (!reviewStart || !reviewEnd) {
    errors.push('Cần thiết lập ngày bắt đầu và kết thúc sơ tuyển (T02).');
  } else if (new Date(reviewStart) > new Date(reviewEnd)) {
    errors.push('Thời điểm bắt đầu sơ tuyển (T02) phải trước hoặc bằng thời điểm kết thúc.');
  }
  return errors;
}

export function mapServerSeason(raw: ServerSeason, previous?: Partial<Season>): Season {
  const mappedDates = Object.fromEntries(
    seasonDateFields.map(([formField, wireField]) => {
      const wireDate = raw[wireField];
      return [formField, wireDate ? formatVietnamTimestampVi(wireDate) : ''];
    })
  ) as Pick<Season, typeof seasonDateFields[number][0]>;
  const startsAt = raw.individualSubmissionStart ? new Date(raw.individualSubmissionStart).getTime() : Infinity;
  const closesAt = raw.individualSubmissionEnd ? new Date(raw.individualSubmissionEnd).getTime() : -Infinity;
  const now = Date.now();
  const status = raw.lifecycleStatus === 'ARCHIVED' ? 'archived' :
    raw.lifecycleStatus === 'CLOSED' ? 'closed' :
    !raw.isActive ? 'draft' :
    now < startsAt ? 'upcoming' : now <= closesAt ? 'accepting' : 'reviewing';
  return {
    ...previous,
    ...mappedDates,
    id: raw.id,
    schoolYear: formatShortAcademicYear(raw.code),
    title: raw.name,
    isCurrentActive: raw.isActive,
    status,
    schoolReviewStart: mappedDates.schoolReviewStart || mappedDates.submissionStart,
    schoolReviewDeadline: mappedDates.schoolReviewDeadline || mappedDates.schoolForwardingDeadline,
    individualSubmissionOpenAt: mappedDates.submissionStart,
    individualSubmissionCloseAt: mappedDates.submissionDeadline,
    schoolReviewStartAt: mappedDates.schoolReviewStart || mappedDates.submissionStart,
    schoolReviewEndAt: mappedDates.schoolReviewDeadline || mappedDates.schoolForwardingDeadline,
    schoolForwardingCloseAt: mappedDates.schoolForwardingDeadline,
    collectiveSubmissionOpenAt: mappedDates.collectiveSubmissionStart,
    collectiveSubmissionCloseAt: mappedDates.collectiveSubmissionDeadline,
    cityReviewStartAt: mappedDates.reviewStart,
    cityReviewEndAt: mappedDates.reviewDeadline,
    committeeMeetingStartAt: mappedDates.committeeDate,
    resultAnnouncementAt: mappedDates.publicationTargetDate,
    centralMilestones: undefined,
    supplementStart: previous?.supplementStart || mappedDates.reviewStart,
    supplementDeadline: previous?.supplementDeadline || mappedDates.reviewDeadline,
    criteriaVersionId: previous?.criteriaVersionId || '',
    participatingInstitutionCount: previous?.participatingInstitutionCount || 0,
    applicationCount: previous?.applicationCount || 0,
    defaultSupplementWindowHours: raw.defaultSupplementWindowHours,
    copiedFromSeasonId: raw.copiedFromSeasonId || undefined,
    createdAt: raw.createdAt ? formatVietnamTimestampVi(raw.createdAt) : previous?.createdAt || '',
    updatedAt: raw.updatedAt ? formatVietnamTimestampVi(raw.updatedAt) : previous?.updatedAt || '',
  };
}

export async function createServerSeason(season: Partial<Season> & { copyFromSeasonId?: string }): Promise<ServerSeason> {
  const source = season.copyFromSeasonId;
  const result = await apiRequest<{ data: { season: ServerSeason } }>(
    source ? '/api/v2/admin/seasons/copy-and-prepare' : '/api/v2/seasons',
    {
      method: 'POST',
      body: {
        code: normalizeAcademicYearCode(season.schoolYear),
        name: season.title,
        ...(source ? { sourceSeasonId: source } : { isActive: false }),
        ...toSeasonSchedulePayload(season),
      },
    }
  );
  return result.data.season;
}

export async function updateServerSeason(id: string, updates: Partial<Season>): Promise<ServerSeason> {
  const result = await apiRequest<{ data: { season: ServerSeason } }>(
    `/api/v2/seasons/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: {
        ...(updates.title === undefined ? {} : { name: updates.title }),
        ...toSeasonSchedulePayload(updates),
      },
    }
  );
  return result.data.season;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapBackendSnapshotToFrontend(raw: any, serverSeasons?: ServerSeason[]): Partial<AdminControlPlaneSnapshot> {
  if (!raw || typeof raw !== 'object') return {};

  const portalCounts = raw.portalCounts || {
    individualCount: 0,
    collectiveCount: 0,
    whiteBirdCount: 0,
    byInstitutionId: {} as Record<string, number>,
  };

  // 1. Institutions merged with live application counts and custom server institutions
  const baseInstMap = new Map<string, Institution>(
    INITIAL_INSTITUTIONS.map((inst) => [
      inst.id,
      {
        ...inst,
        applicationCount: portalCounts.byInstitutionId?.[inst.id] ?? 0,
      },
    ])
  );
  if (Array.isArray(raw.institutions)) {
    for (const srvInst of raw.institutions) {
      if (!srvInst?.id || srvInst.id === 'inst-udn' || srvInst.id === 'inst-ufls') continue;
      const existing = baseInstMap.get(srvInst.id);
      if (existing) {
        baseInstMap.set(srvInst.id, {
          ...existing,
          officialName: srvInst.officialName || existing.officialName,
          shortName: srvInst.shortName || existing.shortName,
          status: srvInst.isActive === false ? 'suspended' : 'active',
          applicationCount: portalCounts.byInstitutionId?.[srvInst.id] ?? existing.applicationCount,
        });
      } else {
        baseInstMap.set(srvInst.id, {
          id: srvInst.id,
          code: srvInst.code,
          officialName: srvInst.officialName,
          shortName: srvInst.shortName || srvInst.code || 'ĐV',
          institutionType:
            srvInst.group === 'COLLEGE_JUNIOR_COLLEGE' ? 'college' : 'university',
          organizationContext:
            srvInst.organizationContext || 'Đơn vị đào tạo trên địa bàn TP. Đà Nẵng',
          isUnderUdn: srvInst.group === 'UD_MEMBER_UNIVERSITY',
          schoolReviewUnitId:
            srvInst.group === 'UD_MEMBER_UNIVERSITY'
              ? 'unit-udn'
              : (`unit-${srvInst.id.replace(/^inst-/, '')}` as Institution['schoolReviewUnitId']),
          schoolReviewUnitName: srvInst.officialName,
          eligibilityMode: 'DIRECT_CITY',
          status: srvInst.isActive === false ? 'suspended' : 'active',
          participatingInActiveSeason: srvInst.isActive !== false,
          applicationCount: portalCounts.byInstitutionId?.[srvInst.id] ?? 0,
          contactEmail: srvInst.contactEmail,
          contactPhone: srvInst.contactPhone,
          searchKeywords: srvInst.searchKeywords || [srvInst.shortName || srvInst.officialName],
          createdAt: srvInst.createdAt
            ? new Date(srvInst.createdAt).toLocaleDateString('vi-VN')
            : 'Hôm nay',
          updatedAt: srvInst.updatedAt
            ? new Date(srvInst.updatedAt).toLocaleDateString('vi-VN')
            : 'Hôm nay',
        });
      }
    }
  }

  // 2. Staff Accounts merged with DB staff accounts
  const baseStaffByEmail = new Map<string, StaffAccount>(
    INITIAL_STAFF_ACCOUNTS.map((acc) => [
      acc.email.toLowerCase(),
      { ...acc, assignedApplicationCount: 0 },
    ])
  );
  if (Array.isArray(raw.staffAccounts)) {
    for (const srvStaff of raw.staffAccounts) {
      if (!srvStaff?.email) continue;
      const emailKey = String(srvStaff.email).toLowerCase();
      const existing = baseStaffByEmail.get(emailKey);
      const mappedStatus: StaffAccountStatus =
        srvStaff.inviteStatus === 'PENDING'
          ? 'pending_activation'
          : srvStaff.status === 'SUSPENDED'
          ? 'suspended'
          : srvStaff.status === 'LOCKED'
          ? 'retired'
          : 'active';
      const mappedRole = (srvStaff.roleCode || existing?.primaryRole || 'CITY_OFFICER') as StaffRole;
      baseStaffByEmail.set(emailKey, {
        id: srvStaff.id || existing?.id || `staff-${Date.now()}`,
        fullName: srvStaff.fullName || existing?.fullName || emailKey,
        email: srvStaff.email,
        phone: srvStaff.phone || existing?.phone,
        primaryRole: mappedRole,
        roleLabel: srvStaff.roleLabelVi || existing?.roleLabel || mappedRole,
        unitLabel:
          srvStaff.schoolReviewUnitLabelVi ||
          existing?.unitLabel ||
          'Ban Thư ký Hội Sinh viên Thành phố Đà Nẵng',
        institutionId: srvStaff.institutionId || existing?.institutionId,
        schoolReviewUnitId:
          srvStaff.schoolReviewUnitId || existing?.schoolReviewUnitId || undefined,
        roles: [mappedRole],
        status: mappedStatus,
        assignedApplicationCount: 0,
        lastActiveAt: srvStaff.lastLoginAt
          ? new Date(srvStaff.lastLoginAt).toLocaleString('vi-VN')
          : existing?.lastActiveAt || 'Chưa đăng nhập',
        createdAt: srvStaff.createdAt
          ? new Date(srvStaff.createdAt).toLocaleDateString('vi-VN')
          : existing?.createdAt || 'Hôm nay',
        invitationCode: srvStaff.inviteCode || undefined,
      });
    }
  }

  // 3. Seasons with live application counts
  const seasons = serverSeasons?.map((season) => mapServerSeason(
    season,
    INITIAL_SEASONS.find((initial) => initial.id === season.id)
  ));
  const mappedSeasons: Season[] | undefined = seasons?.map((s) =>
    s.isCurrentActive
      ? {
          ...s,
          applicationCount: portalCounts.individualCount ?? 0,
          collectiveApplicationCount: portalCounts.collectiveCount ?? 0,
        }
      : s
  );

  // 4. Notification Templates mapped from Backend DTOs to Frontend NotificationTemplateConfig
  const mappedTemplates: NotificationTemplateConfig[] = Array.isArray(
    raw.notificationTemplates
  )
    ? raw.notificationTemplates.map((srvTpl: any) => {
        const fallback =
          INITIAL_NOTIFICATION_TEMPLATES.find(
            (t) => t.id === srvTpl.id || t.code === srvTpl.code
          ) || INITIAL_NOTIFICATION_TEMPLATES[0];
        return {
          ...fallback,
          id: srvTpl.id || fallback.id,
          code: srvTpl.code || fallback.code,
          titleVi: srvTpl.nameVi || srvTpl.titleVi || fallback.titleVi,
          subjectTemplate:
            srvTpl.subjectTemplateVi ||
            srvTpl.subjectTemplate ||
            fallback.subjectTemplate,
          bodyTemplate:
            srvTpl.bodyTemplateVi ||
            srvTpl.bodyTemplate ||
            fallback.bodyTemplate ||
            fallback.bodyTemplateVi,
          bodyTemplateVi:
            srvTpl.bodyTemplateVi ||
            srvTpl.bodyTemplate ||
            fallback.bodyTemplateVi,
          supportedVariables:
            srvTpl.supportedVariables || fallback.supportedVariables,
          allowedVariables:
            srvTpl.supportedVariables || fallback.allowedVariables,
          enabled: srvTpl.enabled ?? fallback.enabled,
          updatedAt: srvTpl.updatedAt
            ? new Date(srvTpl.updatedAt).toLocaleString('vi-VN')
            : fallback.updatedAt,
        };
      })
    : INITIAL_NOTIFICATION_TEMPLATES;

  // 5. Workflow Policy mapped from Backend DTO
  const mappedPolicy: WorkflowOperationalPolicy = raw.workflowPolicy
    ? {
        ...INITIAL_WORKFLOW_POLICY,
        defaultSupplementWindowHours:
          raw.workflowPolicy.defaultSupplementWindowHours ??
          INITIAL_WORKFLOW_POLICY.defaultSupplementWindowHours,
        requireCommonPdfForSchoolForwarding:
          raw.workflowPolicy.requirePdfForSchoolForwarding ?? true,
        updatedAt: raw.workflowPolicy.updatedAt
          ? new Date(raw.workflowPolicy.updatedAt).toLocaleString('vi-VN')
          : INITIAL_WORKFLOW_POLICY.updatedAt,
      }
    : INITIAL_WORKFLOW_POLICY;

  // 6. System Health mapped from Backend SystemHealthDiagnosticItemDto
  const mappedHealth: SystemIntegrationHealthItem[] | undefined = Array.isArray(
    raw.systemHealth
  )
    ? raw.systemHealth.map((item: any) => ({
        id: item.component || item.key || item.id,
        key: item.component || item.key || item.id,
        labelVi: item.nameVi || item.labelVi,
        nameVi: item.nameVi || item.labelVi,
        status:
          item.status === 'HEALTHY' || item.status === 'healthy'
            ? 'healthy'
            : 'warning',
        modeLabelVi: item.modeLabelVi,
        detailVi: item.detailVi,
        checkedAt: item.checkedAt,
      }))
    : undefined;

  return {
    institutions: Array.from(baseInstMap.values()),
    staffAccounts: Array.from(baseStaffByEmail.values()),
    ...(mappedSeasons ? { seasons: mappedSeasons } : {}),
    notificationTemplates: mappedTemplates,
    workflowPolicy: mappedPolicy,
    ...(mappedHealth ? { systemHealth: mappedHealth } : {}),
  };
}

export async function fetchAdminSnapshotFromServer(): Promise<Partial<AdminControlPlaneSnapshot> | null> {
  if (!isRealBackendActive()) return null;
  const actor = getApiActorContext();
  if (!actor?.token || actor.role !== 'ADMIN') return null;
  try {
    const [res, seasonResponse] = await Promise.all([
      apiRequest<{ success: boolean; data: unknown }>('/api/v2/admin/control-plane'),
      apiRequest<{ data: { seasons: ServerSeason[] } }>('/api/v2/seasons').catch(() => null),
    ]);
    if (!res?.data) return null;
    return mapBackendSnapshotToFrontend(res.data, seasonResponse?.data.seasons);
  } catch {
    return null;
  }
}

export async function syncAdminActionToServer<T = unknown>(
  path: string,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  body?: unknown
): Promise<T | null> {
  if (!isRealBackendActive()) return null;
  try {
    const normalizedPath = path.startsWith('/api/v2/')
      ? path
      : path.replace(/^\/api\/admin/, '/api/v2/admin');
    return await apiRequest<T>(normalizedPath, { method, body });
  } catch {
    return null;
  }
}

export type {
  AdminControlPlaneSnapshot,
  CollectiveCriterionConfigItem,
  CriteriaVersion,
  Institution,
  NotificationTemplateConfig,
  SchoolReviewUnitConfig,
  Season,
  SeasonReadinessReport,
  StaffAccount,
  SystemIntegrationHealthItem,
  WorkflowOperationalPolicy,
};
