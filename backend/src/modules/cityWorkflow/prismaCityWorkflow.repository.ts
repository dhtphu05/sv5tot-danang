/**
 * 5TOT ĐHĐN — Prisma City Workflow Repository Implementation (Backend V2)
 *
 * Implements authoritative queries for:
 * - City Manager Intake Queues for applications received from school review units.
 * - City Officer assignment & reassignment history logging.
 * - City Criterion Judgments (5 criteria for Individual; TT01–TT04 for Collective).
 * - Review completion to COMMITTEE_PENDING with optimistic locking.
 *
 * Respects BACKEND_DATABASE_MODE="offline" safety gate.
 */

import { randomUUID } from 'node:crypto';
import type { Prisma, PrismaClient, PrismaTransactionScope } from '@prisma/client';
import { getEnvironment } from '../../config/environment';
import { ApiError } from '../../shared/errors/apiError';
import { dbManager } from '../../shared/database/prismaClient';
import type { PaginatedResult } from '../../shared/query/pagination';
import {
  assertCompleteCollectiveEvaluation,
  type ICityWorkflowRepository,
  type CityIntakeFilter,
} from './cityWorkflow.repository';
import type {
  CityIntakeQueueItemDto,
  CityOfficerWorkloadDto,
  CityCriterionJudgmentDto,
  CollectiveCityRequirementJudgmentDto,
} from './cityWorkflow.types';
import type { ReviewJudgmentStatus } from '../schoolReviews/schoolReview.types';
import type { IndividualCriterionCode } from '../individualApplications/individualApplication.types';
import { assertIndividualDossierAtCity } from '../individualApplications/individualApplication.policy';
import { collectiveAtCityWhere } from '../collectiveApplications/collectiveApplication.repository';
import type { CollectiveApplicationDto, CollectiveWorkflowStatus } from '../collectiveApplications/collectiveApplication.types';
import { assertCollectiveAtCity, collectiveReviewCriteria } from '../schoolReviews/programSchoolReview.policy';
import { readCityApplicationCounts } from './prismaCityApplicationCounts';
import { assertSchoolCityExplanationsComplete, schoolCityExplanationsConfigured } from '../schoolCityExplanations/guards';

const noCommitteeDecision = { finalResult: null, committeeDecisions: { none: { isCurrentActive: true } } };

const editableCollectiveReviewStages: readonly CollectiveWorkflowStatus[] = [
  'CITY_UNASSIGNED',
  'CITY_ASSIGNED',
  'CITY_IN_REVIEW',
  'CITY_SUPPLEMENT_RETURNED',
];

type CollectiveCityState = Pick<
  CollectiveApplicationDto,
  'id' | 'workflowStatus' | 'schoolReview' | 'version' | 'assignedCityOfficerId' | 'cityReviewStartedAt' | 'openSupplementCount'
>;

export class PrismaCityWorkflowRepository implements ICityWorkflowRepository {
  private async getPrisma(): Promise<PrismaClient> {
    const env = getEnvironment();
    if (env.BACKEND_DATABASE_MODE === 'offline') {
      throw ApiError.serviceUnavailable(
        'Cơ sở dữ liệu đang ở chế độ Offline. Thao tác xét duyệt cấp Thành phố Đà Nẵng yêu cầu kết nối PostgreSQL.',
        'DATABASE_OFFLINE'
      );
    }
    return dbManager.getClient();
  }

  public async getApplicationCounts() {
    return readCityApplicationCounts(await this.getPrisma());
  }

  private async requireIndividualAtCity(prisma: PrismaTransactionScope, id: string) {
    const application = await prisma.individualApplication.findUnique({ where: { id } });
    if (!application) throw ApiError.notFound('Hồ sơ cá nhân', 'APPLICATION_NOT_FOUND');
    assertIndividualDossierAtCity(application);
    return application;
  }

  private async requireCollectiveAtCity(prisma: PrismaTransactionScope, id: string): Promise<CollectiveCityState> {
    const application = await prisma.collectiveApplication.findUnique({ where: { id } });
    if (!application) throw ApiError.notFound('hồ sơ tập thể', 'APPLICATION_NOT_FOUND');
    assertCollectiveAtCity(application);
    return application;
  }

