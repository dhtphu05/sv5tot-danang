import { formatVietnamTimestampVi } from '@5tot/contracts';
import type { StaffNotificationItem, StaffRole } from '../../types';
import { SCHOOL_PROGRAM_LABELS } from './programReviewData';
import { normalizeVietnameseText } from '../../../demo/fixtures/institutionRegistry';
import { getPathForStaffRoute } from '../../permissions';
import type { ExplanationTrack, SchoolCityExplanation } from './schoolCityExplanationApi';

type Status = SchoolCityExplanation['status'];

export const schoolTabs = {
  REQUESTED: 'Cần giải trình',
  RESPONDED: 'Đã gửi',
  RESOLVED: 'Đã xử lý',
  EXPIRED: 'Quá hạn',
} satisfies Record<Status, string>;

export const cityTabs = {
  RESPONDED: 'Cần xem phản hồi',
  REQUESTED: 'Chờ đơn vị',
  RESOLVED: 'Đã xử lý',
  EXPIRED: 'Quá hạn',
} satisfies Record<Status, string>;

const reviewRoutes = {
  INDIVIDUAL: 'application_review',
  COLLECTIVE: 'collective_review',
  WHITE_BIRD: 'white_bird_review',
} as const;

export function explanationReviewUrl(item: SchoolCityExplanation) {
  const route = getPathForStaffRoute(reviewRoutes[item.track], item.applicationId);
  return route + '?explanationId=' + encodeURIComponent(item.id);
}

export function explanationNotifications(
  items: readonly SchoolCityExplanation[],
  role: StaffRole,
): StaffNotificationItem[] {
  const school = role === 'SCHOOL_OFFICER';
  if (!school && role !== 'CITY_OFFICER') return [];
  return items.filter(item => school ? item.canRespond : item.canResolve).map(item => {
    const expired = item.status === 'EXPIRED';
    return {
      id: 'explanation:' + item.id,
      targetRoles: [role],
      title: school ? 'Thành phố yêu cầu giải trình' :
        expired ? 'Đã hết hạn trả lời, cần xử lý yêu cầu' : 'Đơn vị đã gửi giải trình',
      summary: school ? 'Hạn trả lời · ' + formatVietnamTimestampVi(item.closesAt) :
        'Mở minh chứng để xem và xử lý yêu cầu.',
      categoryLabel: 'Giải trình · ' + SCHOOL_PROGRAM_LABELS[item.track],
      timestamp: formatVietnamTimestampVi(school ? item.requestedAt : expired ? item.closesAt : item.respondedAt),
      isUnread: false,
      tone: expired ? 'warning' : 'brand',
      targetRoute: school ? 'school_city_explanations' : reviewRoutes[item.track],
      targetApplicationId: school ? undefined : item.applicationId,
      targetExplanationId: item.id,
    };
  });
}

export function buildExplanationInbox(
  items: readonly SchoolCityExplanation[],
  status: Status,
  track: ExplanationTrack | '',
  search: string,
) {
  const term = normalizeVietnameseText(search.trim());
  const counts = { REQUESTED: 0, RESPONDED: 0, RESOLVED: 0, EXPIRED: 0 };
  const matches = items.filter((item) => {
    if (track && item.track !== track) return false;
    if (term && !normalizeVietnameseText([
      item.applicationId, item.applicantLabel, item.studentCode, item.fileName, item.unitName, item.contextLabel,
    ].join(' ')).includes(term)) return false;
    counts[item.status]++;
    return status === item.status;
  });
  const byApplication = new Map<string, SchoolCityExplanation[]>();
  matches.sort((a, b) => Date.parse(a.closesAt) - Date.parse(b.closesAt));
  for (const item of matches) {
    const key = item.track + ':' + item.applicationId;
    const group = byApplication.get(key);
    if (group) group.push(item);
    else byApplication.set(key, [item]);
  }
  const groups = Array.from(byApplication.values());
  return { counts, groups, rows: groups.flat() };
}

export function nextExplanationId(rows: readonly SchoolCityExplanation[], current: string) {
  const index = rows.findIndex(item => item.id === current);
  return index >= 0 && rows.length > 1 ? rows[(index + 1) % rows.length].id : undefined;
}
