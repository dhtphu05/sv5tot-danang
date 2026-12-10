/**
 * 5TOT ĐHĐN — Prisma Collective Application Repository Implementation (Backend V2)
 *
 * Implements authoritative PostgreSQL queries via Prisma for:
 * - Collective applications with optimistic concurrency locking.
 * - Normalized TT01–TT04 requirements.
 * - Paginated member roster with fast indexing.
 * - Advisory threshold calculation flags:
 *   TT02 = (totalMembers > 0 && participatingMembers === totalMembers)
 *   TT03 = (totalMembers > 0 && recognizedMembers * 100 >= totalMembers * 20)
 *
 * Respects BACKEND_DATABASE_MODE="offline" safety gate.
 */

import { Prisma, type PrismaClient, type PrismaTransactionScope } from '@prisma/client';
import type { ProgramSchoolReview } from '../schoolReviews/programSchoolReview.policy';
import { getEnvironment } from '../../config/environment';
import { ApiError } from '../../shared/errors/apiError';
import { dbManager } from '../../shared/database/prismaClient';
import type { PaginatedResult } from '../../shared/query/pagination';
import {
  collectiveAtCityWhere,
  type ICollectiveApplicationRepository,
  type CollectiveApplicationAuditEvent,
  type CollectiveQueueFilter,
} from './collectiveApplication.repository';
import type {
  CollectiveApplicationDto,
  CollectiveRequirementRecordDto,
  CollectiveMemberRosterEntryDto,
  CollectiveApplicationDetailDto,
  CollectiveQueueItemDto,
  CollectiveType,
  CollectiveWorkflowStatus,
  ViolationConfirmationStatus,
} from './collectiveApplication.types';

const collectiveDetailInclude = {
  institution: { select: { officialName: true } },
  schoolReviewUnit: { select: { officialName: true } },
  preparer: { select: { fullName: true } },
  requirements: { include: { evidenceLinks: { where: { unlinkedAt: null }, include: { evidenceObject: true } } } },
  memberRoster: { take: 20, orderBy: { createdAt: 'asc' } },
  collectiveUnit: { include: { preparerGrants: { where: { isActive: true }, take: 1 } } },
  _count: { select: { memberRoster: true } },
} satisfies Prisma.CollectiveApplicationInclude;

function revisionDetailInclude(preparerUserId: string) {
  return {
    ...collectiveDetailInclude,
    memberRoster: { orderBy: { createdAt: 'asc' } },
    collectiveUnit: { include: { preparerGrants: { where: { isActive: true, userId: preparerUserId }, take: 1 } } },
  } satisfies Prisma.CollectiveApplicationInclude;
}

type CollectiveDetailRecord = Prisma.CollectiveApplicationGetPayload<{ include: typeof collectiveDetailInclude }>;

const collectiveCityDetailInclude = {
  ...collectiveDetailInclude,
  cityRequirementJudgments: {
    select: {
      requirementCode: true,
      judgmentStatus: true,
      reviewerNameSnapshot: true,
      reviewerUserId: true,
      reviewerNote: true,
      reviewedAt: true,
    },
  },
  finalResult: {
    select: {
      outcome: true,
      isPublished: true,
      decisionNumberSnapshot: true,
      decisionDateSnapshot: true,
      finalizedAt: true,
      publishedAt: true,
    },
  },
} satisfies Prisma.CollectiveApplicationInclude;

type CollectiveCityDetailRecord = Prisma.CollectiveApplicationGetPayload<{ include: typeof collectiveCityDetailInclude }>;

export class PrismaCollectiveApplicationRepository implements ICollectiveApplicationRepository {
  constructor(private readonly transaction?: PrismaTransactionScope) {}

  private async getPrisma(): Promise<PrismaClient> {
    if (this.transaction) return this.transaction as PrismaClient;
    const env = getEnvironment();
    if (env.BACKEND_DATABASE_MODE === 'offline') {
      throw ApiError.serviceUnavailable(
        'Cơ sở dữ liệu đang ở chế độ Offline. Thao tác hồ sơ tập thể yêu cầu kết nối PostgreSQL.',
        'DATABASE_OFFLINE'
      );
    }
    return dbManager.getClient();
  }