  private assertCollectiveReviewEditable(stage: CollectiveWorkflowStatus): void {
    if (editableCollectiveReviewStages.includes(stage)) return;
    if (stage === 'CITY_SUPPLEMENT_REQUESTED') {
      throw ApiError.badRequest('Hồ sơ đang chờ bổ sung minh chứng.', 'OPEN_SUPPLEMENTS_PENDING');
    }
    throw ApiError.conflict('Hồ sơ tập thể đã được hoàn tất thẩm định trước đó.', 'APPLICATION_ALREADY_COMPLETED');
  }

  private async updateCollectiveStage(
    db: PrismaTransactionScope,
    current: CollectiveCityState,
    data: Prisma.CollectiveApplicationUpdateManyMutationInput
  ): Promise<void> {
    const result = await db.collectiveApplication.updateMany({
      where: {
        ...collectiveAtCityWhere(),
        id: current.id,
        workflowStatus: current.workflowStatus,
        version: current.version,
        ...(data.cityReviewCompletedAt === null && { ...noCommitteeDecision, season: { isActive: true } }),
      },
      data: { ...data, version: { increment: 1 } },
    });
    if (result.count !== 1) {
      throw ApiError.conflict('Hồ sơ đã bị thay đổi bởi phiên làm việc khác (xung đột phiên bản).', 'VERSION_CONFLICT');
    }
  }

  public async listIntakeQueue(
    filter: CityIntakeFilter
  ): Promise<PaginatedResult<CityIntakeQueueItemDto>> {
    const prisma = await this.getPrisma();
    const page = filter.page ?? 1;
    const limit = filter.limit ?? 50;

    const items: CityIntakeQueueItemDto[] = [];
    let total = 0;

    const includeIndividual = !filter.track || filter.track === 'INDIVIDUAL';
    const includeCollective = !filter.track || filter.track === 'COLLECTIVE';

    if (includeIndividual) {
      const indWhere: any = {
        currentReviewStage: { in: ['CITY_REVIEW', 'COMMITTEE_FINALIZATION', 'COMPLETED'] },
      };
      if (filter.seasonId) indWhere.seasonId = filter.seasonId;
      if (filter.institutionId) indWhere.institutionId = filter.institutionId;
      if (filter.assignedOfficerId) indWhere.assignedCityOfficerId = filter.assignedOfficerId;
      if (filter.isAssigned === true) indWhere.assignedCityOfficerId = { not: null };
      if (filter.isAssigned === false) indWhere.assignedCityOfficerId = null;

      const indApps = await prisma.individualApplication.findMany({
        where: indWhere,
        include: { institution: true },
        take: limit,
        orderBy: { schoolForwardedAt: 'desc' },
      });

      const indCount = await prisma.individualApplication.count({ where: indWhere });
      total += indCount;

      items.push(
        ...indApps.map((a: any) => ({
          id: a.id,
          applicationCode: a.applicationCode,
          track: 'INDIVIDUAL' as const,
          seasonId: a.seasonId,
          institutionId: a.institutionId,
          institutionName: a.institution.officialName,
          schoolReviewUnitId: a.schoolReviewUnitId,
          studentOrCollectiveName: a.fullNameSnapshot,
          submittedAt: a.schoolForwardedAt,
          assignedCityOfficerId: a.assignedCityOfficerId,
          assignedCityOfficerName: null,
          status: a.cityWorkflowStatus,
          openSupplementCount: a.openSupplementCount,
        }))
      );
    }

    if (includeCollective) {
      const colWhere = collectiveAtCityWhere();
      if (filter.seasonId) colWhere.seasonId = filter.seasonId;
      if (filter.institutionId) colWhere.institutionId = filter.institutionId;
      if (filter.assignedOfficerId) colWhere.assignedCityOfficerId = filter.assignedOfficerId;
      if (filter.isAssigned === true) colWhere.assignedCityOfficerId = { not: null };
      if (filter.isAssigned === false) colWhere.assignedCityOfficerId = null;

      const colApps = await prisma.collectiveApplication.findMany({
        where: colWhere,
        include: { institution: true },
        take: limit,
        orderBy: { submittedToCityAt: 'desc' },
      });

      const colCount = await prisma.collectiveApplication.count({ where: colWhere });
      total += colCount;

      items.push(
        ...colApps.map((a: any) => ({
          id: a.id,
          applicationCode: a.applicationCode,
          track: 'COLLECTIVE' as const,
          seasonId: a.seasonId,
          institutionId: a.institutionId,
          institutionName: a.institution.officialName,
          schoolReviewUnitId: a.schoolReviewUnitId,
          studentOrCollectiveName: a.collectiveNameSnapshot,
          submittedAt: a.submittedToCityAt,
          assignedCityOfficerId: a.assignedCityOfficerId,
          assignedCityOfficerName: null,
          status: a.workflowStatus,
          openSupplementCount: a.openSupplementCount,
        }))
      );
    }

    return {
      data: items.slice(0, limit),
      pagination: {
        limit,
        hasMore: items.length > limit,
        totalCount: total,
      },
    };
  }

