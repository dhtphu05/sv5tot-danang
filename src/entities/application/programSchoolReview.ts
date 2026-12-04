import { apiRequest, getApiActorContext } from '../../shared/api/httpClient';
import { resolveSchoolReviewUnit } from '../../staff/schoolReviewTypes';

export interface ProgramSchoolReview {
  seasonId: string;
  unitId: string;
  status: 'pending' | 'supplement_requested' | 'supplement_returned' | 'recommended' | 'not_recommended' | 'forwarded';
  version: number;
  criteria: Record<string, { status: 'met' | 'not_met'; note?: string }>;
  submittedAt: string;
  supplement?: {
    criteria: string[];
    note: string;
    requestedAt: string;
    respondedAt?: string;
    responseNote?: string;
  };
  summaryNote?: string;
  forwardingBatchId?: string;
  forwardedAt?: string;
}

export const PROGRAM_SCHOOL_REVIEW_LABELS: Record<ProgramSchoolReview['status'], string> = {
  pending: 'Đã nộp · Chờ đơn vị sơ tuyển',
  supplement_requested: 'Đơn vị yêu cầu bổ sung',
  supplement_returned: 'Đã gửi bổ sung · Chờ đơn vị xét lại',
  recommended: 'Đơn vị đề xuất · Chờ chuyển Thành phố',
  not_recommended: 'Đơn vị không đề xuất',
  forwarded: 'Đơn vị đã chuyển hồ sơ lên Thành phố',
};

export function canEditSchoolSupplement(review: ProgramSchoolReview | undefined, criterion?: string): boolean {
  return review?.status === 'supplement_requested' &&
    (!criterion || Boolean(review.supplement?.criteria.includes(criterion)));
}

export function resolveProgramSchoolUnit(institutionId?: string) {
  const normalized = institutionId?.trim().toLowerCase() || '';
  return resolveSchoolReviewUnit(normalized && !normalized.startsWith('inst-') ? `inst-${normalized}` : normalized);
}

export function withDraftSchoolUnit<T extends {
  status: string;
  institutionId?: string;
  schoolReviewUnitName?: string;
}>(application: T): T {
  if (application.status !== 'draft' || application.schoolReviewUnitName) return application;
  const routing = resolveProgramSchoolUnit(application.institutionId);
  return routing.resolved && routing.unit
    ? { ...application, schoolReviewUnitId: routing.unit.id, schoolReviewUnitName: routing.unit.officialName }
    : application;
}

export function createDemoProgramReview(unitId: string, academicYear: string, now: string): ProgramSchoolReview {
  return {
    seasonId: `season-${academicYear.replace(/\s+/g, '').replace(/[–—]/g, '-')}`,
    unitId,
    status: 'pending',
    version: 1,
    criteria: {},
    submittedAt: now,
  };
}

export function returnDemoSchoolSupplement(review: ProgramSchoolReview, now: string): ProgramSchoolReview {
  return {
    ...review,
    status: 'supplement_returned',
    version: review.version + 1,
    supplement: review.supplement && { ...review.supplement, respondedAt: now },
  };
}

export function createProgramApplicationWriter<T extends { id: string }>(track: 'collective' | 'white-bird') {
  const writes = new Map<string, Promise<unknown>>();

  return (application: T) => {
    const actor = getApiActorContext();
    const previous = writes.get(application.id);
    const write = (previous?.catch(() => undefined) ?? Promise.resolve()).then(() => {
      const currentActor = getApiActorContext();
      if (actor?.userId !== currentActor?.userId || actor?.userEmail !== currentActor?.userEmail ||
          actor?.role !== currentActor?.role) {
        throw new Error('Phiên làm việc đã thay đổi. Vui lòng mở lại hồ sơ trước khi gửi.');
      }
      return apiRequest<{ success: boolean; data: T }>(
        `/api/v2/portal/${track}/applications/${encodeURIComponent(application.id)}`,
        { method: 'PUT', body: { application } }
      );
    });
    writes.set(application.id, write);
    const clear = () => {
      if (writes.get(application.id) === write) writes.delete(application.id);
    };
    void write.then(clear, clear);
    return write;
  };
}
