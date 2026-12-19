import { apiRequest, BackendApiError } from '../../../shared/api/httpClient';
import { isBackendMode } from '../../../shared/config/executionMode';
import type { SchoolProgramTab } from './programReviewData';

const endpoint = '/api/v2/school-city-explanations';
export const EXPLANATION_TRACKS = ['INDIVIDUAL', 'COLLECTIVE', 'WHITE_BIRD'] as const satisfies readonly SchoolProgramTab[];
export type ExplanationTrack = (typeof EXPLANATION_TRACKS)[number];

export interface ExplanationEvidence {
  evidenceId: string;
  criterionCode: string;
  declarationId?: string | null;
  requirementId?: string | null;
}

export interface SchoolCityExplanation extends ExplanationEvidence {
  id: string;
  track: ExplanationTrack;
  applicationId: string;
  applicantLabel?: string | null;
  submittedRevision: number;
  forwardingBatchId: string;
  fileName: string;
  unitName: string;
  source?: 'portal' | 'relational';
  studentCode?: string | null;
  evidenceObjectId?: string | null;
  contextLabel?: string | null;
  question?: string;
  status: 'REQUESTED' | 'RESPONDED' | 'RESOLVED' | 'EXPIRED';
  requestedAt: string;
  requestedByName?: string | null;
  closesAt: string;
  responseText?: string | null;
  respondedAt?: string | null;
  respondedByName?: string | null;
  resolutionNote?: string | null;
  resolvedAt?: string | null;
  resolvedByName?: string | null;
  canRespond: boolean;
  canResolve: boolean;
}

export interface ExplanationList {
  items: SchoolCityExplanation[];
  capabilities?: {
    enabled: boolean;
    submittedRevision?: number;
    forwardingBatchId?: string;
    unitName?: string;
    canRequest: boolean;
    opensAt: string | null;
    closesAt: string | null;
    legacySupplementsLocked?: boolean;
    canAdvance?: boolean;
  };
}

interface Envelope<Data> {
  data: Data;
}

export async function loadSchoolCityExplanations(
  track: ExplanationTrack,
  { applicationId, seasonId }: { applicationId?: string; seasonId?: string },
): Promise<ExplanationList> {
  if (!isBackendMode()) return { items: [] };
  const query = new URLSearchParams({ track });
  if (applicationId) query.set('applicationId', applicationId);
  if (seasonId) query.set('seasonId', seasonId);
  try {
    const result = await apiRequest<Envelope<ExplanationList>>(`${endpoint}?${query}`);
    return result.data ?? { items: [] };
  } catch (cause) {
    if (cause instanceof BackendApiError && (cause.status === 404 || cause.status === 403)) return { items: [] };
    throw cause;
  }
}

function postExplanation(path: string, body: object) {
  return apiRequest<Envelope<SchoolCityExplanation>>(path, { method: 'POST', body }).then(({ data }) => {
    if (!data?.id) throw new Error('Máy chủ chưa xác nhận thao tác. Vui lòng thử lại.');
    return data;
  });
}

export function createExplanationRequest(input: ExplanationEvidence & {
  track: ExplanationTrack;
  applicationId: string;
  submittedRevision: number;
  forwardingBatchId: string;
  question: string;
  requestId: string;
}) {
  return postExplanation(endpoint, input);
}

export function respondToExplanationRequest(id: string, text: string, requestId: string) {
  return postExplanation(`${endpoint}/${encodeURIComponent(id)}/response`, { text, requestId });
}

export function resolveExplanationRequest(id: string, note: string, requestId: string) {
  return postExplanation(`${endpoint}/${encodeURIComponent(id)}/resolve`, { note, requestId });
}

export interface ExplanationAttempt {
  signature: string;
  requestId: string;
}

export function sameExplanationAttempt(previous: ExplanationAttempt | null, parts: readonly string[]): ExplanationAttempt {
  const signature = JSON.stringify(parts);
  return previous?.signature === signature ? previous : { signature, requestId: crypto.randomUUID() };
}

export const EXPLANATION_STATUS_LABELS = {
  REQUESTED: 'Chờ trường giải trình',
  RESPONDED: 'Đã gửi giải trình',
  RESOLVED: 'Đã xử lý',
  EXPIRED: 'Hết hạn',
} satisfies Record<SchoolCityExplanation['status'], string>;

export function getExplanationError(cause: unknown) {
  if (cause instanceof BackendApiError && !cause.status) return 'Mất kết nối. Nội dung vẫn được giữ, hãy thử lại.';
  return cause instanceof Error ? cause.message : 'Không thể tải hoặc lưu giải trình. Vui lòng thử lại.';
}
