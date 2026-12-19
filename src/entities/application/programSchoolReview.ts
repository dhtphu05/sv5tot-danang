import { apiRequest, getApiActorContext } from '../../shared/api/httpClient';
import { resolveSchoolReviewUnit } from '../../staff/schoolReviewTypes';

export interface ProgramSchoolReview {
  seasonId: string;
  unitId: string;
  status: 'pending' | 'supplement_requested' | 'supplement_returned' | 'recommended' | 'not_recommended' | 'forwarded';
  version: number;
  submittedRevision?: number;
  recheckCriteria?: string[];
  lastUnitAmendment?: unknown;
  criteria: Record<string, { status: 'met' | 'not_met'; note?: string }>;
  submittedAt: string;
  supplement?: {
    criteria: string[];
    note: string;
    requestedAt: string;
    respondedAt?: string;
    responseNote?: string;
    resolvedAt?: string;
    resolvedByName?: string;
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

type ProgramSaveStatus = 'saving' | 'saved' | 'failed';

type ProgramSaveState<T> = {
  status: ProgramSaveStatus;
  revision: string;
  confirmedAt?: string;
  confirmation?: number;
  draft?: T;
};

type ProgramApplicationDraft = {
  id: string;
  status?: string;
  updatedAt?: string;
  schoolReview?: Pick<ProgramSchoolReview, 'status' | 'version'>;
};

export function createProgramApplicationWriter<T extends ProgramApplicationDraft>(track: 'collective' | 'white-bird') {
  const writes = new Map<string, Promise<unknown>>();
  const saveStates = new Map<string, ProgramSaveState<T>>();
  const listeners = new Set<() => void>();
  let confirmations = 0;

  const scopeFor = (actor = getApiActorContext()) =>
    `5tot-program-draft:${track}:${JSON.stringify([actor?.userId, actor?.userEmail, actor?.role])}`;

  // Keep unconfirmed edits in this tab so another tab's refresh cannot overwrite them.
  const readPending = (scope: string): T[] => {
    if (typeof window === 'undefined') return [];
    try {
      const stored: unknown = JSON.parse(window.sessionStorage.getItem(scope) || '[]');
      return Array.isArray(stored) ? stored.filter((item) => typeof item?.id === 'string') : [];
    } catch {
      return [];
    }
  };

  const savePending = (scope: string, id: string, draft?: T) => {
    if (typeof window === 'undefined') return;
    try {
      const pending = readPending(scope).filter((item) => item.id !== id);
      if (draft) pending.push(draft);
      if (pending.length) window.sessionStorage.setItem(scope, JSON.stringify(pending));
      else window.sessionStorage.removeItem(scope);
    } catch {
      // Session storage can be unavailable. Keep the live status in memory.
    }
  };

  const publish = () => {
    listeners.forEach((listener) => listener());
  };

  const save = (application: T, { preserveDraft = true } = {}) => {
    const scope = scopeFor();
    const key = `${scope}:${application.id}`;
    const revision = application.updatedAt ?? '';
    const previous = writes.get(application.id);
    const write = (previous?.catch(() => undefined) ?? Promise.resolve()).then(async () => {
      if (scope !== scopeFor()) {
        throw new Error('Phiên làm việc đã thay đổi. Vui lòng mở lại hồ sơ trước khi gửi.');
      }
      const response = await apiRequest<{ success: boolean; data: T }>(
        `/api/v2/portal/${track}/applications/${encodeURIComponent(application.id)}`,
        { method: 'PUT', body: { application } }
      );
      if (!preserveDraft && scope !== scopeFor()) {
        throw new Error('Phiên làm việc đã thay đổi. Vui lòng mở lại hồ sơ.');
      }
      if (response?.success !== true || response.data?.id !== application.id) {
        throw new Error('Máy chủ chưa xác nhận lưu hồ sơ.');
      }
      return response;
    });
    const saving: ProgramSaveState<T> = { status: 'saving', revision, draft: preserveDraft ? application : undefined };
    writes.set(application.id, write);
    saveStates.set(key, saving);
    savePending(scope, application.id, saving.draft);
    publish();

    const finish = (status: 'saved' | 'failed', confirmedAt?: string) => {
      if (writes.get(application.id) === write) writes.delete(application.id);
      if (saveStates.get(key) !== saving) return;
      if (status === 'saved') {
        saveStates.set(key, {
          status,
          revision: preserveDraft ? revision : confirmedAt ?? revision,
          confirmedAt,
          confirmation: ++confirmations,
        });
        savePending(scope, application.id);
      } else {
        saveStates.set(key, { ...saving, status });
      }
      publish();
    };
    void write.then(({ data }) => finish('saved', data.updatedAt), () => finish('failed'));
    return write;
  };

  return Object.assign(save, {
    getSaveStatus(id: string): ProgramSaveStatus | undefined {
      const scope = scopeFor();
      return saveStates.get(`${scope}:${id}`)?.status ??
        (readPending(scope).some((draft) => draft.id === id) ? 'failed' : undefined);
    },
    subscribeToSaveStatus(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    getHydrationCheckpoint: () => confirmations,
    mergeLocalDrafts(remote: T[], local: T[], checkpoint = confirmations): T[] {
      const scope = scopeFor();
      const applications = new Map(remote.map((item) => [item.id, item]));
      const pending = new Map(readPending(scope).map((draft) => [draft.id, draft]));
      for (const [key, state] of saveStates) {
        if (state.draft && key.startsWith(`${scope}:`)) pending.set(state.draft.id, state.draft);
      }
      const candidates = new Map(local.map((item) => [item.id, item]));
      for (const [id, draft] of pending) candidates.set(id, draft);
      for (const item of candidates.values()) {
        const key = `${scope}:${item.id}`;
        const server = applications.get(item.id);
        const state = saveStates.get(key);
        const workflowChanged = server && (
          server.status !== item.status ||
          server.schoolReview?.status !== item.schoolReview?.status ||
          server.schoolReview?.version !== item.schoolReview?.version
        );
        if (workflowChanged) {
          if (state?.status !== 'saving' && (state || pending.has(item.id))) {
            savePending(scope, item.id);
            saveStates.delete(key);
          }
          continue;
        }
        const olderResponse = state?.status === 'saved' && state.revision === (item.updatedAt ?? '') && (
          server ? Date.parse(server.updatedAt ?? '') < Date.parse(state.confirmedAt ?? '')
            : (state.confirmation ?? 0) > checkpoint
        );
        if (pending.has(item.id) || olderResponse) applications.set(item.id, item);
      }
      return [...applications.values()];
    },
  });
}
