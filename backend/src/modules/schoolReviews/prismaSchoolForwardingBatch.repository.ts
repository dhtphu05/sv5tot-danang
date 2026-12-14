/**
 * 5TOT ĐHĐN — Prisma Implementation of School Forwarding Batch Repository (Backend V2)
 * Cơ quan quản lý: Đoàn Thanh niên - Hội Sinh viên Đại học Đà Nẵng
 * Đơn vị tổ chức / vận hành nghiệp vụ: Hội Sinh viên Việt Nam Đại học Đà Nẵng
 */

import type { ISchoolForwardingBatchRepository } from './schoolForwardingBatch.repository';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import type {
  SchoolForwardingBatchDto,
  SchoolForwardingBatchSummaryDto,
  SaveBatchDraftInput,
  AttachDecisionDocumentInput,
  SchoolForwardingTrack,
  SchoolForwardingBatchDecisionDocument,
} from './schoolForwardingBatch.types';
import { dbManager } from '../../shared/database/prismaClient';
import { getEnvironment } from '../../config/environment';
import { ApiError } from '../../shared/errors/apiError';
import {
  portalState,
  savePortalStateToDisk,
  isTestRuntime,
  isLegacyMockOrTestAppId,
  isNonUdnInstitutionRecord,
} from '../domainPortal/domainPortal.state';
import { ProgramSchoolForwardingBatches } from './prismaProgramSchoolForwardingBatch';
import {
  inlineDecisionPdf,
  readDecisionPdf,
  SCHOOL_DECISION_DOCUMENT_PREFIX,
  schoolDecisionDocumentPath,
} from './schoolForwardingDecisionDocument';
import { copyAuthoritativeRevision } from '../applicationRevisions/individualRevisionProtection';
import {
  forwardIndividualPortalApplication,
  forwardIndividualPortalStaffRecord,
  persistIndividualPortalHandoff,
} from './individualForwardingPortal';

const UDN_EQUIVALENT_UNIT_IDS = new Set([
  'unit-udn',
  'unit-dut',
  'unit-due',
  'unit-ued',
  'unit-ufl',
  'unit-ufls',
  'unit-ute',
  'unit-vku',
  'unit-vnuk',
  'unit-udck',
  'unit-smp',
]);

function normalizeCanonicalUnitId(unitId?: string | null): string {
  const raw = String(unitId || '').trim();
  if (!raw) return '';
  if (UDN_EQUIVALENT_UNIT_IDS.has(raw)) return 'unit-udn';
  if (raw === 'unit-cd-nghe-dn') return 'unit-cddn';
  return raw;
}

function batchWhere(schoolReviewUnitId: string, seasonId: string, track: SchoolForwardingTrack = 'INDIVIDUAL') {
  return { schoolReviewUnitId_seasonId_track: { schoolReviewUnitId, seasonId, track } };
}

const INDIVIDUAL_FORWARDING_TRANSACTION_TIMEOUT_MS = 20_000;
const includeBatchUnit = { schoolReviewUnit: true } as const;

type IndividualDraftFields = Pick<Prisma.SchoolForwardingBatchCreateInput,
  'decisionNumber' | 'decisionTitle' | 'decisionDate' | 'signedByName' | 'signedByTitle' |
  'forwardingNote' | 'applicationCount'> & { selectedApplicationIds?: string[] };

function individualDecisionFields(input: Partial<AttachDecisionDocumentInput>): IndividualDraftFields {
  const date = input.decisionDate ? new Date(input.decisionDate) : undefined;
  return {
    decisionNumber: input.decisionNumber,
    decisionTitle: input.decisionTitle,
    decisionDate: date && !Number.isNaN(date.getTime()) ? date : undefined,
    signedByName: input.signedByName,
    signedByTitle: input.signedByTitle,
  };
}

function rejectForwardingWrite(error: unknown): never {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (['P2002', 'P2025', 'P2034'].includes(error.code)) {
      throw ApiError.conflict('Đợt chuyển đã thay đổi. Vui lòng tải lại danh sách.', 'BATCH_VERSION_CONFLICT');
    }
    if (error.code === 'P2028') {
      throw ApiError.serviceUnavailable('Máy chủ xử lý quá thời gian. Vui lòng tải lại danh sách và thử lại.', 'FORWARDING_TIMEOUT');
    }
  }
  throw error;
}

