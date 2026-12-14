import { ApiError } from '../../shared/errors/apiError';
import { verifyEvidenceMagicBytes } from '../../shared/storage/r2StorageClient';

export const SCHOOL_DECISION_DOCUMENT_PREFIX = '/api/v2/school-forwarding-batch/decision-document/';

export function schoolDecisionDocumentPath(batchId: string): string {
  return SCHOOL_DECISION_DOCUMENT_PREFIX + encodeURIComponent(batchId);
}

export function inlineDecisionPdf(fileUrl?: string | null): string | undefined {
  return fileUrl && /^data:/i.test(fileUrl) ? fileUrl : undefined;
}

export const MAX_DECISION_PDF_BYTES = 25 * 1024 * 1024;

export function readDecisionPdf(base64: string | undefined, fileSize: number): Buffer {
  const encoded = base64?.replace(/^data:[^,]*;base64,/i, '');
  if (!encoded) {
    throw ApiError.badRequest('Cần tải lên tệp PDF văn bản đề nghị.', 'DECISION_FILE_REQUIRED');
  }
  if (encoded.length > Math.ceil(MAX_DECISION_PDF_BYTES / 3) * 4) {
    throw ApiError.badRequest('Dung lượng tệp quyết định vượt quá 25 MB.', 'INVALID_DOCUMENT_SIZE');
  }
  const content = Buffer.from(encoded, 'base64');
  if (content.length !== fileSize || content.length > MAX_DECISION_PDF_BYTES) {
    throw ApiError.badRequest('Dung lượng tệp quyết định không hợp lệ.', 'INVALID_DOCUMENT_SIZE');
  }
  if (!verifyEvidenceMagicBytes('application/pdf', content.subarray(0, 5).toString('hex'))) {
    throw ApiError.badRequest('Nội dung tệp văn bản quyết định phải là PDF.', 'INVALID_DOCUMENT_FORMAT');
  }
  return content;
}
