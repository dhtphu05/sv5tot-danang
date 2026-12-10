import { z } from 'zod';
import { ApiError } from '../../shared/errors/apiError';
import { formatVietnamTimestampVi } from '../seasons/seasonTimeline.helper';

export const collectiveReviewCriteria = ['TT01', 'TT02', 'TT03', 'TT04'] as const;

export interface ProgramSchoolReview {
  seasonId: string;
  unitId: string;
  status: 'pending' | 'supplement_requested' | 'supplement_returned' | 'recommended' | 'not_recommended' | 'forwarded';
  version: number;
  criteria: Record<string, { status: 'met' | 'not_met'; note?: string }>;
  recheckCriteria?: string[];
  submittedAt: string;
  startedAt?: string;
  concludedAt?: string;
  submittedRevision?: number;
  lastResubmittedAt?: string;
  lastUnitAmendment?: {
    criteria: string[];
    publishedAt: string;
    unitName: string;
    closedRequestIds: string[];
  };
  supplement?: {
    criteria: string[];
    note: string;
    requestedAt: string;
    respondedAt?: string;
    responseNote?: string;
    resolvedAt?: string;
    resolvedByUserId?: string;
    resolvedByUnitId?: string;
    resolvedByUnitName?: string;
    resolvedByName?: string;
  };
  summaryNote?: string;
  forwardingBatchId?: string;
  forwardedAt?: string;
}

const expectedVersion = z.number().int().positive();
const criterion = z.string().trim().min(1).max(10);
const note = z.string().trim().max(5000);

export const programSchoolReviewActionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('criterion'), criterion, judgment: z.enum(['met', 'not_met']), note: note.optional(), expectedVersion }),
  z.object({ action: z.literal('request_supplement'), criteria: z.array(criterion).min(1).max(4), note: note.min(1), expectedVersion }),
  z.object({ action: z.literal('resubmit'), note: note.optional(), expectedVersion }),
  z.object({ action: z.literal('complete'), recommendation: z.enum(['recommended', 'not_recommended']), note: note.optional(), expectedVersion }),
]);

export type ProgramSchoolReviewAction = z.infer<typeof programSchoolReviewActionSchema>;

type ReviewSeason = {
  isActive: boolean;
  individualSubmissionStart: Date | string;
  schoolReviewStartAt?: Date | string | null;
  schoolReviewEndAt?: Date | string | null;
  schoolForwardingDeadline: Date | string;
};

export function assertProgramSchoolReviewOpen(season: ReviewSeason, now = new Date()): void {
  const opens = new Date(season.schoolReviewStartAt ?? season.individualSubmissionStart);
  const closes = new Date(season.schoolReviewEndAt ?? season.schoolForwardingDeadline);
  if (!season.isActive || !Number.isFinite(opens.getTime()) || !Number.isFinite(closes.getTime()) || now < opens || now > closes) {
    throw ApiError.badRequest('Thời gian sơ tuyển và bổ sung cấp đơn vị (T02) hiện đã đóng.', 'SCHOOL_REVIEW_WINDOW_CLOSED');
  }
}

export function assertProgramForwardingOpen(
  season: { collectiveSubmissionEnd: Date | string; schoolForwardingDeadline: Date | string },
  now = new Date()
): void {
  const submissionEnd = new Date(season.collectiveSubmissionEnd);
  const forwardingEnd = new Date(season.schoolForwardingDeadline);
  if (!Number.isFinite(submissionEnd.getTime()) || now <= submissionEnd) {
    throw ApiError.badRequest(
      'Đơn vị chỉ được chốt đợt chuyển hồ sơ Tập thể hoặc 9/1 sau khi cổng nộp hồ sơ T04 đóng.',
      'PROGRAM_SUBMISSION_WINDOW_OPEN'
    );
  }
  if (!Number.isFinite(forwardingEnd.getTime()) || now > forwardingEnd) {
    throw ApiError.badRequest(
      `Đã quá hạn chuyển hồ sơ T03 (${formatVietnamTimestampVi(forwardingEnd)}).`,
      'SCHOOL_FORWARDING_WINDOW_CLOSED'
    );
  }
}

export function createProgramSchoolReview(input: { seasonId: string; unitId: string; now: Date }): ProgramSchoolReview {
  return {
    seasonId: input.seasonId,
    unitId: input.unitId,
    status: 'pending',
    version: 1,
    submittedAt: input.now.toISOString(),
    criteria: {},
  };
}

export function isProgramSchoolReviewAwaitingTransfer(review?: ProgramSchoolReview | null): boolean {
  return Boolean(typeof review?.submittedAt === 'string' && review.submittedAt.trim() && review.status !== 'forwarded');
}

