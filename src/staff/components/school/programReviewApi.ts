import { apiRequest, getApiActorContext, getApiBaseUrl, notifySessionExpired } from '../../../shared/api/httpClient';
import { isBackendMode } from '../../../shared/config/executionMode';
import { resolveCanonicalMimeType } from '../../../shared/api/r2EvidenceClient';
import { isRevisionEvidenceId } from '../../../entities/application/revisionEvidence';
import { cacheWhiteBirdApplication, getAllWhiteBirdApplications } from '../../../components/white-bird/whiteBirdStore';
import { createDemoProgramReview, type ProgramSchoolReview } from '../../../entities/application/programSchoolReview';
import { cacheCollectiveApplication, getAllCollectiveApplications } from '../../collectiveStore';
import { getEvidenceBlobUrl } from '../../demoEvidenceStorage';
import type { SchoolForwardingBatchDto } from '../../schoolReviewTypes';
import {
  eligibleProgramSelection,
  normalizeCollectiveReview,
  normalizeRelationalCollective,
  normalizeWhiteBirdReview,
  type CollectiveReviewPortalRecord,
  type ProgramReviewApplication,
  type RelationalCollectiveReviewRecord,
  type SchoolProgram,
  type WhiteBirdReviewPortalRecord,
} from './programReviewData';

export interface SchoolProgramScope {
  seasonId: string;
  unitId: string;
  track: SchoolProgram;
}

export type ProgramReviewAction =
  | { action: 'criterion'; criterion: string; judgment: 'met' | 'not_met'; note?: string }
  | { action: 'request_supplement'; criteria: string[]; note: string }
  | { action: 'complete'; recommendation: 'recommended' | 'not_recommended'; note?: string };

type Envelope<T> = { success: boolean; data: T };

const batchEndpoint = '/api/v2/school-forwarding-batch';
const demoBatches = new Map<string, SchoolForwardingBatchDto>();
const demoDecisionFiles = new Map<string, File>();

function portalEndpoint(track: SchoolProgram): string {
  return `/api/v2/portal/${track === 'COLLECTIVE' ? 'collective' : 'white-bird'}/applications`;
}

const relationalEndpoint = '/api/v2/collective-applications';

function batchKey({ track, seasonId, unitId }: SchoolProgramScope): string {
  return `${unitId}:${seasonId}:${track}`;
}

function isInScope(scope: SchoolProgramScope, review?: ProgramSchoolReview): boolean {
  return review?.seasonId === scope.seasonId && review.unitId === scope.unitId;
}

export async function loadProgramReviews(scope: SchoolProgramScope): Promise<ProgramReviewApplication[]> {
  if (!isBackendMode()) {
    if (scope.track === 'COLLECTIVE') {
      return getAllCollectiveApplications().flatMap((record) => {
        if (record.schoolReview) {
          return isInScope(scope, record.schoolReview) ? [normalizeCollectiveReview({ ...record, schoolReview: record.schoolReview })] : [];
        }
        if (record.status !== 'submitted_for_unit_confirmation' && record.status !== 'returned_for_correction') return [];
        const schoolReview = createDemoProgramReview(record.schoolReviewUnitId, record.academicYear, record.submittedAt || record.createdAt);
        if (!isInScope(scope, schoolReview)) return [];
        if (record.status === 'returned_for_correction') {
          const correction = record.correctionHistory?.at(-1);
          schoolReview.status = 'supplement_requested';
          schoolReview.supplement = {
            criteria: ['TT01', 'TT02', 'TT03', 'TT04'],
            note: correction?.reason || 'Đơn vị yêu cầu chỉnh sửa hồ sơ tập thể.',
            requestedAt: correction?.returnedAt || record.updatedAt,
          };
        }
        const migrated = { ...record, status: 'school_review' as const, schoolReview };
        cacheCollectiveApplication(migrated);
        return [normalizeCollectiveReview(migrated)];
      });
    }
    return getAllWhiteBirdApplications().flatMap((record) => {
      if (!record.schoolReview || !isInScope(scope, record.schoolReview)) return [];
      return [normalizeWhiteBirdReview({ ...record, schoolReview: record.schoolReview })];
    });
  }

  if (scope.track === 'COLLECTIVE') {
    const [portal, relational] = await Promise.all([
      apiRequest<Envelope<CollectiveReviewPortalRecord[]>>(portalEndpoint(scope.track)),
      apiRequest<Envelope<RelationalCollectiveReviewRecord[]>>(`${relationalEndpoint}/school-review?${new URLSearchParams({ seasonId: scope.seasonId })}`),
    ]);
    return [
      ...portal.data.filter((record) => isInScope(scope, record.schoolReview)).map(normalizeCollectiveReview),
      ...relational.data.filter(({ application }) => isInScope(scope, application.schoolReview)).map(normalizeRelationalCollective),
    ];
  }

  const portal = await apiRequest<Envelope<WhiteBirdReviewPortalRecord[]>>(portalEndpoint(scope.track));
  return portal.data.filter((record) => isInScope(scope, record.schoolReview)).map(normalizeWhiteBirdReview);
}

