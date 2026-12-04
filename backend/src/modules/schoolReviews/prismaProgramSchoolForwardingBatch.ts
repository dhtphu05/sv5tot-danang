import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { ApiError } from '../../shared/errors/apiError';
import { portalState } from '../domainPortal/domainPortal.state';
import {
  assertProgramForwardingOpen,
  type ProgramSchoolReview,
} from './programSchoolReview.policy';
import type {
  AttachDecisionDocumentInput,
  InstitutionBatchBreakdown,
  ProgramForwardingTrack,
  SaveBatchDraftInput,
  SchoolForwardingBatchDecisionDocument,
  SchoolForwardingBatchSummaryDto,
} from './schoolForwardingBatch.types';

type Database = Prisma.TransactionClient;
type Client = Prisma.DefaultPrismaClient;

interface BatchScope {
  schoolReviewUnitId: string;
  seasonId: string;
  track: ProgramForwardingTrack;
}

interface ConfirmProgramBatchInput {
  id: string;
  unitId: string;
  seasonId: string;
  track: ProgramForwardingTrack;
  userId: string;
  forwardingNote?: string;
  idempotencyKey?: string;
  payloadHash?: string;
  expectedVersion?: number;
}

interface DraftFields {
  decisionNumber?: string;
  decisionTitle?: string;
  decisionDate?: Date;
  signedByName?: string;
  signedByTitle?: string;
  decisionFileId?: string;
  decisionFileName?: string;
  decisionFileSize?: number;
  decisionFileUrl?: string;
  forwardingNote?: string;
  applicationCount?: number;
  selectedApplicationIds?: string[];
}

interface PortalRow {
  record_key: string;
  payload: Prisma.JsonObject;
}

type DossierSource =
  | { kind: 'portal'; row: PortalRow }
  | { kind: 'relational'; id: string; version: number };

interface Dossier {
  id: string;
  applicationCode?: string;
  institutionId: string;
  institutionName: string;
  review: ProgramSchoolReview;
  atSchool: boolean;
  openSupplements: boolean;
  source: DossierSource;
}

const PORTAL_COLLECTION: Record<ProgramForwardingTrack, string> = {
  COLLECTIVE: 'collective_application',
  WHITE_BIRD: 'white_bird_application',
};

const batchWhere = (scope: BatchScope) => ({ schoolReviewUnitId_seasonId_track: scope });
const includeUnit = { schoolReviewUnit: true } as const;

function readReview(value: Prisma.JsonValue | undefined): ProgramSchoolReview | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  if (typeof value.version !== 'number' || typeof value.status !== 'string') return undefined;
  return value as unknown as ProgramSchoolReview;
}

function checkSelection(dossiers: Dossier[], ids: string[]) {
  const selected: Dossier[] = [];
  const seen = new Set<Dossier>();
  const invalidApplicationIds: string[] = [];
  const reasons: string[] = [];
  const byId = new Map<string, Dossier | null>();
  for (const dossier of dossiers) {
    for (const id of new Set([dossier.id, dossier.applicationCode].filter(Boolean))) {
      if (id) byId.set(id, byId.has(id) ? null : dossier);
    }
  }

  for (const id of ids) {
    const dossier = byId.get(id);
    if (!dossier || seen.has(dossier) || !dossier.atSchool || dossier.openSupplements ||
        dossier.review.status !== 'recommended' || dossier.review.forwardingBatchId) {
      invalidApplicationIds.push(id);
      reasons.push(`Hồ sơ ${id} chưa được đề xuất hợp lệ trong đúng đơn vị và mùa xét.`);
      continue;
    }
    seen.add(dossier);
    selected.push(dossier);
  }
  return { valid: invalidApplicationIds.length === 0, selected, invalidApplicationIds, reasons };
}

function batchConflict(): ApiError {
  return ApiError.conflict('Đợt chuyển đã thay đổi. Vui lòng tải lại danh sách.', 'BATCH_VERSION_CONFLICT');
}

function alreadyForwarded(): ApiError {
  return ApiError.conflict('Đơn vị đã chuyển đợt chính thức của chương trình trong mùa xét này.', 'BATCH_ALREADY_FORWARDED');
}

