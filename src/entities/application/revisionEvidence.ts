import { apiRequest, BackendApiError } from '../../shared/api/httpClient';
import { MAX_EVIDENCE_SIZE_BYTES } from '../../shared/api/r2EvidenceClient';
import type { ApplicationEvidence } from './studentApplicationTypes';

export type RevisionTrack = 'individual' | 'collective' | 'white-bird';
const evidencePrefix = /^rev-evidence-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export function isRevisionEvidenceId(id: string): boolean {
  return evidencePrefix.test(id);
}

export function uploadRevisionEvidence(
  track: RevisionTrack,
  applicationId: string,
  criterionId: string,
  file: File
): Promise<ApplicationEvidence> {
  return uploadScopedRevisionEvidence('revision-evidence', track, applicationId, criterionId, file);
}

export async function uploadScopedRevisionEvidence(
  endpoint: 'revision-evidence' | 'unit-amendment-evidence',
  track: RevisionTrack,
  applicationId: string,
  criterionId: string,
  file: File
): Promise<ApplicationEvidence> {
  if (!file.size || file.size > MAX_EVIDENCE_SIZE_BYTES) {
    throw new BackendApiError('Tệp minh chứng phải có dung lượng từ 1 byte đến 100 MB.', 400, 'INVALID_EVIDENCE_SIZE');
  }
  const path = [track, applicationId, criterionId].map(encodeURIComponent).join('/');
  const { data } = await apiRequest<{ success: boolean; data: ApplicationEvidence }>(
    `/api/v2/portal/${endpoint}/${path}`,
    { method: 'POST', binary: file, headers: { 'X-Evidence-File-Name': encodeURIComponent(file.name) } }
  );
  if (!data?.id || !isRevisionEvidenceId(data.id)) {
    throw new BackendApiError('Máy chủ chưa xác nhận tệp minh chứng.', 502, 'EVIDENCE_UPLOAD_UNVERIFIED');
  }
  return data;
}
