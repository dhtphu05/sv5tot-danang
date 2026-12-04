/**
 * 5TOT ĐHĐN — School Forwarding Batch Domain Service (Backend V2)
 * Cơ quan quản lý: Đoàn Thanh niên - Hội Sinh viên Đại học Đà Nẵng
 * Đơn vị tổ chức / vận hành nghiệp vụ: Hội Sinh viên Việt Nam Đại học Đà Nẵng
 */

import type { ISchoolForwardingBatchRepository } from './schoolForwardingBatch.repository';
import type { AuthenticatedActor } from '../authorization/authorization.types';
import type {
  SchoolForwardingBatchDto,
  SchoolForwardingBatchSummaryDto,
  SaveBatchDraftInput,
  AttachDecisionDocumentInput,
  ConfirmBatchForwardingInput,
  BatchForwardingResultDto,
  SchoolForwardingTrack,
  SchoolForwardingBatchDecisionDocument,
} from './schoolForwardingBatch.types';
import { ApiError } from '../../shared/errors/apiError';
import { verifyEvidenceMagicBytes } from '../../shared/storage/r2StorageClient';
import crypto from 'node:crypto';

const MAX_DECISION_PDF_BYTES = 25 * 1024 * 1024;

function readUploadedPdf(input: AttachDecisionDocumentInput): Buffer {
  const encoded = input.fileBase64?.replace(/^data:application\/pdf;base64,/i, '');
  if (!encoded) {
    throw ApiError.badRequest('Cần tải lên tệp PDF văn bản đề nghị.', 'DECISION_FILE_REQUIRED');
  }
  if (encoded.length > Math.ceil(MAX_DECISION_PDF_BYTES / 3) * 4) {
    throw ApiError.badRequest('Dung lượng tệp quyết định vượt quá 25 MB.', 'INVALID_DOCUMENT_SIZE');
  }
  const content = Buffer.from(encoded, 'base64');
  if (content.length !== input.fileSize || content.length > MAX_DECISION_PDF_BYTES) {
    throw ApiError.badRequest('Dung lượng tệp quyết định không hợp lệ.', 'INVALID_DOCUMENT_SIZE');
  }
  if (!verifyEvidenceMagicBytes('application/pdf', content.subarray(0, 5).toString('hex'))) {
    throw ApiError.badRequest('Nội dung tệp văn bản quyết định phải là PDF.', 'INVALID_DOCUMENT_FORMAT');
  }
  return content;
}

export class SchoolForwardingBatchService {
  constructor(
    private readonly batchRepo: ISchoolForwardingBatchRepository
  ) {}

  public async getBatchSummary(
    actor: AuthenticatedActor,
    seasonId: string,
    track: SchoolForwardingTrack = 'INDIVIDUAL'
  ): Promise<SchoolForwardingBatchSummaryDto> {
    const unitId = this.resolveUnitId(actor, track);
    return this.batchRepo.getBatchSummary(unitId, seasonId, track);
  }

  public async getBatch(
    actor: AuthenticatedActor,
    seasonId: string,
    track: SchoolForwardingTrack = 'INDIVIDUAL'
  ): Promise<SchoolForwardingBatchDto | null> {
    const unitId = this.resolveUnitId(actor, track);
    return this.batchRepo.findBatchByUnitAndSeason(unitId, seasonId, track);
  }