function applyDemoReview(track: SchoolProgram, id: string, update: (review: ProgramSchoolReview) => ProgramSchoolReview): void {
  if (track === 'COLLECTIVE') {
    const record = getAllCollectiveApplications().find((app) => app.id === id);
    if (!record?.schoolReview) throw new Error('Không tìm thấy hồ sơ sơ tuyển.');
    const schoolReview = update(record.schoolReview);
    cacheCollectiveApplication({
      ...record,
      schoolReview,
      status: schoolReview.status === 'forwarded' ? 'city_unassigned' : 'school_review',
      updatedAt: new Date().toISOString(),
    });
    return;
  }
  const record = getAllWhiteBirdApplications().find((app) => app.id === id);
  if (!record?.schoolReview) throw new Error('Không tìm thấy hồ sơ sơ tuyển.');
  const schoolReview = update(record.schoolReview);
  cacheWhiteBirdApplication({
    ...record,
    schoolReview,
    status: schoolReview.status === 'forwarded' ? 'submitted' : 'school_review',
    updatedAt: new Date().toISOString(),
  });
}

export async function saveProgramReview(scope: SchoolProgramScope, app: ProgramReviewApplication, action: ProgramReviewAction): Promise<ProgramSchoolReview> {
  const expectedVersion = app.schoolReview.version;
  if (isBackendMode()) {
    const endpoint = app.source === 'relational' ? relationalEndpoint : portalEndpoint(scope.track);
    const result = await apiRequest<Envelope<{ schoolReview: ProgramSchoolReview }>>(`${endpoint}/${encodeURIComponent(app.id)}/school-review`, {
      method: 'POST', body: { ...action, expectedVersion },
    });
    return result.data.schoolReview;
  }

  let result = app.schoolReview;
  applyDemoReview(scope.track, app.id, (review) => {
    if (!isInScope(scope, review) || review.version !== expectedVersion) throw new Error('Hồ sơ đã thay đổi. Vui lòng tải lại.');
    if (review.status === 'forwarded' || review.status === 'supplement_requested') throw new Error('Hồ sơ hiện không thể sơ tuyển.');
    const next = { ...review, version: review.version + 1 };
    if (action.action === 'criterion') {
      next.criteria = { ...review.criteria, [action.criterion]: { status: action.judgment, note: action.note } };
      next.status = review.status === 'supplement_returned' ? 'supplement_returned' : 'pending';
      next.summaryNote = undefined;
    } else if (action.action === 'request_supplement') {
      next.status = 'supplement_requested';
      next.supplement = { criteria: action.criteria, note: action.note, requestedAt: new Date().toISOString() };
      next.summaryNote = undefined;
    } else {
      next.status = action.recommendation;
      next.summaryNote = action.note;
    }
    result = next;
    return next;
  });
  return result;
}