  public async getOfficerWorkload(seasonId?: string): Promise<CityOfficerWorkloadDto[]> {
    const prisma = await this.getPrisma();
    const cityOfficers = await prisma.user.findMany({
      where: {
        roleAssignments: {
          some: { roleCode: 'CITY_OFFICER', isActive: true },
        },
      },
    });

    const result: CityOfficerWorkloadDto[] = [];

    for (const officer of cityOfficers) {
      const indWhere: any = { assignedCityOfficerId: officer.id };
      const colWhere = { ...collectiveAtCityWhere(), assignedCityOfficerId: officer.id, seasonId };
      if (seasonId) {
        indWhere.seasonId = seasonId;
        colWhere.seasonId = seasonId;
      }

      const [assignedInd, assignedCol, indInReview, colInReview, indComp, colComp] = await Promise.all([
        prisma.individualApplication.count({ where: indWhere }),
        prisma.collectiveApplication.count({ where: colWhere }),
        prisma.individualApplication.count({ where: { ...indWhere, cityWorkflowStatus: 'CITY_IN_REVIEW' } }),
        prisma.collectiveApplication.count({ where: { ...colWhere, workflowStatus: 'CITY_IN_REVIEW' } }),
        prisma.individualApplication.count({ where: { ...indWhere, cityWorkflowStatus: 'CITY_REVIEW_COMPLETED' } }),
        prisma.collectiveApplication.count({ where: { ...colWhere, workflowStatus: 'CITY_REVIEW_COMPLETED' } }),
      ]);

      result.push({
        officerUserId: officer.id,
        officerFullName: officer.fullName,
        email: officer.email,
        assignedIndividualCount: assignedInd,
        assignedCollectiveCount: assignedCol,
        inReviewCount: indInReview + colInReview,
        completedCount: indComp + colComp,
        totalActiveAssigned: assignedInd + assignedCol,
      });
    }

    return result;
  }

  public async assignIndividualApplication(data: {
    applicationId: string;
    assignedOfficerUserId: string;
    assignedOfficerName: string;
    assignedByManagerUserId: string;
    assignedByManagerName: string;
    assignmentNote?: string;
  }): Promise<void> {
    const prisma = await this.getPrisma();

    const current = await this.requireIndividualAtCity(prisma, data.applicationId);

    await prisma.$transaction([
      prisma.individualApplication.update({
        where: { id: data.applicationId },
        data: {
          assignedCityOfficerId: data.assignedOfficerUserId,
          previousCityOfficerId: current.assignedCityOfficerId,
          assignedAt: new Date(),
          cityWorkflowStatus: 'CITY_ASSIGNED',
        },
      }),
      prisma.officerAssignmentHistory.create({
        data: {
          track: 'INDIVIDUAL',
          individualApplicationId: data.applicationId,
          assignedOfficerUserId: data.assignedOfficerUserId,
          assignedOfficerName: data.assignedOfficerName,
          previousOfficerUserId: current.assignedCityOfficerId,
          assignedByManagerUserId: data.assignedByManagerUserId,
          assignedByManagerName: data.assignedByManagerName,
          isReassignment: Boolean(current.assignedCityOfficerId),
          assignmentNote: data.assignmentNote,
        },
      }),
    ]);
  }