  public async saveBatchDraft(
    actor: AuthenticatedActor,
    input: SaveBatchDraftInput
  ): Promise<SchoolForwardingBatchDto> {
    const track = input.track ?? 'INDIVIDUAL';
    const unitId = this.resolveUnitId(actor, track);
    if (track !== 'INDIVIDUAL' && new Set(input.selectedApplicationIds).size !== input.selectedApplicationIds.length) {
      throw ApiError.badRequest('Danh sách đề xuất chứa hồ sơ trùng lặp.', 'INVALID_SELECTED_APPLICATIONS');
    }

    // 1. Check if already forwarded (immutability)
    const existing = await this.batchRepo.findBatchByUnitAndSeason(unitId, input.seasonId, track);
    if (existing && existing.status === 'FORWARDED') {
      throw ApiError.conflict(
        'Đơn vị đã chốt và chuyển danh sách lên cấp Thành phố Đà Nẵng. Không thể chỉnh sửa danh sách sau khi đã gửi.',
        'BATCH_ALREADY_FORWARDED'
      );
    }

    // 2. Validate selection eligibility if applications are provided
    if (input.selectedApplicationIds && input.selectedApplicationIds.length > 0) {
      const eligibility = await this.batchRepo.validateApplicationEligibility(
        unitId,
        input.seasonId,
        input.selectedApplicationIds,
        track
      );
      if (!eligibility.valid) {
        throw ApiError.badRequest(
          `Hồ sơ không hợp lệ trong danh sách đề xuất: ${eligibility.reasons.join('; ')}`,
          'INVALID_SELECTED_APPLICATIONS'
        );
      }
    }

    const batch = await this.batchRepo.createOrUpdateBatchDraft(unitId, input, actor.userId);

    await this.batchRepo.recordAuditEvent({
      actorUserId: actor.userId,
      action: 'SAVE_SCHOOL_FORWARDING_BATCH_DRAFT',
      schoolReviewUnitId: unitId,
      seasonId: input.seasonId,
      metadata: {
        batchId: batch.id,
        selectedCount: input.selectedApplicationIds.length,
      },
    });

    return batch;
  }

  public async attachDecisionDocument(
    actor: AuthenticatedActor,
    input: AttachDecisionDocumentInput
  ): Promise<SchoolForwardingBatchDto> {
    const track = input.track ?? 'INDIVIDUAL';
    const unitId = this.resolveUnitId(actor, track);

    // 1. Check if already forwarded (immutability)
    const existing = await this.batchRepo.findBatchByUnitAndSeason(unitId, input.seasonId, track);
    if (existing && existing.status === 'FORWARDED') {
      throw ApiError.conflict(
        'Đơn vị đã chốt và chuyển danh sách lên cấp Thành phố Đà Nẵng. Quyết định đã được đóng băng.',
        'BATCH_ALREADY_FORWARDED'
      );
    }

    // 2. Validate document attachment & file properties (LEAN-4.2 PDF-only upload)
    if (track === 'INDIVIDUAL' && !input.fileId?.trim()) {
      throw ApiError.badRequest('Tệp đính kèm văn bản quyết định là bắt buộc.', 'DECISION_FILE_REQUIRED');
    }
    if (!input.fileName || !input.fileName.toLowerCase().endsWith('.pdf')) {
      throw ApiError.badRequest('Văn bản quyết định chính thức phải là tệp định dạng PDF (.pdf).', 'INVALID_DOCUMENT_FORMAT');
    }
    if (input.fileSize <= 0 || input.fileSize > MAX_DECISION_PDF_BYTES) {
      throw ApiError.badRequest('Dung lượng tệp quyết định không hợp lệ (tối đa 25MB).', 'INVALID_DOCUMENT_SIZE');
    }

    const content = track === 'INDIVIDUAL' ? undefined : readUploadedPdf(input);
    const batch = await this.batchRepo.attachDecisionDocument(unitId, input, actor.userId, content);

    await this.batchRepo.recordAuditEvent({
      actorUserId: actor.userId,
      action: 'ATTACH_SCHOOL_DECISION_DOCUMENT',
      schoolReviewUnitId: unitId,
      seasonId: input.seasonId,
      metadata: {
        batchId: batch.id,
        decisionNumber: input.decisionNumber,
        fileName: input.fileName,
      },
    });

    return batch;
  }