function decisionFields(input: Partial<AttachDecisionDocumentInput>): DraftFields {
  const date = input.decisionDate ? new Date(input.decisionDate) : undefined;
  return {
    decisionNumber: input.decisionNumber,
    decisionTitle: input.decisionTitle,
    decisionDate: date && !Number.isNaN(date.getTime()) ? date : undefined,
    signedByName: input.signedByName,
    signedByTitle: input.signedByTitle,
  };
}

export class ProgramSchoolForwardingBatches {
  public async getSeason(db: Database, seasonId: string) {
    const season = await db.awardSeason.findUnique({
      where: { id: seasonId },
      select: { id: true, code: true, isActive: true, collectiveSubmissionEnd: true, schoolForwardingDeadline: true },
    });
    if (!season) throw ApiError.notFound('Không tìm thấy mùa xét yêu cầu.', 'SEASON_NOT_FOUND');
    return season;
  }

  public async saveDraft(db: Client, unitId: string, track: ProgramForwardingTrack, input: SaveBatchDraftInput) {
    return this.editDraft(db, { schoolReviewUnitId: unitId, seasonId: input.seasonId, track }, () => ({
      ...decisionFields(input.decisionMetadata ?? {}),
      selectedApplicationIds: input.selectedApplicationIds,
      applicationCount: input.selectedApplicationIds.length,
      forwardingNote: input.forwardingNote,
    }));
  }

  public async attachDocument(
    db: Client,
    unitId: string,
    track: ProgramForwardingTrack,
    input: AttachDecisionDocumentInput,
    content: Buffer
  ) {
    return this.editDraft(db, { schoolReviewUnitId: unitId, seasonId: input.seasonId, track }, (batchId) => ({
      ...decisionFields(input),
      decisionFileId: randomUUID(),
      decisionFileName: input.fileName,
      decisionFileSize: content.length,
      decisionFileUrl: `/api/v2/school-forwarding-batch/decision-document/${batchId}`,
    }), content);
  }

  public async readDecisionDocument(
    db: Database,
    batchId: string,
    scope: { unitId: string } | { forwardedOnly: true }
  ): Promise<SchoolForwardingBatchDecisionDocument | null> {
    const where = 'unitId' in scope
      ? { schoolReviewUnitId: scope.unitId }
      : { status: 'FORWARDED' as const };
    const batch = await db.schoolForwardingBatch.findFirst({
      where: { id: batchId, track: { not: 'INDIVIDUAL' }, ...where },
      select: { decisionFileName: true, decisionDocument: { select: { content: true } } },
    });
    return batch?.decisionFileName && batch.decisionDocument
      ? { fileName: batch.decisionFileName, content: batch.decisionDocument.content }
      : null;
  }