  public async assignCollectiveApplication(data: {
    applicationId: string;
    assignedOfficerUserId: string;
    assignedOfficerName: string;
    assignedByManagerUserId: string;
    assignedByManagerName: string;
    assignmentNote?: string;
  }): Promise<void> {
    const prisma = await this.getPrisma();

    const current = await this.requireCollectiveAtCity(prisma, data.applicationId);

    await prisma.$transaction([
      prisma.collectiveApplication.update({
        where: { id: data.applicationId },
        data: {
          assignedCityOfficerId: data.assignedOfficerUserId,
          previousCityOfficerId: current.assignedCityOfficerId,
          assignedAt: new Date(),
          workflowStatus: 'CITY_ASSIGNED',
          assignmentNote: data.assignmentNote,
        },
      }),
      prisma.officerAssignmentHistory.create({
        data: {
          track: 'COLLECTIVE',
          collectiveApplicationId: data.applicationId,
          assignedOfficerUserId: data.assignedOfficerUserId,
          assignedOfficerName: data.assignedOfficerName,
          previousOfficerUserId: current.assignedCityOfficerId,
          assignedByManagerUserId: data.assignedByManagerUserId,
          assignedByManagerName: data.assignedByManagerName,
          isReassignment: Boolean(current.assignedCityOfficerId),
          assignmentNote: data.assignmentNote,
        },
      }),
    ]);
  }

  public async saveCityIndividualJudgment(data: {
    applicationId: string;
    criterionCode: IndividualCriterionCode;
    judgmentStatus: ReviewJudgmentStatus;
    reviewerUserId: string;
    reviewerNameSnapshot: string;
    reviewerNote?: string;
    flaggedEvidenceLinkIds?: string[];
  }): Promise<CityCriterionJudgmentDto> {
    const prisma = await this.getPrisma();
    await this.requireIndividualAtCity(prisma, data.applicationId);

    const upserted = await prisma.cityCriterionReviewJudgment.upsert({
      where: {
        individualApplicationId_criterionCode: {
          individualApplicationId: data.applicationId,
          criterionCode: data.criterionCode,
        },
      },
      create: {
        individualApplicationId: data.applicationId,
        criterionCode: data.criterionCode,
        judgmentStatus: data.judgmentStatus,
        reviewerUserId: data.reviewerUserId,
        reviewerNameSnapshot: data.reviewerNameSnapshot,
        reviewerNote: data.reviewerNote,
        flaggedEvidenceLinkIds: data.flaggedEvidenceLinkIds || [],
      },
      update: {
        judgmentStatus: data.judgmentStatus,
        reviewerUserId: data.reviewerUserId,
        reviewerNameSnapshot: data.reviewerNameSnapshot,
        reviewerNote: data.reviewerNote,
        flaggedEvidenceLinkIds: data.flaggedEvidenceLinkIds || [],
        revisionNumber: { increment: 1 },
        reviewedAt: new Date(),
      },
    });

    await prisma.individualApplication.update({
      where: { id: data.applicationId },
      data: {
        cityWorkflowStatus: 'CITY_IN_REVIEW',
        cityReviewStartedAt: new Date(),
      },
    });

    return {
      id: upserted.id,
      individualApplicationId: upserted.individualApplicationId,
      criterionCode: upserted.criterionCode as IndividualCriterionCode,
      judgmentStatus: upserted.judgmentStatus as ReviewJudgmentStatus,
      reviewerUserId: upserted.reviewerUserId,
      reviewerNameSnapshot: upserted.reviewerNameSnapshot,
      reviewerNote: upserted.reviewerNote,
      flaggedEvidenceLinkIds: upserted.flaggedEvidenceLinkIds,
      reviewedAt: upserted.reviewedAt,
      revisionNumber: upserted.revisionNumber,
    };
  }