  public async confirmBatchForwarding(
    actor: AuthenticatedActor,
    input: ConfirmBatchForwardingInput
  ): Promise<BatchForwardingResultDto> {
    const track = input.track ?? 'INDIVIDUAL';
    const unitId = this.resolveUnitId(actor, track);
    if (track !== 'INDIVIDUAL' && (!input.idempotencyKey?.trim() || !input.expectedVersion)) {
      throw ApiError.badRequest('Cần có mã yêu cầu và phiên bản đợt chuyển hiện tại.', 'FORWARDING_VERSION_REQUIRED');
    }

    // 1. Check existing batch
    const batch = await this.batchRepo.findBatchByUnitAndSeason(unitId, input.seasonId, track);
    if (!batch) {
      throw ApiError.notFound('Chưa khởi tạo danh sách đề xuất chuyển cấp Thành phố.', 'BATCH_NOT_FOUND');
    }

    // 2. Compute canonical payload hash for idempotency conflict detection
    const canonicalPayload = JSON.stringify({
      seasonId: input.seasonId,
      forwardingNote: input.forwardingNote || '',
      selectedIds: [...(batch.selectedApplicationIds || [])].sort(),
      ...(track === 'INDIVIDUAL' ? {} : { track, decisionFileId: batch.decisionFileId }),
    });
    const payloadHash = crypto.createHash('sha256').update(canonicalPayload).digest('hex');

    // 3. Exactly-once & Idempotency enforcement
    if (batch.status === 'FORWARDED') {
      if (input.idempotencyKey && batch.idempotencyKey === input.idempotencyKey) {
        if (batch.payloadHash && batch.payloadHash !== payloadHash) {
          throw ApiError.conflict(
            'Yêu cầu gửi lại với cùng Idempotency Key nhưng nội dung payload khác biệt.',
            'IDEMPOTENCY_PAYLOAD_MISMATCH'
          );
        }
        return {
          ...(track === 'INDIVIDUAL' ? {} : { track }),
          batchId: batch.id,
          seasonId: batch.seasonId,
          schoolReviewUnitId: batch.schoolReviewUnitId,
          forwardedCount: batch.applicationCount,
          forwardedApplicationIds: batch.selectedApplicationIds,
          forwardedAt: batch.submittedAt || new Date().toISOString(),
          decisionNumber: batch.decisionNumber || '',
          status: 'FORWARDED',
          isDuplicateCallIdempotent: true,
        };
      }
      throw ApiError.conflict(
        'Danh sách đề xuất của đơn vị đã được chuyển lên cấp Thành phố Đà Nẵng trước đó. Mỗi đơn vị chỉ được chuyển 01 lần duy nhất trong mùa xét.',
        'BATCH_ALREADY_FORWARDED'
      );
    }
    if (track !== 'INDIVIDUAL' && input.expectedVersion !== batch.version) {
      throw ApiError.conflict('Đợt chuyển đã thay đổi. Vui lòng tải lại danh sách.', 'BATCH_VERSION_CONFLICT');
    }

    // 4. Selection validation
    if (!batch.selectedApplicationIds || batch.selectedApplicationIds.length === 0) {
      throw ApiError.badRequest(
        'Danh sách đề xuất chuyển cấp Thành phố không được để trống.',
        'EMPTY_SELECTION_LIST'
      );
    }

    // 5. Decision document validation (LEAN-4.2 PDF-only requirement)
    if (!batch.decisionFileId) {
      throw ApiError.badRequest(
        'Bắt buộc phải đính kèm tệp văn bản PDF đề nghị của đơn vị trước khi chuyển danh sách lên cấp Thành phố Đà Nẵng.',
        'MISSING_DECISION_DOCUMENT'
      );
    }

    // Program batches revalidate inside their commit transaction.
    if (track === 'INDIVIDUAL') {
      const eligibility = await this.batchRepo.validateApplicationEligibility(
        unitId,
        input.seasonId,
        batch.selectedApplicationIds
      );
      if (!eligibility.valid) {
        throw ApiError.badRequest(
          `Không thể chuyển danh sách do có hồ sơ không đủ điều kiện: ${eligibility.reasons.join('; ')}`,
          'ELIGIBILITY_VALIDATION_FAILED'
        );
      }

      const summary = await this.batchRepo.getBatchSummary(unitId, input.seasonId);
      if (!summary.canForward && summary.blockingReasons.length > 0) {
        throw ApiError.badRequest(
          `Không thể chuyển danh sách do còn vướng mắc: ${summary.blockingReasons.join('; ')}`,
          'FORWARDING_VALIDATION_FAILED'
        );
      }
    }

    // 8. Execute atomic batch forwarding with idempotency key & payload hash
    const finalized = await this.batchRepo.confirmBatchForwarding(
      batch.id,
      unitId,
      input.seasonId,
      actor.userId,
      input.forwardingNote,
      input.idempotencyKey,
      payloadHash,
      track,
      input.expectedVersion
    );

    await this.batchRepo.recordAuditEvent({
      actorUserId: actor.userId,
      action: 'CONFIRM_ONE_TIME_SCHOOL_FORWARDING_BATCH',
      schoolReviewUnitId: unitId,
      seasonId: input.seasonId,
      metadata: {
        batchId: finalized.id,
        decisionNumber: finalized.decisionNumber,
        applicationCount: finalized.applicationCount,
        forwardedBy: actor.fullName,
        idempotencyKey: input.idempotencyKey,
      },
    });

    return {
      ...(track === 'INDIVIDUAL' ? {} : { track }),
      batchId: finalized.id,
      seasonId: finalized.seasonId,
      schoolReviewUnitId: finalized.schoolReviewUnitId,
      forwardedCount: finalized.applicationCount,
      forwardedApplicationIds: finalized.selectedApplicationIds,
      forwardedAt: finalized.submittedAt || new Date().toISOString(),
      decisionNumber: finalized.decisionNumber || '',
      status: 'FORWARDED',
      isDuplicateCallIdempotent: finalized.isDuplicateCallIdempotent === true,
    };
  }