export async function getProgramBatch(scope: SchoolProgramScope): Promise<SchoolForwardingBatchDto | null> {
  if (!isBackendMode()) return demoBatches.get(batchKey(scope)) || null;
  const query = new URLSearchParams({ seasonId: scope.seasonId, track: scope.track });
  const response = await apiRequest<Envelope<SchoolForwardingBatchDto | null>>(`${batchEndpoint}?${query}`);
  return response.data;
}

export async function saveProgramBatchDraft(scope: SchoolProgramScope, selectedApplicationIds: string[], forwardingNote: string): Promise<SchoolForwardingBatchDto> {
  if (isBackendMode()) {
    const result = await apiRequest<Envelope<SchoolForwardingBatchDto>>(`${batchEndpoint}/draft`, {
      method: 'POST', body: { seasonId: scope.seasonId, track: scope.track, selectedApplicationIds, forwardingNote },
    });
    return result.data;
  }
  const existing = demoBatches.get(batchKey(scope));
  if (existing?.status === 'FORWARDED') throw new Error('Đợt chuyển đã chốt.');
  const now = new Date().toISOString();
  const draft: SchoolForwardingBatchDto = {
    id: `demo-${batchKey(scope)}`,
    seasonId: scope.seasonId,
    schoolReviewUnitId: scope.unitId,
    status: 'DRAFT',
    createdAt: now,
    ...existing,
    selectedApplicationIds,
    applicationCount: selectedApplicationIds.length,
    forwardingNote,
    version: (existing?.version || 0) + 1,
    updatedAt: now,
  };
  demoBatches.set(batchKey(scope), draft);
  return draft;
}

export async function uploadProgramDecisionFile(scope: SchoolProgramScope, file: File, batch: SchoolForwardingBatchDto): Promise<SchoolForwardingBatchDto> {
  const expectedMime = file.name.toLowerCase().endsWith('.pdf');
  if (!expectedMime || file.size <= 0 || file.size > 25 * 1024 * 1024) throw new Error('Chọn tệp PDF hợp lệ, dung lượng tối đa 25 MB.');
  if (isBackendMode()) {
    const fileBase64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('Không đọc được tệp PDF.'));
      reader.onerror = () => reject(new Error('Không đọc được tệp PDF.'));
      reader.readAsDataURL(file);
    });
    const response = await apiRequest<Envelope<SchoolForwardingBatchDto>>(`${batchEndpoint}/decision-document`, {
      method: 'POST', body: { seasonId: scope.seasonId, track: scope.track, fileName: file.name, fileSize: file.size, fileBase64 },
    });
    return response.data;
  }
  if (await file.slice(0, 5).text() !== '%PDF-') throw new Error('Nội dung tệp chưa đúng định dạng PDF.');
  const id = `doc-${batch.id}-${batch.version}`;
  if (batch.decisionFileId) demoDecisionFiles.delete(batch.decisionFileId);
  demoDecisionFiles.set(id, file);
  const updated = { ...batch, decisionFileId: id, decisionFileName: file.name, decisionFileSize: file.size, version: batch.version + 1 };
  demoBatches.set(batchKey(scope), updated);
  return updated;
}

export async function confirmProgramBatch(scope: SchoolProgramScope, batch: SchoolForwardingBatchDto, idempotencyKey: string): Promise<void> {
  if (isBackendMode()) {
    await apiRequest<Envelope<unknown>>(`${batchEndpoint}/confirm`, {
      method: 'POST',
      body: { seasonId: scope.seasonId, track: scope.track, expectedVersion: batch.version, forwardingNote: batch.forwardingNote, idempotencyKey },
    });
    return;
  }
  const current = demoBatches.get(batchKey(scope));
  if (current?.status === 'FORWARDED' && current.idempotencyKey === idempotencyKey) return;
  if (!current?.decisionFileId || current.version !== batch.version || current.status !== 'DRAFT') throw new Error('Danh sách hoặc công văn đã thay đổi. Vui lòng tải lại.');
  const records = await loadProgramReviews(scope);
  const eligible = eligibleProgramSelection(records, batch.selectedApplicationIds);
  if (!eligible.length || eligible.length !== batch.selectedApplicationIds.length) throw new Error('Danh sách có hồ sơ chưa đủ điều kiện chuyển.');
  const now = new Date().toISOString();
  for (const id of eligible) {
    applyDemoReview(scope.track, id, (review) => ({ ...review, status: 'forwarded', version: review.version + 1, forwardingBatchId: batch.id, forwardedAt: now }));
  }
  demoBatches.set(batchKey(scope), { ...current, status: 'FORWARDED', submittedAt: now, idempotencyKey, version: current.version + 1 });
}