  public async saveCityCollectiveJudgment(data: {
    applicationId: string;
    requirementCode: 'TT01' | 'TT02' | 'TT03' | 'TT04';
    judgmentStatus: ReviewJudgmentStatus;
    reviewerUserId: string;
    reviewerNameSnapshot: string;
    reviewerNote?: string;
  }): Promise<CollectiveCityRequirementJudgmentDto> {
    const prisma = await this.getPrisma();
    const upserted = await prisma.$transaction(async (tx) => {
      const current = await this.requireCollectiveAtCity(tx, data.applicationId);
      this.assertCollectiveReviewEditable(current.workflowStatus);
      const now = new Date();
      await this.updateCollectiveStage(tx, current, {
        workflowStatus: 'CITY_IN_REVIEW',
        cityReviewStartedAt: current.cityReviewStartedAt ?? now,
      });
      const judgmentValues = {
        judgmentStatus: data.judgmentStatus,
        reviewerUserId: data.reviewerUserId,
        reviewerNameSnapshot: data.reviewerNameSnapshot,
        reviewerNote: data.reviewerNote,
      };
      return tx.collectiveCityRequirementJudgment.upsert({
        where: {
          collectiveApplicationId_requirementCode: {
            collectiveApplicationId: data.applicationId,
            requirementCode: data.requirementCode,
          },
        },
        create: {
          ...judgmentValues,
          collectiveApplicationId: data.applicationId,
          requirementCode: data.requirementCode,
        },
        update: {
          ...judgmentValues,
          revisionNumber: { increment: 1 },
          reviewedAt: now,
        },
      });
    });

    return {
      id: upserted.id,
      collectiveApplicationId: upserted.collectiveApplicationId,
      requirementCode: upserted.requirementCode as any,
      judgmentStatus: upserted.judgmentStatus as ReviewJudgmentStatus,
      reviewerUserId: upserted.reviewerUserId,
      reviewerNameSnapshot: upserted.reviewerNameSnapshot,
      reviewerNote: upserted.reviewerNote,
      reviewedAt: upserted.reviewedAt,
      revisionNumber: upserted.revisionNumber,
    };
  }

  public async completeIndividualReview(
    applicationId: string,
    reviewerUserId: string,
    note?: string,
    expectedVersion?: number
  ): Promise<void> {
    const prisma = await this.getPrisma();
    const complete = async (tx: PrismaTransactionScope): Promise<void> => {
      await assertSchoolCityExplanationsComplete(tx, 'INDIVIDUAL', applicationId);
      const current = await this.requireIndividualAtCity(tx, applicationId);

      if (
        current.cityWorkflowStatus === 'COMMITTEE_PENDING' ||
        current.currentReviewStage === 'COMMITTEE_FINALIZATION' ||
        current.currentReviewStage === 'COMPLETED'
      ) {
        throw ApiError.conflict(
          'Hồ sơ đã được hoàn tất thẩm định và đang ở giai đoạn Hội đồng xét chọn.',
          'APPLICATION_ALREADY_COMPLETED'
        );
      }

      const validStages = ['CITY_IN_REVIEW', 'CITY_UNASSIGNED', 'CITY_ASSIGNED', 'CITY_SUPPLEMENT_RESUBMITTED'];
      if (!validStages.includes(current.cityWorkflowStatus)) {
        throw ApiError.badRequest(
          `Trạng thái hồ sơ không hợp lệ để hoàn tất thẩm định (${current.cityWorkflowStatus}).`,
          'INVALID_WORKFLOW_STATE'
        );
      }

      if (current.openSupplementCount > 0) {
        throw ApiError.badRequest(
          `Không thể hoàn tất thẩm định khi còn ${current.openSupplementCount} yêu cầu bổ sung chưa xử lý.`,
          'OPEN_SUPPLEMENTS_PENDING'
        );
      }

      if (expectedVersion !== undefined && current.version !== undefined && current.version !== expectedVersion) {
        throw ApiError.conflict(
          'Hồ sơ đã bị thay đổi bởi phiên làm việc khác (xung đột phiên bản).',
          'VERSION_CONFLICT'
        );
      }

      await tx.individualApplication.update({
        where: { id: applicationId },
        data: {
          cityWorkflowStatus: 'COMMITTEE_PENDING',
          currentReviewStage: 'COMMITTEE_FINALIZATION',
          cityReviewCompletedAt: new Date(),
          cityOfficerSummaryNote: note,
          version: { increment: 1 },
        },
      });
    };
    if (schoolCityExplanationsConfigured('INDIVIDUAL')) await prisma.$transaction(complete);
    else await complete(prisma);
  }

