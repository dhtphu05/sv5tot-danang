import { createContext, useEffect, useMemo, useState } from 'react';
import { isConfirmedOcr, type DeclarationQuickOcrInsight, type OcrEvidenceExtractionResult, type OcrLookup } from '../../../shared/api/copilotApi';
import { apiRequest, BackendApiError, getApiActorContext } from '../../../shared/api/httpClient';
import { isBackendMode } from '../../../shared/config/executionMode';
import type { SchoolProgramTab } from '../school/programReviewData';

interface CityAiRequest {
  actorId: string;
  track: SchoolProgramTab;
  applicationId: string;
  submittedRevision?: number;
}

export interface CityAiItem {
  evidenceId: string;
  criterionCode: string;
  fileName: string;
  requirementId?: string | null;
  declarationId?: string | null;
  status: 'READY' | 'PENDING' | 'FAILED';
  result?: {
    ocr: OcrEvidenceExtractionResult;
    preliminaryStatus: DeclarationQuickOcrInsight['status'];
    summary: string;
  };
}

export interface CityAiReviewData {
  enabled: true;
  track: SchoolProgramTab;
  applicationId: string;
  submittedRevision: number;
  ready: number;
  pending: number;
  pauseReason?: 'BUDGET' | 'PROVIDER' | 'WORKER';
  failed: number;
  retryable?: number;
  total: number;
  items: CityAiItem[];
}

type CityAiResponse = { data: CityAiReviewData | { enabled: false } };

function isCityActor(actorId: string) {
  const actor = getApiActorContext();
  return isBackendMode() && actor?.role === 'CITY_OFFICER' && actor.userId === actorId;
}

export async function getCityAiReview(request: CityAiRequest, retry = false) {
  const { actorId, track, applicationId, submittedRevision } = request;
  if (!isCityActor(actorId)) return;
  const path = `/api/v2/city-ai/${track}/${encodeURIComponent(applicationId)}`;
  try {
    const { data } = retry
      ? await apiRequest<CityAiResponse>(`${path}/retry`, { method: 'POST' })
      : await apiRequest<CityAiResponse>(path);
    if (!isCityActor(actorId) || data.enabled === false) return;
    if (data.track !== track || data.applicationId !== applicationId ||
        (submittedRevision != null && data.submittedRevision !== submittedRevision) ||
        !Array.isArray(data.items) || data.items.some(item => !item.criterionCode || !item.evidenceId ||
          (item.status === 'READY' && item.result?.ocr?.evidenceId !== item.evidenceId))) {
      throw new Error('Kết quả AI chưa khớp phiên bản hồ sơ.');
    }
    return data;
  } catch (error) {
    if (error instanceof BackendApiError && [403, 404].includes(error.status)) return;
    throw error;
  }
}

export function isCityAiMatch(item: CityAiItem) {
  return item.status === 'READY' && item.result?.preliminaryStatus === 'preliminary_meets' &&
    isConfirmedOcr(item.result.ocr, item.evidenceId);
}

// A single upload can support multiple declarations. Never share its assessment across occurrences.
export function indexCityAiReview(items: CityAiItem[]): OcrLookup {
  const key = (evidenceId: string, criterion: string, requirement?: string | null, declaration?: string | null) =>
    JSON.stringify([evidenceId, criterion.toUpperCase(), requirement, declaration]);
  const results = new Map<string, OcrEvidenceExtractionResult>();
  for (const item of items) {
    if (item.status === 'READY' && item.result?.ocr?.evidenceId === item.evidenceId) {
      const { ocr, summary } = item.result;
      // The server also compares the nominee and program thresholds. A text match alone cannot override a warning.
      const assessment = isCityAiMatch(item) ? ocr : {
        ...ocr,
        matchWithDeclaration: ocr.matchWithDeclaration === 'matched' ? 'partial' as const : ocr.matchWithDeclaration,
        discrepancyNote: item.result.preliminaryStatus === 'preliminary_meets'
          ? 'Cần đối chiếu trực tiếp với tệp gốc.' : summary || ocr.discrepancyNote,
      };
      results.set(key(item.evidenceId, item.criterionCode, item.requirementId, item.declarationId), assessment);
    }
  }
  return (id, criterion, requirement, declaration) => results.get(key(id, criterion, requirement, declaration));
}

export function canRetryCityAi(data?: CityAiReviewData) {
  return !!data && !data.pauseReason && data.failed > 0 && (data.retryable ?? data.failed) > 0;
}

export interface CityAiReview {
  data?: CityAiReviewData;
  error?: boolean;
  loading?: boolean;
  retrying?: boolean;
  refresh: (retry?: boolean) => void;
}

const emptyReview: CityAiReview = { refresh() {} };
export const CityAiContext = createContext<CityAiReview & { lookup?: OcrLookup }>(emptyReview);

export function watchCityAiReview(request: CityAiRequest, setState: (review: CityAiReview & { request: CityAiRequest }) => void) {
  let disposed = false;
  let busy = false;
  let timer: number | undefined;
  let delay = 15_000;
  let data: CityAiReviewData | undefined;
  const refresh = async (retry = false) => {
    if (disposed || busy || (retry && !canRetryCityAi(data))) return;
    busy = true;
    window.clearTimeout(timer);
    if (retry || !data) setState({ request, data, refresh, loading: !data, retrying: retry });
    try {
      const previousPending = data?.pending;
      data = await getCityAiReview(request, retry);
      if (disposed) return;
      setState({ request, data, refresh });
      if (data?.pending && !document.hidden) {
        delay = !retry && data.pending === previousPending ? Math.min(60_000, delay * 2) : 15_000;
        timer = window.setTimeout(refresh, data.pauseReason ? 300_000 : delay);
      }
    } catch {
      if (!disposed) setState({ request, error: true, refresh });
      data = undefined;
    } finally {
      busy = false;
    }
  };
  const onVisibility = () => {
    window.clearTimeout(timer);
    if (!document.hidden && data?.pending) void refresh();
  };
  document.addEventListener('visibilitychange', onVisibility);
  void refresh();
  return () => {
    disposed = true;
    window.clearTimeout(timer);
    document.removeEventListener('visibilitychange', onVisibility);
  };
}

export function useCityAiReview(track: SchoolProgramTab, actorId: string, applicationId?: string, submittedRevision?: number) {
  const id = applicationId && isCityActor(actorId) ? applicationId : undefined;
  const request = useMemo(() => id ? { track, actorId, applicationId: id, submittedRevision } : undefined,
    [track, actorId, id, submittedRevision]);
  const [state, setState] = useState<CityAiReview & { request: CityAiRequest }>();

  useEffect(() => request && watchCityAiReview(request, setState), [request]);

  const review = request && state?.request === request ? state : emptyReview;
  const lookup = useMemo(() => review.data && indexCityAiReview(review.data.items), [review.data]);
  return useMemo(() => ({ ...review, lookup }), [review, lookup]);
}