export async function resolveProgramEvidence(app: Pick<ProgramReviewApplication, 'source'>, id: string): Promise<string> {
  if (!isBackendMode() || isRevisionEvidenceId(id)) {
    const url = await getEvidenceBlobUrl(id);
    if (url) return url;
  } else if (app.source === 'relational') {
    const response = await apiRequest<Envelope<{ viewUrl: string }>>(`/api/v2/evidence/${encodeURIComponent(id)}/view-url`);
    if (response.data.viewUrl && /^https?:\/\//i.test(response.data.viewUrl)) return response.data.viewUrl;
  } else {
    return resolveEvidenceDocument(`/api/v2/portal/evidence/${encodeURIComponent(id)}`);
  }
  throw new Error('Không mở được tệp minh chứng.');
}

export function resolveExplanationEvidence(explanationId: string): Promise<string> {
  return resolveEvidenceDocument(`/api/v2/school-city-explanations/${encodeURIComponent(explanationId)}/evidence`);
}

async function resolveEvidenceDocument(endpoint: string): Promise<string> {
  const { data } = await apiRequest<Envelope<{
    name: string;
    fileType: string;
    viewUrl?: string;
    base64Content?: string;
  }>>(endpoint);
  if (data.viewUrl && /^https?:\/\//i.test(data.viewUrl)) return data.viewUrl;
  if (data.base64Content) {
    const encoded = data.base64Content.split(',').at(-1)!;
    const bytes = Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0));
    return temporaryObjectUrl(new Blob([bytes], { type: resolveCanonicalMimeType(data.name, data.fileType) }));
  }
  throw new Error('Không mở được tệp minh chứng.');
}

function temporaryObjectUrl(blob: Blob): string {
  const url = URL.createObjectURL(blob);
  window.setTimeout(() => URL.revokeObjectURL(url), 300_000);
  return url;
}

export async function resolveProgramDecisionFile(batch: Pick<SchoolForwardingBatchDto, 'id' | 'decisionFileId'>): Promise<string> {
  if (!isBackendMode()) {
    const fileId = batch.decisionFileId || [...demoBatches.values()].find((item) => item.id === batch.id)?.decisionFileId;
    const file = fileId && demoDecisionFiles.get(fileId);
    if (file) return temporaryObjectUrl(file);
    throw new Error('Không tìm thấy tệp công văn.');
  }
  const token = getApiActorContext()?.token;
  const response = await fetch(`${getApiBaseUrl()}${batchEndpoint}/decision-document/${encodeURIComponent(batch.id)}`, {
    headers: token ? { Authorization: `Bearer ${token}`, Accept: 'application/pdf' } : { Accept: 'application/pdf' },
  });
  if (response.status === 401) notifySessionExpired();
  if (!response.ok || !response.headers.get('content-type')?.includes('application/pdf')) throw new Error('Không tải được tệp công văn.');
  return temporaryObjectUrl(await response.blob());
}

export function getProgramError(cause: unknown): string {
  return cause instanceof Error ? cause.message : 'Không thể hoàn tất thao tác. Vui lòng thử lại.';
}

export async function openProgramDocument(resolveUrl: () => Promise<string>): Promise<void> {
  const tab = window.open('', '_blank');
  if (!tab) throw new Error('Trình duyệt đã chặn tab tài liệu. Hãy cho phép mở tab mới và thử lại.');
  tab.opener = null;
  try {
    tab.location.replace(await resolveUrl());
  } catch (cause) {
    tab.close();
    throw cause;
  }
}