  public async completeCollectiveReview(
    applicationId: string,
    reviewerUserId: string,
    note?: string,
    expectedVersion?: number
  ): Promise<void> {
    const prisma = await this.getPrisma();
    await prisma.$transaction(async (tx) => {
      await assertSchoolCityExplanationsComplete(tx, 'COLLECTIVE', applicationId);
      const current = await this.requireCollectiveAtCity(tx, applicationId);
      if (current.workflowStatus !== 'CITY_REVIEW_COMPLETED') {
        this.assertCollectiveReviewEditable(current.workflowStatus);
      }

      if (current.openSupplementCount > 0) {
        throw ApiError.badRequest(
          `Không thể hoàn tất thẩm định khi còn ${current.openSupplementCount} yêu cầu bổ sung chưa xử lý.`,
          'OPEN_SUPPLEMENTS_PENDING'
        );
      }
      if (expectedVersion !== undefined && current.version !== expectedVersion) {
        throw ApiError.conflict(
          'Hồ sơ đã bị thay đổi bởi phiên làm việc khác (xung đột phiên bản).',
          'VERSION_CONFLICT'
        );
      }

      // The update locks the dossier before checking criteria, matching the judgment write order.
      await this.updateCollectiveStage(tx, current, {
        workflowStatus: 'COMMITTEE_PENDING',
        cityReviewCompletedAt: new Date(),
        officerSummaryNote: note,
      });
      const judgments: { requirementCode: string }[] = await tx.collectiveCityRequirementJudgment.findMany({
        where: {
          collectiveApplicationId: applicationId,
          requirementCode: { in: [...collectiveReviewCriteria] },
          judgmentStatus: { not: 'NOT_REVIEWED' },
        },
        select: { requirementCode: true },
      });
      assertCompleteCollectiveEvaluation(judgments.map((judgment) => judgment.requirementCode));
    });
  }

  public async reopenIndividualReview(applicationId: string, officerUserId: string, reason?: string): Promise<void> {
    const prisma = await this.getPrisma();
    const current = await this.requireIndividualAtCity(prisma, applicationId);
    if (current.currentReviewStage === 'COMPLETED' || current.cityWorkflowStatus === 'PUBLISHED') {
      throw ApiError.conflict('Không thể mở lại thẩm định hồ sơ đã được công bố quyết định công nhận.', 'ALREADY_PUBLISHED');
    }

    if (current.cityWorkflowStatus === 'FINALIZED_RECOGNIZED' || current.cityWorkflowStatus === 'FINALIZED_NOT_RECOGNIZED') {
      throw ApiError.conflict('Hồ sơ đã có kết luận từ Hội đồng xét chọn.', 'APPLICATION_ALREADY_COMPLETED');
    }
    if (current.currentReviewStage !== 'COMMITTEE_FINALIZATION' || current.cityWorkflowStatus !== 'COMMITTEE_PENDING') {
      throw ApiError.badRequest('Hồ sơ phải đang chờ Hội đồng xét chọn để thu hồi.', 'INVALID_WORKFLOW_STATE');
    }

    await prisma.$transaction(async tx => {
      const changed = await tx.individualApplication.updateMany({
        where: {
          id: applicationId, version: current.version, currentReviewStage: 'COMMITTEE_FINALIZATION',
          cityWorkflowStatus: 'COMMITTEE_PENDING', ...noCommitteeDecision,
        },
        data: {
          cityWorkflowStatus: 'CITY_IN_REVIEW',
          currentReviewStage: 'CITY_REVIEW',
          cityReviewCompletedAt: null,
          version: { increment: 1 },
        },
      });
      if (changed.count !== 1) {
        throw ApiError.conflict('Hồ sơ đã thay đổi. Vui lòng tải lại trước khi thu hồi.', 'VERSION_CONFLICT');
      }

      // Only the portal recall can reopen its saved staff and student views atomically.
      const [{ hasPortal }] = await tx.$queryRaw`SELECT to_regclass('portal_persistent_records') IS NOT NULL AS "hasPortal"`;
      if (hasPortal) {
        const records = await tx.$queryRaw`SELECT 1 FROM portal_persistent_records
          WHERE record_key = ${current.applicationCode} AND collection IN ('student_application', 'staff_record') LIMIT 1`;
        if (records.length) {
          throw ApiError.conflict('Vui lòng thu hồi tại màn hình thẩm định hồ sơ cá nhân.', 'PORTAL_RECALL_REQUIRED');
        }
      }
    });
  }