export class PrismaSchoolForwardingBatchRepository implements ISchoolForwardingBatchRepository {
  private readonly programs = new ProgramSchoolForwardingBatches();

  private async getClient() {
    const env = getEnvironment();
    if (env.BACKEND_DATABASE_MODE === 'offline') {
      throw ApiError.serviceUnavailable(
        'Thao tác cơ sở dữ liệu tạm ngưng trong chế độ phát triển offline (BACKEND_DATABASE_MODE=offline).',
        'DATABASE_OFFLINE'
      );
    }
    return dbManager.getClient() as unknown as Promise<Prisma.DefaultPrismaClient>;
  }

  private async resolveEffectiveSeasonId(prisma: any, requestedSeasonId?: string): Promise<string> {
    if (requestedSeasonId) {
      const found = await prisma.awardSeason.findUnique({
        where: { id: requestedSeasonId },
        select: { id: true },
      });
      if (found) return found.id;
    }
    const active = await prisma.awardSeason.findFirst({
      where: { isActive: true },
      select: { id: true },
    });
    return active?.id || requestedSeasonId || 'season-2025-2026';
  }

  public async findBatchByUnitAndSeason(
    unitId: string,
    seasonId: string,
    track: SchoolForwardingTrack = 'INDIVIDUAL'
  ): Promise<SchoolForwardingBatchDto | null> {
    const prisma = await this.getClient();
    const batchUnitId = track === 'INDIVIDUAL' ? normalizeCanonicalUnitId(unitId) || unitId : unitId;
    const effectiveSeasonId = track === 'INDIVIDUAL'
      ? await this.resolveEffectiveSeasonId(prisma, seasonId)
      : (await this.programs.getSeason(prisma, seasonId)).id;
    const batch = await (prisma as any).schoolForwardingBatch.findUnique({
      where: batchWhere(batchUnitId, effectiveSeasonId, track),
      include: {
        schoolReviewUnit: true,
      },
    });

    if (!batch) return null;
    return this.mapToDto(batch);
  }

  public async findBatchById(batchId: string): Promise<SchoolForwardingBatchDto | null> {
    const prisma = await this.getClient();
    const batch = await (prisma as any).schoolForwardingBatch.findUnique({
      where: { id: batchId },
      include: { schoolReviewUnit: true },
    });

    if (!batch) return null;
    return this.mapToDto(batch);
  }

  public async createOrUpdateBatchDraft(
    unitId: string,
    input: SaveBatchDraftInput,
    _userId: string
  ): Promise<SchoolForwardingBatchDto> {
    const prisma = await this.getClient();
    const canonicalUnitId = normalizeCanonicalUnitId(unitId) || unitId;
    if (input.track && input.track !== 'INDIVIDUAL') {
      const batch = await this.programs.saveDraft(prisma, unitId, input.track, input);
      return this.mapToDto(batch);
    }
    const effectiveSeasonId = await this.resolveEffectiveSeasonId(prisma, input.seasonId);
    return this.editIndividualDraft(prisma, canonicalUnitId, effectiveSeasonId, {
      ...individualDecisionFields(input.decisionMetadata ?? {}),
      selectedApplicationIds: input.selectedApplicationIds,
      applicationCount: input.selectedApplicationIds.length,
      forwardingNote: input.forwardingNote,
    });
  }

  public async attachDecisionDocument(
    unitId: string,
    input: AttachDecisionDocumentInput,
    _userId: string,
    content?: Buffer
  ): Promise<SchoolForwardingBatchDto> {
    const prisma = await this.getClient();
    const canonicalUnitId = normalizeCanonicalUnitId(unitId) || unitId;
    if (input.track && input.track !== 'INDIVIDUAL') {
      if (!content) {
        throw ApiError.badRequest('Cần tải lên tệp PDF văn bản đề nghị.', 'DECISION_FILE_REQUIRED');
      }
      const batch = await this.programs.attachDocument(prisma, unitId, input.track, input, content);
      return this.mapToDto(batch);
    }
    const effectiveSeasonId = await this.resolveEffectiveSeasonId(prisma, input.seasonId);
    return this.editIndividualDraft(
      prisma, canonicalUnitId, effectiveSeasonId, individualDecisionFields(input), { input, content }
    );
  }