  public async listIncomingBatchesForCity(
    seasonId?: string,
    track: SchoolForwardingTrack = 'INDIVIDUAL'
  ): Promise<SchoolForwardingBatchDto[]> {
    return this.batchRepo.listIncomingBatchesForCity(seasonId, track);
  }

  public async readDecisionDocument(
    actor: AuthenticatedActor,
    batchId: string
  ): Promise<SchoolForwardingBatchDecisionDocument> {
    if (!['SCHOOL_OFFICER', 'CITY_MANAGER', 'CITY_OFFICER', 'CITY_COMMITTEE', 'ADMIN'].includes(actor.activeRole)) {
      throw ApiError.forbidden('Bạn không có thẩm quyền xem văn bản đề nghị.', 'FORBIDDEN_SCOPE');
    }
    const scope = actor.activeRole === 'SCHOOL_OFFICER'
      ? { unitId: this.resolveUnitId(actor, 'COLLECTIVE') }
      : { forwardedOnly: true as const };
    const document = await this.batchRepo.readDecisionDocument?.(batchId, scope);
    if (!document) {
      throw ApiError.notFound('Không tìm thấy văn bản đề nghị.', 'DECISION_DOCUMENT_NOT_FOUND');
    }
    return document;
  }

  private resolveUnitId(actor: AuthenticatedActor, track: SchoolForwardingTrack): string {
    if (
      actor.activeRole === 'STUDENT' ||
      (!actor.roles.includes('SCHOOL_OFFICER') &&
        !actor.roles.includes('ADMIN') &&
        !actor.roles.includes('CITY_MANAGER') &&
        !actor.roles.includes('CITY_COMMITTEE')) ||
      (track !== 'INDIVIDUAL' && !actor.schoolReviewUnitId)
    ) {
      throw ApiError.forbidden(
        'Chỉ Cán bộ phụ trách xét sơ tuyển cấp Trường mới có quyền quản lý đợt chuyển danh sách.',
        'FORBIDDEN_SCOPE'
      );
    }
    const unitId = actor.schoolReviewUnitId || 'unit-udn';
    return unitId;
  }
}