  public async reopenCollectiveReview(applicationId: string, officerUserId: string, reason?: string, expectedVersion?: number, actorRole?: string): Promise<void> {
    const prisma = await this.getPrisma();
    const current = await this.requireCollectiveAtCity(prisma, applicationId);
    if (current.workflowStatus === 'PUBLISHED') {
      throw ApiError.conflict('Không thể mở lại thẩm định hồ sơ tập thể đã được công bố quyết định công nhận.', 'ALREADY_PUBLISHED');
    }

    if (current.workflowStatus === 'FINALIZED_RECOGNIZED' || current.workflowStatus === 'FINALIZED_NOT_RECOGNIZED') {
      throw ApiError.conflict('Hồ sơ đã có kết luận từ Hội đồng xét chọn.', 'APPLICATION_ALREADY_COMPLETED');
    }
    if (current.workflowStatus !== 'CITY_REVIEW_COMPLETED' && current.workflowStatus !== 'COMMITTEE_PENDING') {
      throw ApiError.badRequest('Hồ sơ cần hoàn tất thẩm định trước khi mở lại.', 'INVALID_WORKFLOW_STATE');
    }

    if (actorRole !== 'CITY_OFFICER' && !(actorRole === 'CITY_MANAGER' && current.workflowStatus === 'CITY_REVIEW_COMPLETED')) {
      throw ApiError.forbidden();
    }
    if (!reason?.trim()) throw ApiError.badRequest('Vui lòng nhập lý do thu hồi.', 'REASON_REQUIRED');
    if (expectedVersion !== current.version) {
      throw ApiError.conflict('Hồ sơ đã thay đổi. Vui lòng tải lại trước khi thu hồi.', 'VERSION_CONFLICT');
    }

    await prisma.$transaction(async tx => {
      const officer = await tx.userRoleAssignment.findFirst({
        where: { userId: officerUserId, roleCode: actorRole, isActive: true, revokedAt: null, user: { status: 'ACTIVE' } },
        select: { userId: true },
      });
      if (!officer) throw ApiError.forbidden();
      await this.updateCollectiveStage(tx, current, {
        workflowStatus: 'CITY_IN_REVIEW',
        cityReviewCompletedAt: null,
      });
      await tx.auditLogEvent.create({ data: {
        requestId: randomUUID(), actorUserId: officerUserId, actorRole, track: 'COLLECTIVE',
        applicationId, entityId: applicationId, entityType: 'CollectiveApplication', actionCode: 'RECALL_PROGRAM_CITY_REVIEW',
        previousState: { status: current.workflowStatus, version: current.version },
        nextState: { status: 'CITY_IN_REVIEW', version: current.version + 1 },
        metadata: { reason: reason.trim(), track: 'COLLECTIVE' },
      } });
    });
  }

  public async getIndividualJudgments(applicationId: string): Promise<CityCriterionJudgmentDto[]> {
    const prisma = await this.getPrisma();
    await this.requireIndividualAtCity(prisma, applicationId);
    const list = await prisma.cityCriterionReviewJudgment.findMany({
      where: { individualApplicationId: applicationId },
    });
    return list.map((j: any) => ({
      id: j.id,
      individualApplicationId: j.individualApplicationId,
      criterionCode: j.criterionCode as IndividualCriterionCode,
      judgmentStatus: j.judgmentStatus as ReviewJudgmentStatus,
      reviewerUserId: j.reviewerUserId,
      reviewerNameSnapshot: j.reviewerNameSnapshot,
      reviewerNote: j.reviewerNote,
      flaggedEvidenceLinkIds: j.flaggedEvidenceLinkIds,
      reviewedAt: j.reviewedAt,
      revisionNumber: j.revisionNumber,
    }));
  }

  public async getCollectiveJudgments(applicationId: string): Promise<CollectiveCityRequirementJudgmentDto[]> {
    const prisma = await this.getPrisma();
    await this.requireCollectiveAtCity(prisma, applicationId);
    const list = await prisma.collectiveCityRequirementJudgment.findMany({
      where: { collectiveApplicationId: applicationId },
    });
    return list.map((j: any) => ({
      id: j.id,
      collectiveApplicationId: j.collectiveApplicationId,
      requirementCode: j.requirementCode as any,
      judgmentStatus: j.judgmentStatus as ReviewJudgmentStatus,
      reviewerUserId: j.reviewerUserId,
      reviewerNameSnapshot: j.reviewerNameSnapshot,
      reviewerNote: j.reviewerNote,
      reviewedAt: j.reviewedAt,
      revisionNumber: j.revisionNumber,
    }));
  }
}