export function isUnreviewedProgram(review?: ProgramSchoolReview | null): boolean {
  return Boolean(review &&
    review.status === 'pending' &&
    review.version === (review.submittedRevision ?? 1) &&
    review.seasonId && review.unitId &&
    Number.isFinite(Date.parse(review.submittedAt)) &&
    review.criteria && Object.keys(review.criteria).length === 0 &&
    !review.startedAt && !review.supplement && !review.summaryNote &&
    !review.forwardingBatchId && !review.forwardedAt);
}

export function markProgramResubmitted(
  review: ProgramSchoolReview,
  version: number,
  now: Date
): ProgramSchoolReview {
  if (!isUnreviewedProgram(review)) throw ApiError.conflict('Cán bộ đã bắt đầu xử lý hồ sơ.', 'REVISION_REVIEW_STARTED');
  return {
    ...review,
    version: review.version + 1,
    submittedRevision: version,
    lastResubmittedAt: now.toISOString(),
  };
}

export function applyProgramSchoolReviewAction(
  review: ProgramSchoolReview,
  action: ProgramSchoolReviewAction,
  requiredCriteria: readonly string[],
  now: Date,
  applicableCriteria: readonly string[] = requiredCriteria
): ProgramSchoolReview {
  if (review.version !== action.expectedVersion) {
    throw ApiError.conflict('Kết quả sơ tuyển đã thay đổi. Vui lòng tải lại hồ sơ.', 'VERSION_CONFLICT');
  }
  if (review.status === 'forwarded') {
    throw ApiError.conflict('Hồ sơ đã được cấp đơn vị chuyển lên Thành phố.', 'SCHOOL_REVIEW_FORWARDED');
  }
  const nowIso = now.toISOString();
  const concludedAt = review.concludedAt ?? (
    review.status === 'recommended' || review.status === 'not_recommended' ? nowIso : undefined
  );
  const next = {
    ...review, version: review.version + 1, startedAt: review.startedAt ?? nowIso,
    ...(concludedAt ? { concludedAt } : {}),
  };
  if (action.action === 'resubmit') {
    if (review.status !== 'supplement_requested' || !review.supplement) {
      throw ApiError.conflict('Hồ sơ hiện không chờ người lập bổ sung.', 'INVALID_WORKFLOW_STATE');
    }
    const supplement = review.supplement;
    return {
      ...next,
      status: 'supplement_returned',
      criteria: Object.fromEntries(Object.entries(review.criteria).filter(([code]) => !supplement.criteria.includes(code))),
      supplement: { ...supplement, respondedAt: now.toISOString(), responseNote: action.note },
    };
  }
  if (review.status === 'supplement_requested') {
    throw ApiError.conflict('Hồ sơ đang chờ người lập bổ sung.', 'OPEN_SUPPLEMENTS_PENDING');
  }
  switch (action.action) {
    case 'criterion':
      if (!applicableCriteria.includes(action.criterion)) {
        throw ApiError.badRequest('Tiêu chuẩn không áp dụng cho hồ sơ này.', 'INVALID_CRITERION');
      }
      return {
        ...next,
        status: review.status === 'supplement_returned' ? 'supplement_returned' : 'pending',
        criteria: { ...review.criteria, [action.criterion]: { status: action.judgment, note: action.note } },
        ...(review.recheckCriteria ? { recheckCriteria: review.recheckCriteria.filter((code) => code !== action.criterion) } : {}),
        summaryNote: undefined,
      };
    case 'request_supplement':
      if (action.criteria.some((code) => !applicableCriteria.includes(code))) {
        throw ApiError.badRequest('Yêu cầu bổ sung chứa tiêu chuẩn không áp dụng.', 'INVALID_CRITERION');
      }
      return {
        ...next,
        status: 'supplement_requested',
        supplement: { criteria: [...new Set(action.criteria)], note: action.note, requestedAt: now.toISOString() },
        summaryNote: undefined,
      };
    case 'complete':
      if (review.recheckCriteria?.length || requiredCriteria.some((code) => !review.criteria[code])) {
        throw ApiError.badRequest('Cần đánh giá đầy đủ các tiêu chuẩn bắt buộc trước khi kết luận.', 'SCHOOL_REVIEW_INCOMPLETE');
      }
      return { ...next, status: action.recommendation, summaryNote: action.note, concludedAt: concludedAt ?? nowIso };
  }
}

export function isCollectiveAtCity(app: { workflowStatus: string; schoolReview?: unknown }): boolean {
  const review = app.schoolReview as Partial<ProgramSchoolReview> | null | undefined;
  return app.workflowStatus !== 'DRAFT' && app.workflowStatus !== 'SCHOOL_REVIEW' &&
    (review == null || (review.status === 'forwarded' && Boolean(review.forwardingBatchId)));
}

export function assertCollectiveAtCity(app: { workflowStatus: string; schoolReview?: unknown }): void {
  if (!isCollectiveAtCity(app)) {
    throw ApiError.forbidden('Hồ sơ tập thể đang ở bước cấp đơn vị.', 'APPLICATION_NOT_AT_CITY');
  }
}
