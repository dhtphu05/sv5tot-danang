import type { WhiteBirdApplication } from '../components/white-bird/whiteBirdTypes';
import { apiRequest, getApiActorContext } from '../shared/api/httpClient';
import type { CollectiveApplication } from './collectiveTypes';
import { isCollectiveCityEligible, isWhiteBirdCityEligible } from './programCityEligibility';

type Program = CollectiveApplication | WhiteBirdApplication;

export function isProgramAtCommittee(app: Program): boolean {
  return 'tt01' in app
    ? ['city_review_completed', 'committee_pending', 'finalized', 'published'].includes(app.status)
    : ['awaiting_committee', 'recognized', 'not_recognized'].includes(app.status);
}

export function canRecallProgramReview(app: Program): boolean {
  if (!app.schoolReview?.unitId || !app.schoolReview.seasonId) return false;
  if ('tt01' in app) {
    return isCollectiveCityEligible(app) &&
      (app.status === 'city_review_completed' || app.status === 'committee_pending') &&
      !app.committeeOutcome && !app.finalResult;
  }
  return isWhiteBirdCityEligible(app) && app.status === 'awaiting_committee' &&
    !app.decisionDate && !app.decisionNumber && !app.decidedByName;
}

export async function recallProgramReview<T extends Program>(app: T, reason: string): Promise<T> {
  const actor = getApiActorContext();
  if (actor?.role !== 'CITY_OFFICER' || !canRecallProgramReview(app)) {
    throw new Error('Hồ sơ không còn đủ điều kiện thu hồi.');
  }
  if (!reason.trim() || reason.trim().length > 1000) throw new Error('Vui lòng nhập lý do thu hồi từ 1 đến 1.000 ký tự.');
  const track = 'tt01' in app ? 'collective' : 'white-bird';
  const expectedSubmittedRevision = app.submittedRevision ?? app.schoolReview?.submittedRevision ?? 1;
  const response = await apiRequest<{ success: boolean; data: T & { cityRecallId: string } }>(
    `/api/v2/portal/${track}/applications/${encodeURIComponent(app.id)}/recall`,
    { method: 'POST', body: { expectedUpdatedAt: app.updatedAt, expectedSubmittedRevision, reason: reason.trim() } },
  );
  const latest = getApiActorContext();
  if (actor.userId !== latest?.userId || actor.role !== latest?.role) {
    throw new Error('Phiên làm việc đã thay đổi. Vui lòng mở lại hồ sơ.');
  }
  const saved = response.data;
  if (!response.success || saved?.id !== app.id || !saved.cityRecallId ||
      saved.status !== (track === 'collective' ? 'city_in_review' : 'under_review') ||
      (saved.submittedRevision ?? saved.schoolReview?.submittedRevision ?? 1) !== expectedSubmittedRevision) {
    throw new Error('Máy chủ chưa xác nhận thu hồi hồ sơ. Vui lòng tải lại.');
  }
  return saved;
}