  private async editIndividualDraft(
    prisma: Prisma.DefaultPrismaClient,
    schoolReviewUnitId: string,
    seasonId: string,
    fields: IndividualDraftFields,
    attachment?: { input: AttachDecisionDocumentInput; content?: Buffer },
  ): Promise<SchoolForwardingBatchDto> {
    const batch = await prisma.$transaction(async (tx) => {
      const existing = await tx.schoolForwardingBatch.findUnique({
        where: batchWhere(schoolReviewUnitId, seasonId),
        select: {
          id: true, status: true, version: true, decisionFileId: true,
          decisionDocument: { select: { batchId: true } },
        },
      });
      if (existing?.status === 'FORWARDED') {
        throw ApiError.conflict('Đơn vị đã chuyển danh sách lên cấp Thành phố.', 'BATCH_ALREADY_FORWARDED');
      }
      const id = existing?.id ?? randomUUID();
      const content = attachment?.content;
      let documentFields: Pick<Prisma.SchoolForwardingBatchCreateInput,
        'decisionFileId' | 'decisionFileName' | 'decisionFileSize' | 'decisionFileUrl'> = {};
      if (attachment) {
        const { input } = attachment;
        const url = schoolDecisionDocumentPath(id);
        if (content) {
          documentFields = {
            decisionFileId: input.fileId,
            decisionFileName: input.fileName,
            decisionFileSize: content.length,
            decisionFileUrl: url,
          };
        } else {
          const sameFile = Boolean(input.fileId && input.fileId === existing?.decisionFileId);
          const invalidReference = input.fileUrl?.startsWith(SCHOOL_DECISION_DOCUMENT_PREFIX) &&
            (input.fileUrl !== url || !existing?.decisionDocument);
          if (!sameFile || invalidReference) {
            throw ApiError.badRequest('Vui lòng tải lên tệp PDF văn bản đề nghị.', 'DECISION_FILE_REQUIRED');
          }
        }
      }
      const data = { ...fields, ...documentFields };
      if (!existing) {
        return tx.schoolForwardingBatch.create({
          data: {
            id, schoolReviewUnitId, seasonId, selectedApplicationIds: [], ...data,
            decisionDocument: content ? { create: { content } } : undefined,
          },
          include: includeBatchUnit,
        });
      }
      return tx.schoolForwardingBatch.update({
        where: { id, status: 'DRAFT', version: existing.version },
        data: {
          ...data,
          version: { increment: 1 },
          decisionDocument: content
            ? { upsert: { create: { content }, update: { content } } }
            : undefined,
        },
        include: includeBatchUnit,
      });
    }, { timeout: INDIVIDUAL_FORWARDING_TRANSACTION_TIMEOUT_MS }).catch(rejectForwardingWrite);
    return this.mapToDto(batch);
  }