  public async withSchoolSupplementWrite<T>(
    id: string,
    expectedVersion: number,
    write: (repository: ICollectiveApplicationRepository) => Promise<T>,
  ): Promise<T> {
    const prisma = await this.getPrisma();
    return prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRawUnsafe(
        'SELECT version FROM "CollectiveApplication" WHERE id = $1 FOR UPDATE',
        id,
      ) as Array<{ version: number }>;
      if (rows[0]?.version !== expectedVersion) {
        throw ApiError.conflict('Hồ sơ vừa thay đổi. Vui lòng tải lại trước khi bổ sung.', 'APPLICATION_REVISION_CONFLICT');
      }
      const result = await write(new PrismaCollectiveApplicationRepository(tx));
      // Some legacy operations touch only nested requirements and roster entries.
      await tx.collectiveApplication.updateMany({
        where: { id, version: expectedVersion }, data: { version: { increment: 1 } },
      });
      return result;
    });
  }

  public async findById(id: string): Promise<CollectiveApplicationDto | null> {
    const prisma = await this.getPrisma();
    const app = await prisma.collectiveApplication.findUnique({
      where: { id },
    });
    if (!app) return null;
    return this.mapAppDto(app);
  }

  public async findByUnitAndSeason(
    collectiveUnitId: string,
    seasonId: string
  ): Promise<CollectiveApplicationDto | null> {
    const prisma = await this.getPrisma();
    const app = await prisma.collectiveApplication.findUnique({
      where: {
        seasonId_collectiveUnitId: {
          seasonId,
          collectiveUnitId,
        },
      },
    });
    if (!app) return null;
    return this.mapAppDto(app);
  }

  public async findActiveCollectiveUnit(id: string) {
    const prisma = await this.getPrisma();
    return prisma.collectiveUnit.findFirst({
      where: { id, isActive: true },
      select: { institutionId: true, officialName: true, collectiveType: true },
    });
  }

  public async getApplicationDetail(id: string): Promise<CollectiveApplicationDetailDto | null> {
    const prisma = await this.getPrisma();
    const app = await prisma.collectiveApplication.findUnique({ where: { id }, include: collectiveDetailInclude });
    return app ? this.mapDetail(app) : null;
  }

  public async getRevisionApplicationDetail(
    tx: PrismaTransactionScope,
    id: string,
    preparerUserId: string
  ): Promise<CollectiveApplicationDetailDto | null> {
    const app = await tx.collectiveApplication.findUnique({
      where: { id },
      include: revisionDetailInclude(preparerUserId),
    });
    return app ? this.mapDetail(app) : null;
  }

  public async listRevisionApplicationDetails(
    tx: PrismaTransactionScope,
    preparerUserId: string,
    allowlist: Array<{ seasonId: string; schoolReviewUnitId: string }>,
    id?: string,
  ): Promise<CollectiveApplicationDetailDto[]> {
    const rows: CollectiveDetailRecord[] = await tx.collectiveApplication.findMany({
      where: {
        id,
        preparerUserId,
        workflowStatus: { not: 'DRAFT' },
        OR: [
          { schoolReview: { path: ['submittedRevision'], not: Prisma.AnyNull } },
          ...allowlist.map((scope) => ({ ...scope, workflowStatus: 'SCHOOL_REVIEW' as const })),
        ],
      },
      include: revisionDetailInclude(preparerUserId),
      orderBy: { updatedAt: 'desc' },
    });
    return rows.map((app) => this.mapDetail(app));
  }

  public async listSchoolApplicationDetails(unitId: string, seasonId: string): Promise<CollectiveApplicationDetailDto[]> {
    const prisma = await this.getPrisma();
    const applications: CollectiveDetailRecord[] = await prisma.collectiveApplication.findMany({
      where: { schoolReviewUnitId: unitId, seasonId, schoolReview: { not: Prisma.AnyNull } },
      include: collectiveDetailInclude,
      orderBy: { updatedAt: 'desc' },
    });
    return applications.map((app) => this.mapDetail(app));
  }

  public async listCityApplicationDetails(seasonId: string, includeWaiting = false): Promise<CollectiveApplicationDetailDto[]> {
    const prisma = await this.getPrisma();
    const cityWhere = collectiveAtCityWhere();
    const applications: CollectiveCityDetailRecord[] = await prisma.collectiveApplication.findMany({
      where: includeWaiting ? {
        seasonId,
        OR: [
          cityWhere,
          { workflowStatus: 'SCHOOL_REVIEW', schoolReview: { path: ['submittedAt'], not: '' } },
        ],
      } : { ...cityWhere, seasonId },
      include: collectiveCityDetailInclude,
      orderBy: [{ submittedToCityAt: { sort: 'desc', nulls: 'last' } }, { updatedAt: 'desc' }],
    });
    const officerIds = [...new Set(applications.flatMap((app) => app.assignedCityOfficerId ? [app.assignedCityOfficerId] : []))];
    const officers: { id: string; fullName: string }[] = officerIds.length > 0
      ? await prisma.user.findMany({ where: { id: { in: officerIds } }, select: { id: true, fullName: true } })
      : [];
    const officerNames = new Map(officers.map((officer) => [officer.id, officer.fullName]));
    return applications.map((app) => ({
      ...this.mapDetail(app, officerNames.get(app.assignedCityOfficerId ?? '')),
      cityRequirementJudgments: app.cityRequirementJudgments.map((judgment) => ({
        ...judgment,
        requirementCode: judgment.requirementCode as CollectiveRequirementRecordDto['requirementCode'],
      })),
      finalResult: app.finalResult,
    }));
  }

  private mapDetail(app: CollectiveDetailRecord, assignedCityOfficerName?: string): CollectiveApplicationDetailDto {
    const activeGrant = app.collectiveUnit.preparerGrants[0];
    const totalCount = app._count.memberRoster;
    return {
      application: { ...this.mapAppDto(app), assignedCityOfficerName },
      requirements: app.requirements.map((requirement) => this.mapReqDto(requirement)),
      memberRosterPreview: {
        data: app.memberRoster.map((member) => this.mapRosterDto(member)),
        pagination: { limit: 20, hasMore: app.memberRoster.length < totalCount, totalCount },
      },
      preparerAuthorization: {
        id: activeGrant?.id || 'grant-placeholder',
        positionTitle: activeGrant?.positionTitle || 'Đại diện Ban Chấp hành',
        contactPhone: activeGrant?.contactPhone,
        isActive: activeGrant?.isActive ?? true,
      },
    };
  }

  public async createDraft(data: {
    applicationCode: string;
    seasonId: string;
    collectiveUnitId: string;
    institutionId: string;
    schoolReviewUnitId: string;
    preparerUserId: string;
    collectiveNameSnapshot: string;
    collectiveTypeSnapshot: CollectiveType;
    academicYear: string;
  }): Promise<CollectiveApplicationDto> {
    const prisma = await this.getPrisma();

    const created = await prisma.collectiveApplication.create({
      data: {
        applicationCode: data.applicationCode,
        seasonId: data.seasonId,
        collectiveUnitId: data.collectiveUnitId,
        institutionId: data.institutionId,
        schoolReviewUnitId: data.schoolReviewUnitId,
        preparerUserId: data.preparerUserId,
        collectiveNameSnapshot: data.collectiveNameSnapshot,
        collectiveTypeSnapshot: data.collectiveTypeSnapshot,
        academicYear: data.academicYear,
        workflowStatus: 'DRAFT',
        totalMembers: 0,
        participatingMembers: 0,
        recognizedMembers: 0,
        rosterRowCount: 0,
        tt01IsSchoolRecognized: false,
        tt02MeetsThreshold: false,
        tt03MeetsThreshold: false,
        tt04ViolationStatus: 'NEEDS_CLARIFICATION',
        requirements: {
          create: [
            { requirementCode: 'TT01', selfStatus: 'INCOMPLETE' },
            { requirementCode: 'TT02', selfStatus: 'INCOMPLETE' },
            { requirementCode: 'TT03', selfStatus: 'INCOMPLETE' },
            { requirementCode: 'TT04', selfStatus: 'INCOMPLETE' },
          ],
        },
      },
    });

    return this.mapAppDto(created);
  }

  public async updateApplication(
    id: string,
    data: Partial<CollectiveApplicationDto>,
    expectedVersion?: number,
    auditEvent?: CollectiveApplicationAuditEvent
  ): Promise<CollectiveApplicationDto> {
    const prisma = await this.getPrisma();
    const update = async (tx: PrismaTransactionScope) => {
      const updated = await tx.collectiveApplication.update({
        where: { id, version: expectedVersion },
        data: {
          schoolReviewUnitId: data.schoolReviewUnitId,
          schoolReview: data.schoolReview == null ? undefined : JSON.parse(JSON.stringify(data.schoolReview)) as Prisma.InputJsonValue,
          totalMembers: data.totalMembers,
          participatingMembers: data.participatingMembers,
          recognizedMembers: data.recognizedMembers,
          rosterRowCount: data.rosterRowCount,
          tt01IsSchoolRecognized: data.tt01IsSchoolRecognized,
          tt02MeetsThreshold: data.tt02MeetsThreshold,
          tt03MeetsThreshold: data.tt03MeetsThreshold,
          tt04ViolationStatus: data.tt04ViolationStatus,
          workflowStatus: data.workflowStatus,
          submittedToCityAt: data.submittedToCityAt,
          assignedCityOfficerId: data.assignedCityOfficerId,
          assignedAt: data.assignedAt,
          cityReviewStartedAt: data.cityReviewStartedAt,
          cityReviewCompletedAt: data.cityReviewCompletedAt,
          officerOverallJudgment: data.officerOverallJudgment,
          officerSummaryNote: data.officerSummaryNote,
          openSupplementCount: data.openSupplementCount,
          version: { increment: 1 },
        },
      });
      if (auditEvent) {
        await tx.auditLogEvent.create({
          data: {
            actorUserId: auditEvent.actorUserId,
            actorRole: auditEvent.actorRole,
            actorUnitId: auditEvent.actorUnitId,
            applicationId: id,
            entityType: 'COLLECTIVE_APPLICATION',
            entityId: id,
            track: 'COLLECTIVE',
            actionCode: auditEvent.action,
            requestId: `req-${Date.now()}`,
            metadata: auditEvent.metadata ?? {},
          },
        });
      }
      return this.mapAppDto(updated);
    };
    try {
      return auditEvent ? await prisma.$transaction(update) : await update(prisma);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
        if (expectedVersion === undefined || !(await prisma.collectiveApplication.findUnique({ where: { id }, select: { id: true } }))) {
          throw ApiError.notFound('hồ sơ tập thể', 'APPLICATION_NOT_FOUND');
        }
        throw ApiError.conflict(
          'Hồ sơ đã được chỉnh sửa bởi phiên làm việc khác. Vui lòng tải lại trang.',
          'VERSION_CONFLICT'
        );
      }
      throw error;
    }
  }

  public async getRequirement(
    collectiveApplicationId: string,
    requirementCode: 'TT01' | 'TT02' | 'TT03' | 'TT04'
  ): Promise<CollectiveRequirementRecordDto | null> {
    const prisma = await this.getPrisma();
    const req = await prisma.collectiveRequirementRecord.findUnique({
      where: {
        collectiveApplicationId_requirementCode: {
          collectiveApplicationId,
          requirementCode,
        },
      },
      include: {
        evidenceLinks: {
          include: { evidenceObject: true },
        },
      },
    });
    if (!req) return null;
    return this.mapReqDto(req);
  }

  public async upsertRequirement(
    collectiveApplicationId: string,
    data: Partial<CollectiveRequirementRecordDto> & { requirementCode: 'TT01' | 'TT02' | 'TT03' | 'TT04' }
  ): Promise<CollectiveRequirementRecordDto> {
    const prisma = await this.getPrisma();
    const upserted = await prisma.collectiveRequirementRecord.upsert({
      where: {
        collectiveApplicationId_requirementCode: {
          collectiveApplicationId,
          requirementCode: data.requirementCode,
        },
      },
      create: {
        collectiveApplicationId,
        requirementCode: data.requirementCode,
        selfStatus: data.selfStatus || 'DECLARED',
        tt01RecognitionStatus: data.tt01RecognitionStatus,
        tt01RecognizedCollectiveName: data.tt01RecognizedCollectiveName,
        tt01RecognizedAcademicYear: data.tt01RecognizedAcademicYear,
        tt01IssuingUnitName: data.tt01IssuingUnitName,
        tt01DecisionNumber: data.tt01DecisionNumber,
        tt01DecisionDate: data.tt01DecisionDate,
        tt02CensusDate: data.tt02CensusDate,
        tt03RecognizedAcademicYear: data.tt03RecognizedAcademicYear,
        tt03IssuingInstitutionName: data.tt03IssuingInstitutionName,
        tt03RecognitionSource: data.tt03RecognitionSource,
        tt04ViolationStatus: data.tt04ViolationStatus,
        tt04NoViolationsConfirmed: data.tt04NoViolationsConfirmed,
        tt04ConfirmingUnitName: data.tt04ConfirmingUnitName,
        tt04ConfirmationDate: data.tt04ConfirmationDate,
        tt04ConfirmationDocNumber: data.tt04ConfirmationDocNumber,
        tt04ScopeYear: data.tt04ScopeYear,
        applicantNotes: data.applicantNotes,
      },
      update: {
        selfStatus: data.selfStatus,
        tt01RecognitionStatus: data.tt01RecognitionStatus,
        tt01RecognizedCollectiveName: data.tt01RecognizedCollectiveName,
        tt01RecognizedAcademicYear: data.tt01RecognizedAcademicYear,
        tt01IssuingUnitName: data.tt01IssuingUnitName,
        tt01DecisionNumber: data.tt01DecisionNumber,
        tt01DecisionDate: data.tt01DecisionDate,
        tt02CensusDate: data.tt02CensusDate,
        tt03RecognizedAcademicYear: data.tt03RecognizedAcademicYear,
        tt03IssuingInstitutionName: data.tt03IssuingInstitutionName,
        tt03RecognitionSource: data.tt03RecognitionSource,
        tt04ViolationStatus: data.tt04ViolationStatus,
        tt04NoViolationsConfirmed: data.tt04NoViolationsConfirmed,
        tt04ConfirmingUnitName: data.tt04ConfirmingUnitName,
        tt04ConfirmationDate: data.tt04ConfirmationDate,
        tt04ConfirmationDocNumber: data.tt04ConfirmationDocNumber,
        tt04ScopeYear: data.tt04ScopeYear,
        applicantNotes: data.applicantNotes,
      },
    });

    return this.mapReqDto(upserted);
  }

  public async listRoster(
    collectiveApplicationId: string,
    options?: { page?: number; limit?: number; search?: string }
  ): Promise<PaginatedResult<CollectiveMemberRosterEntryDto>> {
    const prisma = await this.getPrisma();
    const page = options?.page ?? 1;
    const limit = Math.min(options?.limit ?? 50, 100);
    const skip = (page - 1) * limit;

    const where: any = { collectiveApplicationId };
    if (options?.search) {
      const q = options.search;
      where.OR = [
        { fullName: { contains: q, mode: 'insensitive' } },
        { studentCode: { contains: q, mode: 'insensitive' } },
      ];
    }

    const [items, total] = await Promise.all([
      prisma.collectiveMemberRosterEntry.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'asc' },
      }),
      prisma.collectiveMemberRosterEntry.count({ where }),
    ]);

    return {
      data: items.map((i: any) => this.mapRosterDto(i)),
      pagination: {
        limit,
        hasMore: skip + items.length < total,
        totalCount: total,
      },
    };
  }

  public async addRosterEntry(
    collectiveApplicationId: string,
    entry: Omit<CollectiveMemberRosterEntryDto, 'id' | 'collectiveApplicationId' | 'createdAt' | 'updatedAt'>
  ): Promise<CollectiveMemberRosterEntryDto> {
    const prisma = await this.getPrisma();
    const created = await prisma.collectiveMemberRosterEntry.create({
      data: {
        collectiveApplicationId,
        studentCode: entry.studentCode,
        fullName: entry.fullName,
        className: entry.className,
        roleInCollective: entry.roleInCollective,
        isParticipatingMovement: entry.isParticipatingMovement,
        isSchoolSv5tRecognized: entry.isSchoolSv5tRecognized,
        recognitionDecisionNumber: entry.recognitionDecisionNumber,
        recognitionAcademicYear: entry.recognitionAcademicYear,
        dataOrigin: entry.dataOrigin || 'MANUAL',
        notes: entry.notes,
      },
    });

    return this.mapRosterDto(created);
  }

  public async updateRosterEntry(
    collectiveApplicationId: string,
    entryId: string,
    entry: Partial<CollectiveMemberRosterEntryDto>
  ): Promise<CollectiveMemberRosterEntryDto> {
    const prisma = await this.getPrisma();
    const updated = await prisma.collectiveMemberRosterEntry.update({
      where: { id: entryId },
      data: {
        studentCode: entry.studentCode,
        fullName: entry.fullName,
        className: entry.className,
        roleInCollective: entry.roleInCollective,
        isParticipatingMovement: entry.isParticipatingMovement,
        isSchoolSv5tRecognized: entry.isSchoolSv5tRecognized,
        recognitionDecisionNumber: entry.recognitionDecisionNumber,
        recognitionAcademicYear: entry.recognitionAcademicYear,
        notes: entry.notes,
      },
    });

    return this.mapRosterDto(updated);
  }

  public async deleteRosterEntry(collectiveApplicationId: string, entryId: string): Promise<void> {
    const prisma = await this.getPrisma();
    await prisma.collectiveMemberRosterEntry.delete({
      where: { id: entryId },
    });
  }

  public async batchImportRoster(
    collectiveApplicationId: string,
    entries: Array<Omit<CollectiveMemberRosterEntryDto, 'id' | 'collectiveApplicationId' | 'createdAt' | 'updatedAt'>>
  ): Promise<{ importedCount: number }> {
    const prisma = await this.getPrisma();

    const importEntries = async (tx: PrismaTransactionScope) => {
      for (const e of entries) {
        await tx.collectiveMemberRosterEntry.upsert({
          where: {
            collectiveApplicationId_studentCode: {
              collectiveApplicationId,
              studentCode: e.studentCode,
            },
          },
          create: {
            collectiveApplicationId,
            studentCode: e.studentCode,
            fullName: e.fullName,
            className: e.className,
            roleInCollective: e.roleInCollective,
            isParticipatingMovement: e.isParticipatingMovement,
            isSchoolSv5tRecognized: e.isSchoolSv5tRecognized,
            recognitionDecisionNumber: e.recognitionDecisionNumber,
            recognitionAcademicYear: e.recognitionAcademicYear,
            dataOrigin: 'IMPORTED',
            notes: e.notes,
          },
          update: {
            fullName: e.fullName,
            className: e.className,
            roleInCollective: e.roleInCollective,
            isParticipatingMovement: e.isParticipatingMovement,
            isSchoolSv5tRecognized: e.isSchoolSv5tRecognized,
            recognitionDecisionNumber: e.recognitionDecisionNumber,
            recognitionAcademicYear: e.recognitionAcademicYear,
            dataOrigin: 'IMPORTED',
            notes: e.notes,
          },
        });
      }
    };
    if (this.transaction) await importEntries(this.transaction);
    else await prisma.$transaction(importEntries);

    return { importedCount: entries.length };
  }

  public async recalculateRosterMetrics(collectiveApplicationId: string): Promise<{
    rosterRowCount: number;
    participatingMembers: number;
    recognizedMembers: number;
  }> {
    const prisma = await this.getPrisma();
    const [rosterRowCount, participatingMembers, recognizedMembers] = await Promise.all([
      prisma.collectiveMemberRosterEntry.count({
        where: { collectiveApplicationId },
      }),
      prisma.collectiveMemberRosterEntry.count({
        where: { collectiveApplicationId, isParticipatingMovement: true },
      }),
      prisma.collectiveMemberRosterEntry.count({
        where: { collectiveApplicationId, isSchoolSv5tRecognized: true },
      }),
    ]);

    return {
      rosterRowCount,
      participatingMembers,
      recognizedMembers,
    };
  }

  public async checkPreparerAuthorization(
    userId: string,
    collectiveUnitId: string,
    seasonId: string
  ): Promise<{ isAuthorized: boolean; authorizationId?: string; positionTitle?: string }> {
    const prisma = await this.getPrisma();
    const grant = await prisma.collectivePreparerAuthorization.findUnique({
      where: {
        collectiveUnitId_userId_seasonId: {
          collectiveUnitId,
          userId,
          seasonId,
        },
      },
    });

    if (!grant || !grant.isActive) {
      return { isAuthorized: false };
    }

    return {
      isAuthorized: true,
      authorizationId: grant.id,
      positionTitle: grant.positionTitle,
    };
  }

  public async listCityQueue(
    filter: CollectiveQueueFilter
  ): Promise<PaginatedResult<CollectiveQueueItemDto>> {
    const prisma = await this.getPrisma();
    const page = filter.page ?? 1;
    const limit = filter.limit ?? 50;
    const skip = (page - 1) * limit;

    const where = collectiveAtCityWhere(filter.status);
    if (filter.seasonId) where.seasonId = filter.seasonId;
    if (filter.institutionId) where.institutionId = filter.institutionId;
    if (filter.assignedOfficerId) where.assignedCityOfficerId = filter.assignedOfficerId;
    if (filter.search) {
      const q = filter.search;
      where.OR = [
        { applicationCode: { contains: q, mode: 'insensitive' } },
        { collectiveNameSnapshot: { contains: q, mode: 'insensitive' } },
      ];
    }

    const [items, total] = await Promise.all([
      prisma.collectiveApplication.findMany({
        where,
        skip,
        take: limit,
        orderBy: { submittedToCityAt: 'desc' },
        include: {
          institution: true,
        },
      }),
      prisma.collectiveApplication.count({ where }),
    ]);

    return {
      data: items.map((app: any) => ({
        id: app.id,
        applicationCode: app.applicationCode,
        seasonId: app.seasonId,
        collectiveUnitId: app.collectiveUnitId,
        collectiveName: app.collectiveNameSnapshot,
        collectiveType: app.collectiveTypeSnapshot as CollectiveType,
        institutionId: app.institutionId,
        institutionName: app.institution.officialName,
        workflowStatus: app.workflowStatus as CollectiveWorkflowStatus,
        totalMembers: app.totalMembers,
        participatingMembers: app.participatingMembers,
        recognizedMembers: app.recognizedMembers,
        tt02MeetsThreshold: app.tt02MeetsThreshold,
        tt03MeetsThreshold: app.tt03MeetsThreshold,
        tt04ViolationStatus: app.tt04ViolationStatus as ViolationConfirmationStatus,
        submittedToCityAt: app.submittedToCityAt,
        assignedCityOfficerId: app.assignedCityOfficerId,
        assignedCityOfficerName: null,
        openSupplementCount: app.openSupplementCount,
        version: app.version,
      })),
      pagination: {
        limit,
        hasMore: skip + items.length < total,
        totalCount: total,
      },
    };
  }

  private mapAppDto(app: any): CollectiveApplicationDto {
    return {
      id: app.id,
      applicationCode: app.applicationCode,
      seasonId: app.seasonId,
      collectiveUnitId: app.collectiveUnitId,
      institutionId: app.institutionId,
      institutionName: app.institution?.officialName,
      schoolReviewUnitId: app.schoolReviewUnitId,
      schoolReviewUnitName: app.schoolReviewUnit?.officialName,
      preparerUserId: app.preparerUserId,
      preparerName: app.preparer?.fullName,
      collectiveNameSnapshot: app.collectiveNameSnapshot,
      collectiveTypeSnapshot: app.collectiveTypeSnapshot,
      academicYear: app.academicYear,
      workflowStatus: app.workflowStatus,
      schoolReview: app.schoolReview as ProgramSchoolReview | null,
      totalMembers: app.totalMembers,
      participatingMembers: app.participatingMembers,
      recognizedMembers: app.recognizedMembers,
      rosterRowCount: app.rosterRowCount,
      tt01IsSchoolRecognized: app.tt01IsSchoolRecognized,
      tt02MeetsThreshold: app.tt02MeetsThreshold,
      tt03MeetsThreshold: app.tt03MeetsThreshold,
      tt04ViolationStatus: app.tt04ViolationStatus,
      totalEvidenceCount: app.totalEvidenceCount,
      submittedToCityAt: app.submittedToCityAt,
      assignedCityOfficerId: app.assignedCityOfficerId,
      assignedAt: app.assignedAt,
      cityReviewStartedAt: app.cityReviewStartedAt,
      cityReviewCompletedAt: app.cityReviewCompletedAt,
      officerOverallJudgment: app.officerOverallJudgment,
      officerSummaryNote: app.officerSummaryNote,
      openSupplementCount: app.openSupplementCount,
      version: app.version,
      createdAt: app.createdAt,
      updatedAt: app.updatedAt,
    };
  }

  private mapReqDto(r: any): CollectiveRequirementRecordDto {
    return {
      id: r.id,
      collectiveApplicationId: r.collectiveApplicationId,
      requirementCode: r.requirementCode,
      selfStatus: r.selfStatus,
      tt01RecognitionStatus: r.tt01RecognitionStatus,
      tt01RecognizedCollectiveName: r.tt01RecognizedCollectiveName,
      tt01RecognizedAcademicYear: r.tt01RecognizedAcademicYear,
      tt01IssuingUnitName: r.tt01IssuingUnitName,
      tt01DecisionNumber: r.tt01DecisionNumber,
      tt01DecisionDate: r.tt01DecisionDate,
      tt02CensusDate: r.tt02CensusDate,
      tt03RecognizedAcademicYear: r.tt03RecognizedAcademicYear,
      tt03IssuingInstitutionName: r.tt03IssuingInstitutionName,
      tt03RecognitionSource: r.tt03RecognitionSource,
      tt04ViolationStatus: r.tt04ViolationStatus,
      tt04NoViolationsConfirmed: r.tt04NoViolationsConfirmed,
      tt04ConfirmingUnitName: r.tt04ConfirmingUnitName,
      tt04ConfirmationDate: r.tt04ConfirmationDate,
      tt04ConfirmationDocNumber: r.tt04ConfirmationDocNumber,
      tt04ScopeYear: r.tt04ScopeYear,
      applicantNotes: r.applicantNotes,
      evidenceCount: r.evidenceCount,
      updatedAt: r.updatedAt,
      evidenceLinks: r.evidenceLinks?.map((l: any) => ({
        id: l.id,
        evidenceObjectId: l.evidenceObjectId,
        fileName: l.evidenceObject.originalFileName,
        fileSize: Number(l.evidenceObject.sizeBytes),
        mimeType: l.evidenceObject.mimeType,
      })),
    };
  }

  private mapRosterDto(m: any): CollectiveMemberRosterEntryDto {
    return {
      id: m.id,
      collectiveApplicationId: m.collectiveApplicationId,
      studentCode: m.studentCode,
      fullName: m.fullName,
      className: m.className,
      roleInCollective: m.roleInCollective,
      isParticipatingMovement: m.isParticipatingMovement,
      isSchoolSv5tRecognized: m.isSchoolSv5tRecognized,
      recognitionDecisionNumber: m.recognitionDecisionNumber,
      recognitionAcademicYear: m.recognitionAcademicYear,
      dataOrigin: m.dataOrigin,
      notes: m.notes,
      createdAt: m.createdAt,
      updatedAt: m.updatedAt,
    };
  }
}