  private async editDraft(
    db: Client,
    scope: BatchScope,
    fieldsFor: (batchId: string) => DraftFields,
    content?: Buffer
  ) {
    try {
      return await db.$transaction(async (tx) => {
        this.assertSeasonActive(await this.getSeason(tx, scope.seasonId));
        const where = batchWhere(scope);
        const existing = await tx.schoolForwardingBatch.findUnique({ where });
        if (existing?.status === 'FORWARDED') throw alreadyForwarded();
        const id = existing?.id ?? randomUUID();
        const fields = fieldsFor(id);
        if (existing) {
          const updated = await tx.schoolForwardingBatch.updateMany({
            where: { id, status: 'DRAFT', version: existing.version },
            data: { ...fields, version: { increment: 1 } },
          });
          if (updated.count !== 1) throw batchConflict();
        } else {
          await tx.schoolForwardingBatch.create({
            data: { id, ...scope, selectedApplicationIds: [], ...fields },
          });
        }
        if (content) {
          await tx.schoolForwardingBatchDecisionFile.upsert({
            where: { batchId: id },
            create: { batchId: id, content },
            update: { content },
          });
        }
        return tx.schoolForwardingBatch.findUniqueOrThrow({ where, include: includeUnit });
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && ['P2002', 'P2034'].includes(error.code)) {
        throw batchConflict();
      }
      throw error;
    }
  }

  public async checkEligibility(
    db: Database,
    unitId: string,
    seasonId: string,
    track: ProgramForwardingTrack,
    ids: string[]
  ) {
    await this.getSeason(db, seasonId);
    return checkSelection(await this.listDossiers(db, { schoolReviewUnitId: unitId, seasonId, track }, ids), ids);
  }

  public async getSummary(
    db: Database,
    unitId: string,
    seasonId: string,
    track: ProgramForwardingTrack
  ): Promise<SchoolForwardingBatchSummaryDto> {
    const scope = { schoolReviewUnitId: unitId, seasonId, track };
    const season = await this.getSeason(db, seasonId);
    const [dossiers, batch, unit] = await Promise.all([
      this.listDossiers(db, scope),
      db.schoolForwardingBatch.findUnique({ where: batchWhere(scope) }),
      db.schoolReviewUnit.findUnique({ where: { id: unitId }, select: { officialName: true } }),
    ]);
    const selectedIds = (batch?.selectedApplicationIds ?? []) as string[];
    const selectedSet = new Set(selectedIds);
    const breakdown = new Map<string, InstitutionBatchBreakdown>();
    let reviewed = 0;
    let pending = 0;
    let notSelected = 0;
    let openSupplements = 0;
    for (const dossier of dossiers) {
      const { institutionId, institutionName, review } = dossier;
      const institution = breakdown.get(institutionId) ?? {
        institutionId, institutionName, totalApplications: 0, selectedCount: 0, pendingCount: 0,
      };
      institution.totalApplications++;
      if (selectedSet.has(dossier.id) || (dossier.applicationCode && selectedSet.has(dossier.applicationCode))) {
        institution.selectedCount++;
      }
      if (dossier.openSupplements) openSupplements++;
      if (['recommended', 'not_recommended', 'forwarded'].includes(review.status)) {
        reviewed++;
        if (review.status === 'not_recommended') notSelected++;
      } else {
        pending++;
        institution.pendingCount++;
      }
      breakdown.set(institutionId, institution);
    }

    const isAlreadyForwarded = batch?.status === 'FORWARDED';
    const blockingReasons: string[] = [];
    if (!isAlreadyForwarded) {
      if (!selectedIds.length) blockingReasons.push('Chưa chọn hồ sơ để chuyển cấp Thành phố.');
      if (!batch?.decisionFileId) blockingReasons.push('Chưa đính kèm văn bản đề nghị chính thức của đơn vị.');
      blockingReasons.push(...checkSelection(dossiers, selectedIds).reasons);
      try {
        this.assertSeasonActive(season);
        assertProgramForwardingOpen(season);
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        blockingReasons.push(error.message);
      }
    }

    return {
      track,
      schoolReviewUnitId: unitId,
      schoolReviewUnitName: unit?.officialName ?? unitId,
      seasonId,
      seasonCode: season.code,
      totalApplicationsInScope: dossiers.length,
      reviewedApplicationsCount: reviewed,
      selectedApplicationsCount: selectedIds.length,
      notSelectedApplicationsCount: notSelected,
      pendingReviewCount: pending,
      hasActiveSupplementsCount: openSupplements,
      institutionBreakdown: [...breakdown.values()],
      canForward: !isAlreadyForwarded && blockingReasons.length === 0,
      blockingReasons,
      isAlreadyForwarded,
      forwardedAt: batch?.submittedAt?.toISOString(),
      batchId: batch?.id,
      attachedDecisionDocument: batch?.decisionFileId && batch.decisionFileName && batch.decisionFileSize ? {
        fileId: batch.decisionFileId,
        fileName: batch.decisionFileName,
        fileSize: batch.decisionFileSize,
        fileUrl: batch.decisionFileUrl ?? undefined,
        decisionNumber: batch.decisionNumber ?? undefined,
        decisionTitle: batch.decisionTitle ?? undefined,
        decisionDate: batch.decisionDate?.toISOString(),
        signedByName: batch.signedByName ?? undefined,
        signedByTitle: batch.signedByTitle ?? undefined,
      } : undefined,
    };
  }

  public async confirm(db: Client, input: ConfirmProgramBatchInput) {
    const { id, userId, unitId, seasonId, track, idempotencyKey, payloadHash } = input;
    const scope = { schoolReviewUnitId: unitId, seasonId, track };
    const where = batchWhere(scope);
    const result = await db.$transaction(async (tx) => {
      const existing = await tx.schoolForwardingBatch.findUnique({ where, include: includeUnit });
      if (!existing || existing.id !== id) throw ApiError.notFound('Không tìm thấy đợt chuyển.', 'BATCH_NOT_FOUND');
      const replay = (batch: typeof existing) => {
        if (batch.status !== 'FORWARDED') throw batchConflict();
        if (!idempotencyKey || batch.idempotencyKey !== idempotencyKey) throw alreadyForwarded();
        if (batch.payloadHash !== payloadHash) {
          throw ApiError.conflict('Nội dung đợt chuyển đã thay đổi.', 'IDEMPOTENCY_PAYLOAD_MISMATCH');
        }
        return { batch, portalUpdates: [], duplicate: true };
      };
      if (existing.status === 'FORWARDED') return replay(existing);
      if (input.expectedVersion !== existing.version) throw batchConflict();
      const now = new Date();
      const season = await this.getSeason(tx, seasonId);
      this.assertSeasonActive(season);
      assertProgramForwardingOpen(season, now);

      const selectedIds = existing.selectedApplicationIds as string[];
      if (!selectedIds.length) {
        throw ApiError.badRequest('Danh sách đề xuất không được để trống.', 'EMPTY_SELECTION_LIST');
      }
      if (!existing.decisionFileId || !await tx.schoolForwardingBatchDecisionFile.findUnique({
        where: { batchId: id }, select: { batchId: true },
      })) {
        throw ApiError.badRequest('Cần đính kèm văn bản đề nghị PDF.', 'MISSING_DECISION_DOCUMENT');
      }
      const updated = await tx.schoolForwardingBatch.updateMany({
        where: { id, status: 'DRAFT', version: existing.version },
        data: {
          status: 'FORWARDED', submittedAt: now, submittedByUserId: userId,
          forwardingNote: input.forwardingNote || existing.forwardingNote,
          idempotencyKey, payloadHash, version: { increment: 1 },
        },
      });
      if (updated.count !== 1) {
        return replay(await tx.schoolForwardingBatch.findUniqueOrThrow({ where, include: includeUnit }));
      }

      const eligibility = checkSelection(await this.listDossiers(tx, scope, selectedIds), selectedIds);
      if (!eligibility.valid) {
        throw ApiError.badRequest(eligibility.reasons.join(' '), 'ELIGIBILITY_VALIDATION_FAILED');
      }
      const portalUpdates: PortalRow[] = [];
      for (const dossier of eligibility.selected.sort((first, second) => first.id.localeCompare(second.id))) {
        const output = await this.forwardDossier(tx, dossier, track, id, now);
        if (output) portalUpdates.push(output);
      }
      await tx.auditLogEvent.create({
        data: {
          requestId: idempotencyKey ?? id,
          idempotencyKey,
          actorUserId: userId,
          actorRole: 'SCHOOL_OFFICER',
          actorUnitId: unitId,
          ...(track === 'COLLECTIVE' ? { track } : {}),
          entityType: 'SCHOOL_FORWARDING_BATCH',
          entityId: id,
          actionCode: 'CONFIRM_ONE_TIME_SCHOOL_FORWARDING_BATCH',
          metadata: { track, seasonId, applicationIds: selectedIds },
        },
      });
      const batch = await tx.schoolForwardingBatch.findUniqueOrThrow({ where, include: includeUnit });
      return { batch, portalUpdates, duplicate: false };
    }, { timeout: 20_000 });

    this.refreshPortal(track, result.portalUpdates);
    return { batch: result.batch, duplicate: result.duplicate };
  }

  private assertSeasonActive(season: { isActive: boolean }): void {
    if (!season.isActive) {
      throw ApiError.badRequest('Mùa xét hiện không mở để chuyển hồ sơ.', 'SEASON_NOT_ACTIVE');
    }
  }

  private async listDossiers(db: Database, scope: BatchScope, ids?: string[]): Promise<Dossier[]> {
    const { schoolReviewUnitId, seasonId, track } = scope;
    const portalKeyFilter = ids ? Prisma.sql`AND "record_key" IN (${Prisma.join(ids)})` : Prisma.empty;
    const rows = await db.$queryRaw<PortalRow[]>`
      SELECT "record_key", "payload" FROM "portal_persistent_records"
      WHERE "collection" = ${PORTAL_COLLECTION[track]}
        AND "payload"->'schoolReview'->>'seasonId' = ${seasonId}
        AND "payload"->'schoolReview'->>'unitId' = ${schoolReviewUnitId}
        ${portalKeyFilter}
    `;
    const dossiers: Dossier[] = [];
    for (const row of rows) {
      const review = readReview(row.payload.schoolReview);
      const { institutionId, institutionName, status, supplementRequests } = row.payload;
      if (!review || typeof institutionId !== 'string' || row.payload.id !== row.record_key) continue;
      dossiers.push({
        id: row.record_key,
        institutionId,
        institutionName: typeof institutionName === 'string' ? institutionName : institutionId,
        review,
        atSchool: status === 'school_review',
        openSupplements: review.status === 'supplement_requested' ||
          Boolean(review.supplement && !review.supplement.respondedAt) ||
          (Array.isArray(supplementRequests) && supplementRequests.some((request) =>
            request && typeof request === 'object' && !Array.isArray(request) && request.status === 'pending'
          )),
        source: { kind: 'portal', row },
      });
    }

    if (track === 'COLLECTIVE') {
      const collectives = await db.collectiveApplication.findMany({
        where: {
          seasonId,
          schoolReviewUnitId,
          schoolReview: { path: ['unitId'], equals: schoolReviewUnitId },
          ...(ids ? { OR: [{ id: { in: ids } }, { applicationCode: { in: ids } }] } : {}),
        },
        include: { institution: { select: { officialName: true } } },
      });
      for (const row of collectives) {
        const review = readReview(row.schoolReview);
        if (!review || review.seasonId !== seasonId) continue;
        dossiers.push({
          id: row.id,
          applicationCode: row.applicationCode,
          institutionId: row.institutionId,
          institutionName: row.institution.officialName,
          review,
          atSchool: row.workflowStatus === 'SCHOOL_REVIEW' && !row.forwardingBatchId,
          openSupplements: row.openSupplementCount > 0 || review.status === 'supplement_requested' ||
            Boolean(review.supplement && !review.supplement.respondedAt),
          source: { kind: 'relational', id: row.id, version: row.version },
        });
      }
    }

    return dossiers;
  }

  private async forwardDossier(
    tx: Database,
    dossier: Dossier,
    track: ProgramForwardingTrack,
    batchId: string,
    now: Date
  ): Promise<PortalRow | undefined> {
    const forwardedAt = now.toISOString();
    const schoolReview: ProgramSchoolReview = {
      ...dossier.review,
      status: 'forwarded',
      version: dossier.review.version + 1,
      forwardingBatchId: batchId,
      forwardedAt,
    };
    if (dossier.source.kind === 'relational') {
      const { id, version } = dossier.source;
      const result = await tx.collectiveApplication.updateMany({
        where: { id, version, workflowStatus: 'SCHOOL_REVIEW', forwardingBatchId: null },
        data: {
          schoolReview: schoolReview as unknown as Prisma.InputJsonObject,
          forwardingBatchId: batchId,
          workflowStatus: 'CITY_UNASSIGNED',
          submittedToCityAt: now,
          version: { increment: 1 },
        },
      });
      if (result.count !== 1) throw batchConflict();
      return undefined;
    }

    const { record_key, payload } = dossier.source.row;
    const updated = {
      ...payload,
      schoolReview: schoolReview as unknown as Prisma.JsonObject,
      status: track === 'COLLECTIVE' ? 'city_unassigned' : 'submitted',
      updatedAt: forwardedAt,
    };
    const count = await tx.$executeRaw`
      UPDATE "portal_persistent_records" SET "payload" = ${JSON.stringify(updated)}::jsonb, "updated_at" = NOW()
      WHERE "collection" = ${PORTAL_COLLECTION[track]} AND "record_key" = ${record_key}
        AND "payload" = ${JSON.stringify(payload)}::jsonb
    `;
    if (count !== 1) throw batchConflict();
    return { record_key, payload: updated };
  }

  private refreshPortal(track: ProgramForwardingTrack, updates: PortalRow[]): void {
    if (!updates.length) return;
    const cache = track === 'COLLECTIVE' ? portalState.collectiveApplications : portalState.whiteBirdApplications;
    for (const { record_key, payload } of updates) {
      const index = cache.findIndex((record) => record.id === record_key);
      if (index === -1) cache.push(payload);
      else if ((cache[index].schoolReview?.version ?? 0) < (readReview(payload.schoolReview)?.version ?? 0)) {
        cache[index] = payload;
      }
    }
  }
}