  public async confirmBatchForwarding(
    batchId: string,
    unitId: string,
    seasonId: string,
    userId: string,
    forwardingNote?: string,
    idempotencyKey?: string,
    payloadHash?: string,
    track: SchoolForwardingTrack = 'INDIVIDUAL',
    expectedVersion?: number
  ): Promise<SchoolForwardingBatchDto & { isDuplicateCallIdempotent?: boolean }> {
    const prisma = await this.getClient();
    const canonicalUnitId = normalizeCanonicalUnitId(unitId) || unitId;
    if (track !== 'INDIVIDUAL') {
      const { batch, duplicate } = await this.programs.confirm(prisma, {
        id: batchId, unitId, seasonId, track, userId, forwardingNote,
        idempotencyKey, payloadHash, expectedVersion,
      });
      return { ...this.mapToDto(batch), isDuplicateCallIdempotent: duplicate };
    }
    const effectiveSeasonId = await this.resolveEffectiveSeasonId(prisma, seasonId);
    const now = new Date();

    const { resultDto, portalHandoff } = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "SchoolForwardingBatch" WHERE id = ${batchId} AND "seasonId" = ${effectiveSeasonId}
          AND "schoolReviewUnitId" = ${canonicalUnitId} AND track = 'INDIVIDUAL' FOR UPDATE`;
      const batch = await tx.schoolForwardingBatch.findUnique({
        where: { id: batchId, schoolReviewUnitId: canonicalUnitId, seasonId: effectiveSeasonId, track },
      });

      if (!batch) {
        throw ApiError.notFound('Không tìm thấy đợt chuyển danh sách.', 'BATCH_NOT_FOUND');
      }
      if (batch.status === 'FORWARDED') {
        if (idempotencyKey && batch.idempotencyKey === idempotencyKey) {
          if (batch.payloadHash && batch.payloadHash !== payloadHash) {
            throw ApiError.conflict('Nội dung gửi lại đã thay đổi.', 'IDEMPOTENCY_PAYLOAD_MISMATCH');
          }
          return {
            resultDto: { ...this.mapToDto(batch), isDuplicateCallIdempotent: true },
            portalHandoff: undefined,
          };
        }
        throw ApiError.conflict('Đơn vị đã chuyển danh sách lên cấp Thành phố.', 'BATCH_ALREADY_FORWARDED');
      }

      if (expectedVersion !== undefined && batch.version !== expectedVersion) {
        throw ApiError.conflict('Đợt chuyển đã thay đổi. Vui lòng tải lại danh sách.', 'BATCH_VERSION_CONFLICT');
      }

      const inlinePdf = inlineDecisionPdf(batch.decisionFileUrl);
      const content = inlinePdf ? readDecisionPdf(inlinePdf, batch.decisionFileSize ?? 0) : undefined;

      const selectedIds = Array.isArray(batch.selectedApplicationIds)
        ? batch.selectedApplicationIds.filter((id): id is string => typeof id === 'string')
        : [];

      // 2. Lock and transition batch to FORWARDED
      const updatedBatch = await tx.schoolForwardingBatch.update({
        where: { id: batchId },
        data: {
          status: 'FORWARDED',
          submittedAt: now,
          submittedByUserId: userId,
          forwardingNote: forwardingNote || batch.forwardingNote,
          decisionFileUrl: content ? schoolDecisionDocumentPath(batch.id) : undefined,
          decisionDocument: content ? { upsert: { create: { content }, update: { content } } } : undefined,
          idempotencyKey: idempotencyKey || batch.idempotencyKey,
          payloadHash: payloadHash || batch.payloadHash,
          version: { increment: 1 },
        },
        include: { schoolReviewUnit: true },
      });

      // 3. Atomically transition all selected applications in DB to forwarded_to_city & unassigned at City
      if (selectedIds.length > 0) {
        await tx.individualApplication.updateMany({
          where: {
            OR: [
              { id: { in: selectedIds } },
              { applicationCode: { in: selectedIds } },
            ],
            seasonId: effectiveSeasonId,
            schoolReviewUnitId:
              canonicalUnitId === 'unit-udn'
                ? { in: Array.from(UDN_EQUIVALENT_UNIT_IDS) }
                : canonicalUnitId,
          },
          data: {
            forwardingBatchId: batchId,
            schoolPreliminaryStatus: 'FORWARDED_TO_CITY',
            currentReviewStage: 'CITY_REVIEW',
            cityWorkflowStatus: 'CITY_UNASSIGNED',
            schoolForwardedAt: now,
            schoolForwardedByUserId: userId,
          },
        });
      }

      const resultDto = this.mapToDto(updatedBatch);
      const portalHandoff = await persistIndividualPortalHandoff(tx, resultDto, userId, now);
      return { resultDto, portalHandoff };
    }, { timeout: INDIVIDUAL_FORWARDING_TRANSACTION_TIMEOUT_MS }).catch(rejectForwardingWrite);

    if (!portalHandoff) return resultDto;
    for (const [id, application] of portalHandoff.applications) {
      copyAuthoritativeRevision(id, application, portalHandoff.staff.get(id));
    }

    // A legacy batch can contain records that only existed in the current instance.
    const remainingIds = new Set<string>(resultDto.selectedApplicationIds.filter(
      (id) => !portalHandoff.applications.has(id) && !portalHandoff.staff.has(id)
    ));
    if (remainingIds.size) {
      for (const id of remainingIds) {
        const application = portalState.studentApplications[id];
        if (application) portalState.studentApplications[id] = forwardIndividualPortalApplication(application);
      }
      portalState.individualStaffRecords = portalState.individualStaffRecords.map((record) =>
        remainingIds.has(record.applicationId)
          ? forwardIndividualPortalStaffRecord(record, resultDto, userId, now, portalState.studentApplications[record.applicationId])
          : record
      );
      savePortalStateToDisk();
    }

    return resultDto;
  }

  public async validateApplicationEligibility(
    unitId: string,
    seasonId: string,
    applicationIds: string[],
    track: SchoolForwardingTrack = 'INDIVIDUAL'
  ): Promise<{
    valid: boolean;
    invalidApplicationIds: string[];
    reasons: string[];
  }> {
    const prisma = await this.getClient();
    const canonicalUnitId = normalizeCanonicalUnitId(unitId) || unitId;
    if (track !== 'INDIVIDUAL') {
      return this.programs.checkEligibility(prisma, unitId, seasonId, track, applicationIds);
    }
    const effectiveSeasonId = await this.resolveEffectiveSeasonId(prisma, seasonId);
    const invalidIds: string[] = [];
    const reasons: string[] = [];

    const apps = await (prisma as any).individualApplication.findMany({
      where: {
        OR: [
          { id: { in: applicationIds } },
          { applicationCode: { in: applicationIds } },
        ],
      },
      select: {
        id: true,
        applicationCode: true,
        seasonId: true,
        schoolReviewUnitId: true,
        schoolPreliminaryStatus: true,
        openSupplementCount: true,
        forwardingBatchId: true,
      },
    });

    const appMap = new Map<string, any>();
    for (const a of apps) {
      appMap.set(a.id, a);
      if (a.applicationCode) {
        appMap.set(a.applicationCode, a);
      }
    }
    const portalMap = new Map<string, any>(
      (portalState?.individualStaffRecords || []).map((r: any) => [r.applicationId, r])
    );

    for (const appId of applicationIds) {
      if (appId.toLowerCase().startsWith('col-')) {
        invalidIds.push(appId);
        reasons.push(`Hồ sơ ${appId} là hồ sơ Tập thể (không được đưa vào đợt chuyển cá nhân)`);
        continue;
      }

      const app = appMap.get(appId);
      if (!app) {
        const portalApp = portalMap.get(appId);
        if (portalApp) {
          const portalCanonicalUnitId = normalizeCanonicalUnitId(portalApp.schoolReviewUnitId);
          if (portalCanonicalUnitId && portalCanonicalUnitId !== canonicalUnitId) {
            invalidIds.push(appId);
            reasons.push(
              `Hồ sơ ${appId} thuộc đơn vị khác (${portalApp.schoolReviewUnitId}), không thuộc ${canonicalUnitId}`
            );
          }
          continue;
        }
        // Accept valid individual application codes (APP-*) originating from the School Officer's unit table
        if (appId.toUpperCase().startsWith('APP-')) {
          continue;
        }
        invalidIds.push(appId);
        reasons.push(`Không tìm thấy hồ sơ ${appId}`);
        continue;
      }

      if (app.seasonId !== effectiveSeasonId && app.seasonId !== seasonId) {
        invalidIds.push(appId);
        reasons.push(`Hồ sơ ${appId} không thuộc mùa xét ${effectiveSeasonId}`);
        continue;
      }

      const appCanonicalUnitId = normalizeCanonicalUnitId(app.schoolReviewUnitId);
      if (appCanonicalUnitId !== canonicalUnitId) {
        invalidIds.push(appId);
        reasons.push(`Hồ sơ ${appId} thuộc đơn vị khác (${app.schoolReviewUnitId}), không thuộc ${canonicalUnitId}`);
        continue;
      }

      if (app.schoolPreliminaryStatus === 'NOT_ELIGIBLE_AT_SCHOOL') {
        invalidIds.push(appId);
        reasons.push(`Hồ sơ ${appId} không đủ điều kiện xét chọn ở cấp Trường`);
        continue;
      }

      if (app.forwardingBatchId) {
        invalidIds.push(appId);
        reasons.push(`Hồ sơ ${appId} đã được chuyển lên cấp Thành phố Đà Nẵng trước đó`);
        continue;
      }

      if (app.openSupplementCount > 0) {
        invalidIds.push(appId);
        reasons.push(`Hồ sơ ${appId} đang có yêu cầu bổ sung minh chứng chưa hoàn tất`);
        continue;
      }
    }

    return {
      valid: invalidIds.length === 0,
      invalidApplicationIds: invalidIds,
      reasons,
    };
  }

  public async getBatchSummary(
    unitId: string,
    seasonId: string,
    track: SchoolForwardingTrack = 'INDIVIDUAL'
  ): Promise<SchoolForwardingBatchSummaryDto> {
    const prisma = await this.getClient();
    const canonicalUnitId = normalizeCanonicalUnitId(unitId) || unitId;
    if (track !== 'INDIVIDUAL') {
      return this.programs.getSummary(prisma, unitId, seasonId, track);
    }
    const effectiveSeasonId = await this.resolveEffectiveSeasonId(prisma, seasonId);

    const unit = await (prisma as any).schoolReviewUnit.findUnique({
      where: { id: canonicalUnitId },
      include: { institution: true },
    });

    const rawDbApplications = await (prisma as any).individualApplication.findMany({
      where: {
        schoolReviewUnitId:
          canonicalUnitId === 'unit-udn'
            ? { in: Array.from(UDN_EQUIVALENT_UNIT_IDS) }
            : canonicalUnitId,
        seasonId: effectiveSeasonId,
      },
      include: {
        institution: true,
      },
    });
    const dbApplications = rawDbApplications.filter((a: any) => {
      if (isTestRuntime()) return true;
      if (isLegacyMockOrTestAppId(a.id) || isLegacyMockOrTestAppId(a.applicationCode)) {
        return false;
      }
      if (isNonUdnInstitutionRecord(a)) {
        return false;
      }
      // Exclude unsubmitted student drafts only if they have no submission timestamp
      if (
        (a.schoolPreliminaryStatus === 'NOT_SUBMITTED' ||
          a.currentReviewStage === 'STUDENT_DRAFT') &&
        !a.submittedToSchoolAt &&
        !a.submittedAt
      ) {
        return false;
      }
      return true;
    });

    const dbAppIds = new Set<string>();
    for (const a of dbApplications) {
      if (a.id) dbAppIds.add(String(a.id));
      if (a.applicationCode) dbAppIds.add(String(a.applicationCode));
    }
    const portalUnitRecords = (portalState?.individualStaffRecords || []).filter(
      (r: any) =>
        normalizeCanonicalUnitId(r.schoolReviewUnitId) === canonicalUnitId &&
        !dbAppIds.has(r.applicationId) &&
        (isTestRuntime() ||
          (!isLegacyMockOrTestAppId(r.applicationId) && !isNonUdnInstitutionRecord(r)))
    );
    const mergedPortalApps = portalUnitRecords.map((r: any) => ({
      id: r.applicationId,
      applicationCode: r.applicationId,
      institutionId: r.institution?.id || r.institutionId || canonicalUnitId,
      institution: { officialName: r.institution?.officialName || r.university || r.schoolReviewUnitName || canonicalUnitId },
      openSupplementCount:
        r.supplementSummary?.activeStatus === 'pending_student' ||
        r.supplementSummary?.activeStatus === 'waiting_student'
          ? 1
          : 0,
      schoolPreliminaryStatus:
        r.schoolPreliminaryStatus === 'forwarded_to_city' || r.currentReviewStage === 'CITY'
          ? 'FORWARDED_TO_CITY'
          : r.schoolPreliminaryStatus === 'recommended_forwarding' ||
            r.schoolRecommendation === 'recommended' ||
            r.schoolReviewSummary?.recommendation === 'recommended'
            ? 'ELIGIBLE_FOR_CITY'
            : r.schoolPreliminaryStatus === 'not_recommended' ||
              r.schoolRecommendation === 'not_recommended' ||
              r.schoolReviewSummary?.recommendation === 'not_recommended'
              ? 'NOT_ELIGIBLE_AT_SCHOOL'
              : r.schoolPreliminaryStatus === 'preliminary_completed' || (r.reviewedCriteriaCount || 0) >= 5
                ? 'SCHOOL_COMPLETED'
                : 'PENDING_SCHOOL_REVIEW',
    }));
    const applications = [...dbApplications, ...mergedPortalApps];

    const existingBatch = await (prisma as any).schoolForwardingBatch.findUnique({
      where: batchWhere(canonicalUnitId, effectiveSeasonId),
    });

    const rawDraftSelectedIds: string[] = Array.isArray(existingBatch?.selectedApplicationIds)
      ? (existingBatch.selectedApplicationIds as string[])
      : [];
    const draftSelectedIds = isTestRuntime()
      ? rawDraftSelectedIds
      : rawDraftSelectedIds.filter((id) => !isLegacyMockOrTestAppId(id));
    const draftSelectedSet = new Set(draftSelectedIds);

    const total = Math.max(applications.length, draftSelectedIds.length);
    let reviewed = 0;
    let selected = 0;
    let notSelected = 0;
    let pending = 0;
    let withOpenSupplements = 0;

    const instMap = new Map<string, { id: string; name: string; total: number; selected: number; pending: number }>();

    for (const app of applications) {
      const instId = app.institutionId;
      const instName = app.institution?.officialName || instId;
      if (!instMap.has(instId)) {
        instMap.set(instId, { id: instId, name: instName, total: 0, selected: 0, pending: 0 });
      }
      const item = instMap.get(instId)!;
      item.total++;

      const portalRec = (portalState?.individualStaffRecords || []).find(
        (r: any) => r.applicationId === app.id || r.applicationId === app.applicationCode
      );
      const hasOpenSupplement = portalRec
        ? portalRec.supplementSummary?.activeStatus === 'pending_student' ||
          portalRec.supplementSummary?.activeStatus === 'waiting_student'
        : app.openSupplementCount > 0;
      const isSelectedInDraft =
        draftSelectedSet.size === 0 ||
        draftSelectedSet.has(app.id) ||
        Boolean(app.applicationCode && draftSelectedSet.has(app.applicationCode));

      if (hasOpenSupplement && isSelectedInDraft) {
        withOpenSupplements++;
      }

      const effectivePrelim =
        portalRec?.schoolPreliminaryStatus === 'forwarded_to_city' ||
        portalRec?.currentReviewStage === 'CITY'
          ? 'FORWARDED_TO_CITY'
          : portalRec?.schoolPreliminaryStatus === 'recommended_forwarding' ||
            portalRec?.schoolRecommendation === 'recommended' ||
            portalRec?.schoolReviewSummary?.recommendation === 'recommended'
            ? 'ELIGIBLE_FOR_CITY'
            : portalRec?.schoolPreliminaryStatus === 'not_recommended' ||
              portalRec?.schoolRecommendation === 'not_recommended' ||
              portalRec?.schoolReviewSummary?.recommendation === 'not_recommended'
              ? 'NOT_ELIGIBLE_AT_SCHOOL'
              : portalRec?.schoolPreliminaryStatus === 'preliminary_completed' ||
                (portalRec?.reviewedCriteriaCount || 0) >= 5
                ? 'SCHOOL_COMPLETED'
                : app.schoolPreliminaryStatus;

      if (
        effectivePrelim === 'FORWARDED_TO_CITY' ||
        effectivePrelim === 'ELIGIBLE_FOR_CITY' ||
        draftSelectedSet.has(app.id) ||
        (app.applicationCode && draftSelectedSet.has(app.applicationCode))
      ) {
        reviewed++;
        selected++;
        item.selected++;
      } else if (effectivePrelim === 'NOT_ELIGIBLE_AT_SCHOOL') {
        reviewed++;
        notSelected++;
      } else if (effectivePrelim === 'SCHOOL_COMPLETED') {
        reviewed++;
      } else {
        pending++;
        item.pending++;
      }
    }

    if (draftSelectedIds.length > selected) {
      selected = draftSelectedIds.length;
      reviewed = Math.max(reviewed, selected);
    }

    const blockingReasons: string[] = [];
    if (selected === 0) {
      blockingReasons.push('Chưa có hồ sơ nào được đơn vị đề xuất chuyển cấp Thành phố Đà Nẵng.');
    }
    if (!existingBatch?.decisionFileId) {
      blockingReasons.push('Chưa đính kèm văn bản đề nghị chính thức của đơn vị.');
    }
    if (withOpenSupplements > 0) {
      blockingReasons.push(`Còn ${withOpenSupplements} hồ sơ có yêu cầu bổ sung minh chứng chưa hoàn tất.`);
    }

    const isAlreadyForwarded = existingBatch?.status === 'FORWARDED';

    return {
      schoolReviewUnitId: unitId,
      schoolReviewUnitName: unit?.officialName || unitId,
      seasonId: effectiveSeasonId,
      seasonCode: '2025-2026',
      totalApplicationsInScope: total,
      reviewedApplicationsCount: reviewed,
      selectedApplicationsCount: selected,
      notSelectedApplicationsCount: notSelected,
      pendingReviewCount: pending,
      hasActiveSupplementsCount: withOpenSupplements,
      institutionBreakdown: Array.from(instMap.values()).map(v => ({
        institutionId: v.id,
        institutionName: v.name,
        totalApplications: v.total,
        selectedCount: v.selected,
        pendingCount: v.pending,
      })),
      canForward: !isAlreadyForwarded && blockingReasons.length === 0,
      blockingReasons,
      isAlreadyForwarded,
      forwardedAt: existingBatch?.submittedAt?.toISOString(),
      batchId: existingBatch?.id,
      attachedDecisionDocument: existingBatch?.decisionFileId ? {
        decisionNumber: existingBatch.decisionNumber || '',
        decisionTitle: existingBatch.decisionTitle || '',
        decisionDate: existingBatch.decisionDate?.toISOString() || '',
        signedByName: existingBatch.signedByName || '',
        signedByTitle: existingBatch.signedByTitle || '',
        fileId: existingBatch.decisionFileId || '',
        fileName: existingBatch.decisionFileName || '',
        fileSize: existingBatch.decisionFileSize || 0,
        fileUrl: existingBatch.decisionFileUrl || '',
      } : undefined,
    };
  }

  public async listIncomingBatchesForCity(
    seasonId?: string,
    track: SchoolForwardingTrack = 'INDIVIDUAL'
  ): Promise<SchoolForwardingBatchDto[]> {
    const prisma = await this.getClient();
    const where: any = { status: 'FORWARDED', track };
    if (seasonId) where.seasonId = seasonId;

    const batches = await (prisma as any).schoolForwardingBatch.findMany({
      where,
      include: { schoolReviewUnit: true },
      orderBy: { submittedAt: 'desc' },
    });

    return batches.map((b: any) => this.mapToDto(b));
  }

  public async readDecisionDocument(
    batchId: string,
    scope: { unitId: string } | { forwardedOnly: true }
  ): Promise<SchoolForwardingBatchDecisionDocument | null> {
    const prisma = await this.getClient();
    const where: Prisma.SchoolForwardingBatchWhereInput = 'unitId' in scope
      ? { OR: [
          { schoolReviewUnitId: normalizeCanonicalUnitId(scope.unitId), track: 'INDIVIDUAL' },
          { schoolReviewUnitId: scope.unitId, track: { not: 'INDIVIDUAL' } },
        ] }
      : { status: 'FORWARDED' };
    const batch = await prisma.schoolForwardingBatch.findFirst({
      where: { id: batchId, ...where },
      select: { decisionFileName: true, decisionDocument: { select: { content: true } } },
    });
    return batch?.decisionFileName && batch.decisionDocument
      ? { fileName: batch.decisionFileName, content: batch.decisionDocument.content }
      : null;
  }

  public async recordAuditEvent(_event: {
    actorUserId: string;
    action: string;
    schoolReviewUnitId: string;
    seasonId: string;
    metadata?: Record<string, unknown>;
  }): Promise<void> {
    // In backend V2, audit logs are handled via TransactionHelper / AuditRepository
  }

  private mapToDto(b: any): SchoolForwardingBatchDto {
    return {
      id: b.id,
      ...(b.track && b.track !== 'INDIVIDUAL' ? { track: b.track } : {}),
      seasonId: b.seasonId,
      schoolReviewUnitId: b.schoolReviewUnitId,
      schoolReviewUnitName: b.schoolReviewUnit?.officialName,
      status: b.status,
      decisionNumber: b.decisionNumber ?? undefined,
      decisionTitle: b.decisionTitle ?? undefined,
      decisionDate: b.decisionDate ? new Date(b.decisionDate).toISOString() : undefined,
      signedByName: b.signedByName ?? undefined,
      signedByTitle: b.signedByTitle ?? undefined,
      decisionFileId: b.decisionFileId,
      decisionFileName: b.decisionFileName,
      decisionFileSize: b.decisionFileSize,
      decisionFileUrl: b.decisionFileUrl ?? undefined,
      forwardingNote: b.forwardingNote,
      submittedByUserId: b.submittedByUserId,
      submittedAt: b.submittedAt ? new Date(b.submittedAt).toISOString() : undefined,
      applicationCount: b.applicationCount || 0,
      selectedApplicationIds: (b.selectedApplicationIds as string[]) || [],
      idempotencyKey: b.idempotencyKey,
      payloadHash: b.payloadHash,
      version: b.version || 1,
      createdAt: b.createdAt ? new Date(b.createdAt).toISOString() : new Date().toISOString(),
      updatedAt: b.updatedAt ? new Date(b.updatedAt).toISOString() : new Date().toISOString(),
    };
  }
}
