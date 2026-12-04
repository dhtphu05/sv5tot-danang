/**
 * 5TOT ĐHĐN — School Forwarding Batch Repository Interface (Backend V2)
 * Cơ quan quản lý: Đoàn Thanh niên - Hội Sinh viên Đại học Đà Nẵng
 * Đơn vị tổ chức / vận hành nghiệp vụ: Hội Sinh viên Việt Nam Đại học Đà Nẵng
 */

import type {
  SchoolForwardingBatchDto,
  SaveBatchDraftInput,
  AttachDecisionDocumentInput,
  SchoolForwardingBatchSummaryDto,
  SchoolForwardingTrack,
  SchoolForwardingBatchDecisionDocument,
} from './schoolForwardingBatch.types';

export interface ISchoolForwardingBatchRepository {
  findBatchByUnitAndSeason(
    unitId: string,
    seasonId: string,
    track?: SchoolForwardingTrack
  ): Promise<SchoolForwardingBatchDto | null>;

  findBatchById(batchId: string): Promise<SchoolForwardingBatchDto | null>;

  createOrUpdateBatchDraft(
    unitId: string,
    input: SaveBatchDraftInput,
    userId: string
  ): Promise<SchoolForwardingBatchDto>;

  attachDecisionDocument(
    unitId: string,
    input: AttachDecisionDocumentInput,
    userId: string,
    content?: Buffer
  ): Promise<SchoolForwardingBatchDto>;

  confirmBatchForwarding(
    batchId: string,
    unitId: string,
    seasonId: string,
    userId: string,
    forwardingNote?: string,
    idempotencyKey?: string,
    payloadHash?: string,
    track?: SchoolForwardingTrack,
    expectedVersion?: number
  ): Promise<SchoolForwardingBatchDto & { isDuplicateCallIdempotent?: boolean }>;

  validateApplicationEligibility(
    unitId: string,
    seasonId: string,
    applicationIds: string[],
    track?: SchoolForwardingTrack
  ): Promise<{
    valid: boolean;
    invalidApplicationIds: string[];
    reasons: string[];
  }>;

  getBatchSummary(
    unitId: string,
    seasonId: string,
    track?: SchoolForwardingTrack
  ): Promise<SchoolForwardingBatchSummaryDto>;

  listIncomingBatchesForCity(seasonId?: string, track?: SchoolForwardingTrack): Promise<SchoolForwardingBatchDto[]>;

  readDecisionDocument?(
    batchId: string,
    scope: { unitId: string } | { forwardedOnly: true }
  ): Promise<SchoolForwardingBatchDecisionDocument | null>;

  recordAuditEvent(event: {
    actorUserId: string;
    action: string;
    schoolReviewUnitId: string;
    seasonId: string;
    metadata?: Record<string, unknown>;
  }): Promise<void>;
}
