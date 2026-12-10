/**
 * 5TOT ĐHĐN — Collective Application Domain Service (Backend V2)
 *
 * Implements authoritative business invariants:
 * - Preparer authorization scope validation.
 * - Shared Denominator: TT02 and TT03 share the exact same `totalMembers` (> 0 on submission).
 * - TT02 100% Exact Requirement: `totalMembers > 0 && participatingMembers === totalMembers`.
 * - TT03 >= 20% Exact Integer Arithmetic: `totalMembers > 0 && recognizedMembers * 100 >= totalMembers * 20`.
 * - TT01 School Prerequisite Verification.
 * - TT04 Non-violation status checking.
 */

import type { ICollectiveApplicationRepository } from './collectiveApplication.repository';
import type { AuthenticatedActor } from '../authorization/authorization.types';
import type {
  CollectiveApplicationDto,
  CollectiveApplicationDetailDto,
  CollectiveRequirementRecordDto,
  CollectiveMemberRosterEntryDto,
  ViolationConfirmationStatus,
} from './collectiveApplication.types';
import type { SeasonService } from '../seasons/season.service';
import type { SchoolReviewUnitService } from '../schoolReviewUnits/schoolReviewUnit.service';
import {
  applyProgramSchoolReviewAction,
  assertCollectiveAtCity,
  assertProgramSchoolReviewOpen,
  collectiveReviewCriteria,
  createProgramSchoolReview,
  isProgramSchoolReviewAwaitingTransfer,
  type ProgramSchoolReviewAction,
} from '../schoolReviews/programSchoolReview.policy';
import { ApiError } from '../../shared/errors/apiError';
import type { PaginatedResult } from '../../shared/query/pagination';
import { canUseApplicationRevision } from '../applicationRevisions/revisionPolicy';

function isCollectiveAwaitingCityTransfer(app: CollectiveApplicationDto): boolean {
  return app.workflowStatus === 'SCHOOL_REVIEW' && isProgramSchoolReviewAwaitingTransfer(app.schoolReview);
}

function projectCollectiveForCityRead(actor: AuthenticatedActor, detail: CollectiveApplicationDetailDto): CollectiveApplicationDetailDto {
  if (actor.activeRole === 'CITY_OFFICER' && isCollectiveAwaitingCityTransfer(detail.application)) {
    return { ...detail, application: { ...detail.application, cityReviewReadOnly: true } };
  }
  return detail;
}

export class CollectiveApplicationService {
  constructor(
    private readonly repo: ICollectiveApplicationRepository,
    private readonly seasonService: SeasonService,
    private readonly unitService: SchoolReviewUnitService
  ) {}

  public async startOrResumeDraft(
    actor: AuthenticatedActor,
    input: { collectiveUnitId: string; seasonId?: string; academicYear?: string }
  ): Promise<CollectiveApplicationDto> {
    const activeSeason = input.seasonId
      ? await this.seasonService.getSeasonById(input.seasonId)
      : await this.seasonService.getActiveSeason();

    const seasonId = activeSeason.id;

    // Verify Preparer Authorization
    const authCheck = await this.repo.checkPreparerAuthorization(
      actor.userId,
      input.collectiveUnitId,
      seasonId
    );

    if (!authCheck.isAuthorized && actor.activeRole !== 'ADMIN') {
      throw ApiError.forbidden(
        'Bạn không có quyền đại diện kê khai hồ sơ cho Chi hội/Tập thể này trong năm học hiện tại.',
        'COLLECTIVE_PREPARER_UNAUTHORIZED'
      );
    }

    const existing = await this.repo.findByUnitAndSeason(input.collectiveUnitId, seasonId);
    if (existing) {
      this.assertOwner(actor, existing);
      return existing;
    }

    const collectiveUnit = await this.repo.findActiveCollectiveUnit(input.collectiveUnitId);
    if (!collectiveUnit) {
      throw ApiError.notFound('tập thể đang hoạt động', 'COLLECTIVE_UNIT_NOT_FOUND');
    }
    const schoolReviewUnitId = await this.resolveReviewUnitId(collectiveUnit.institutionId);

    // Generate canonical code e.g. TT-2026-XXXXX
    const randomSuffix = Math.floor(1000 + Math.random() * 9000);
    const code = `TT-2026-${randomSuffix}`;

    return this.repo.createDraft({
      applicationCode: code,
      seasonId,
      collectiveUnitId: input.collectiveUnitId,
      institutionId: collectiveUnit.institutionId,
      schoolReviewUnitId,
      preparerUserId: actor.userId,
      collectiveNameSnapshot: collectiveUnit.officialName,
      collectiveTypeSnapshot: collectiveUnit.collectiveType,
      academicYear: input.academicYear || activeSeason.code,
    });
  }

  public async getApplicationDetail(
    actor: AuthenticatedActor,
    id: string
  ): Promise<CollectiveApplicationDetailDto> {
    const detail = await this.repo.getApplicationDetail(id);
    if (!detail) {
      throw ApiError.notFound('Không tìm thấy hồ sơ tập thể.', 'APPLICATION_NOT_FOUND');
    }

    this.assertAccessScope(actor, detail.application);
    return projectCollectiveForCityRead(actor, detail);
  }

  public async updateTotalMembers(
    actor: AuthenticatedActor,
    id: string,
    totalMembers: number,
    expectedVersion?: number,
    expectedSubmittedRevision?: unknown,
  ): Promise<CollectiveApplicationDto> {
    const app = await this.repo.findById(id);
    if (!app) {
      throw ApiError.notFound('Không tìm thấy hồ sơ tập thể.', 'APPLICATION_NOT_FOUND');
    }

    const { tt02Meets, tt03Meets } = this.calculateThresholds(
      totalMembers,
      app.participatingMembers,
      app.recognizedMembers
    );

    return this.writePreparerMutation(actor, app, expectedSubmittedRevision, (repo) => repo.updateApplication(
      id,
      {
        totalMembers,
        tt02MeetsThreshold: tt02Meets,
        tt03MeetsThreshold: tt03Meets,
      },
      expectedVersion ?? app.version
    ));
  }

  public async saveTT01(
    actor: AuthenticatedActor,
    id: string,
    data: {
      tt01RecognitionStatus: 'RECOGNIZED' | 'NOT_RECOGNIZED' | 'CLARIFYING';
      tt01RecognizedCollectiveName: string;
      tt01RecognizedAcademicYear: string;
      tt01IssuingUnitName: string;
      tt01DecisionNumber: string;
      tt01DecisionDate: string;
      applicantNotes?: string;
    },
    expectedSubmittedRevision?: unknown,
  ): Promise<CollectiveRequirementRecordDto> {
    const app = await this.repo.findById(id);
    if (!app) throw ApiError.notFound('Không tìm thấy hồ sơ tập thể.');
    return this.writePreparerMutation(actor, app, expectedSubmittedRevision, async (repo) => {
      const requirement = await repo.upsertRequirement(id, {
        requirementCode: 'TT01',
        selfStatus: data.tt01RecognitionStatus === 'RECOGNIZED' ? 'READY' : 'DECLARED',
        tt01RecognitionStatus: data.tt01RecognitionStatus,
        tt01RecognizedCollectiveName: data.tt01RecognizedCollectiveName,
        tt01RecognizedAcademicYear: data.tt01RecognizedAcademicYear,
        tt01IssuingUnitName: data.tt01IssuingUnitName,
        tt01DecisionNumber: data.tt01DecisionNumber,
        tt01DecisionDate: new Date(data.tt01DecisionDate),
        applicantNotes: data.applicantNotes,
      });
      await repo.updateApplication(id, { tt01IsSchoolRecognized: data.tt01RecognitionStatus === 'RECOGNIZED' });
      return requirement;
    });
  }

  public async saveTT02(
    actor: AuthenticatedActor,
    id: string,
    data: { tt02CensusDate?: string; applicantNotes?: string },
    expectedSubmittedRevision?: unknown,
  ): Promise<CollectiveRequirementRecordDto> {
    const app = await this.repo.findById(id);
    if (!app) throw ApiError.notFound('Không tìm thấy hồ sơ tập thể.');
    return this.writePreparerMutation(actor, app, expectedSubmittedRevision, (repo) => repo.upsertRequirement(id, {
      requirementCode: 'TT02',
      selfStatus: app.tt02MeetsThreshold ? 'READY' : 'DECLARED',
      tt02CensusDate: data.tt02CensusDate ? new Date(data.tt02CensusDate) : undefined,
      applicantNotes: data.applicantNotes,
    }));
  }

  public async saveTT03(
    actor: AuthenticatedActor,
    id: string,
    data: {
      tt03RecognizedAcademicYear: string;
      tt03IssuingInstitutionName: string;
      tt03RecognitionSource?: string;
      applicantNotes?: string;
    },
    expectedSubmittedRevision?: unknown,
  ): Promise<CollectiveRequirementRecordDto> {
    const app = await this.repo.findById(id);
    if (!app) throw ApiError.notFound('Không tìm thấy hồ sơ tập thể.');
    return this.writePreparerMutation(actor, app, expectedSubmittedRevision, (repo) => repo.upsertRequirement(id, {
      requirementCode: 'TT03',
      selfStatus: app.tt03MeetsThreshold ? 'READY' : 'DECLARED',
      tt03RecognizedAcademicYear: data.tt03RecognizedAcademicYear,
      tt03IssuingInstitutionName: data.tt03IssuingInstitutionName,
      tt03RecognitionSource: data.tt03RecognitionSource,
      applicantNotes: data.applicantNotes,
    }));
  }

  public async saveTT04(
    actor: AuthenticatedActor,
    id: string,
    data: {
      tt04ViolationStatus: ViolationConfirmationStatus;
      tt04NoViolationsConfirmed: boolean;
      tt04ConfirmingUnitName: string;
      tt04ConfirmationDate: string;
      tt04ConfirmationDocNumber?: string;
      tt04ScopeYear: string;
      applicantNotes?: string;
    },
    expectedSubmittedRevision?: unknown,
  ): Promise<CollectiveRequirementRecordDto> {
    const app = await this.repo.findById(id);
    if (!app) throw ApiError.notFound('Không tìm thấy hồ sơ tập thể.');
    return this.writePreparerMutation(actor, app, expectedSubmittedRevision, async (repo) => {
      const requirement = await repo.upsertRequirement(id, {
        requirementCode: 'TT04',
        selfStatus: data.tt04ViolationStatus === 'NO_VIOLATIONS' ? 'READY' : 'DECLARED',
        tt04ViolationStatus: data.tt04ViolationStatus,
        tt04NoViolationsConfirmed: data.tt04NoViolationsConfirmed,
        tt04ConfirmingUnitName: data.tt04ConfirmingUnitName,
        tt04ConfirmationDate: new Date(data.tt04ConfirmationDate),
        tt04ConfirmationDocNumber: data.tt04ConfirmationDocNumber,
        tt04ScopeYear: data.tt04ScopeYear,
        applicantNotes: data.applicantNotes,
      });
      await repo.updateApplication(id, { tt04ViolationStatus: data.tt04ViolationStatus });
      return requirement;
    });
  }

  public async addRosterEntry(
    actor: AuthenticatedActor,
    id: string,
    entry: Omit<CollectiveMemberRosterEntryDto, 'id' | 'collectiveApplicationId' | 'createdAt' | 'updatedAt'>,
    expectedSubmittedRevision?: unknown,
  ): Promise<CollectiveMemberRosterEntryDto> {
    const app = await this.repo.findById(id);
    if (!app) throw ApiError.notFound('Không tìm thấy hồ sơ tập thể.');
    return this.writePreparerMutation(actor, app, expectedSubmittedRevision, async (repo) => {
      const created = await repo.addRosterEntry(id, entry);
      await this.syncRosterMetrics(id, repo);
      return created;
    });
  }

  public async updateRosterEntry(
    actor: AuthenticatedActor,
    id: string,
    entryId: string,
    entry: Partial<CollectiveMemberRosterEntryDto>,
    expectedSubmittedRevision?: unknown,
  ): Promise<CollectiveMemberRosterEntryDto> {
    const app = await this.repo.findById(id);
    if (!app) throw ApiError.notFound('Không tìm thấy hồ sơ tập thể.');
    return this.writePreparerMutation(actor, app, expectedSubmittedRevision, async (repo) => {
      const updated = await repo.updateRosterEntry(id, entryId, entry);
      await this.syncRosterMetrics(id, repo);
      return updated;
    });
  }

  public async deleteRosterEntry(
    actor: AuthenticatedActor,
    id: string,
    entryId: string,
    expectedSubmittedRevision?: unknown,
  ): Promise<void> {
    const app = await this.repo.findById(id);
    if (!app) throw ApiError.notFound('Không tìm thấy hồ sơ tập thể.');
    await this.writePreparerMutation(actor, app, expectedSubmittedRevision, async (repo) => {
      await repo.deleteRosterEntry(id, entryId);
      await this.syncRosterMetrics(id, repo);
    });
  }

  public async batchImportRoster(
    actor: AuthenticatedActor,
    id: string,
    entries: Array<Omit<CollectiveMemberRosterEntryDto, 'id' | 'collectiveApplicationId' | 'createdAt' | 'updatedAt'>>,
    expectedSubmittedRevision?: unknown,
  ): Promise<{ importedCount: number }> {
    const app = await this.repo.findById(id);
    if (!app) throw ApiError.notFound('Không tìm thấy hồ sơ tập thể.');
    return this.writePreparerMutation(actor, app, expectedSubmittedRevision, async (repo) => {
      const result = await repo.batchImportRoster(id, entries);
      await this.syncRosterMetrics(id, repo);
      return result;
    });
  }

  public async listRoster(
    actor: AuthenticatedActor,
    id: string,
    options?: { page?: number; limit?: number; search?: string }
  ): Promise<PaginatedResult<CollectiveMemberRosterEntryDto>> {
    const app = await this.repo.findById(id);
    if (!app) throw ApiError.notFound('Không tìm thấy hồ sơ tập thể.');
    this.assertAccessScope(actor, app);

    return this.repo.listRoster(id, options);
  }

  public async listSchoolApplications(actor: AuthenticatedActor, seasonId?: string): Promise<CollectiveApplicationDetailDto[]> {
    if (actor.activeRole !== 'SCHOOL_OFFICER' || !actor.schoolReviewUnitId) {
      throw ApiError.forbidden('Cần tài khoản cán bộ đã được phân quyền tại đơn vị sơ tuyển.');
    }
    const season = seasonId
      ? await this.seasonService.getSeasonById(seasonId)
      : await this.seasonService.getActiveSeason();
    return this.repo.listSchoolApplicationDetails(actor.schoolReviewUnitId, season.id);
  }

  public async listCityApplications(
    actor: AuthenticatedActor,
    seasonId?: string,
    includeWaiting = false
  ): Promise<CollectiveApplicationDetailDto[]> {
    if (!['CITY_MANAGER', 'CITY_OFFICER', 'CITY_COMMITTEE', 'ADMIN'].includes(actor.activeRole)) {
      throw ApiError.forbidden('Cần tài khoản cấp Thành phố để xem danh sách hồ sơ tập thể đã tiếp nhận.');
    }
    const season = seasonId
      ? await this.seasonService.getSeasonById(seasonId)
      : await this.seasonService.getActiveSeason();
    const showWaiting = includeWaiting && actor.activeRole === 'CITY_OFFICER';
    const details = await this.repo.listCityApplicationDetails(season.id, showWaiting);
    return details.filter(({ application }) =>
      application.workflowStatus !== 'SCHOOL_REVIEW' || (showWaiting && isCollectiveAwaitingCityTransfer(application))
    ).map((detail) => projectCollectiveForCityRead(actor, detail));
  }

  public async assertEvidenceAccess(actor: AuthenticatedActor, id: string, editable = false): Promise<void> {
    const app = await this.findApplication(id);
    if (editable) {
      if (app.workflowStatus === 'CITY_SUPPLEMENT_REQUESTED') {
        this.assertOwner(actor, app);
        assertCollectiveAtCity(app);
        return;
      }
      await this.assertPreparerMutationAllowed(actor, app);
    } else {
      this.assertAccessScope(actor, app);
    }
  }

  public async submitToCity(): Promise<never> {
    throw ApiError.badRequest('Nộp hồ sơ về đơn vị sơ tuyển trước khi chuyển lên Thành phố.', 'SCHOOL_REVIEW_REQUIRED');
  }

  public async submitToSchool(
    actor: AuthenticatedActor,
    id: string,
    expectedVersion?: number
  ): Promise<CollectiveApplicationDto> {
    const app = await this.findApplication(id);
    this.assertOwner(actor, app);
    if (app.workflowStatus !== 'DRAFT') {
      throw ApiError.conflict('Hồ sơ đã được nộp hoặc đang trong quá trình xét duyệt.', 'INVALID_WORKFLOW_STATE');
    }
    if (app.totalMembers <= 0) {
      throw ApiError.badRequest(
        'Tổng số thành viên tập thể phải lớn hơn 0 trước khi nộp hồ sơ.',
        'TOTAL_MEMBERS_REQUIRED'
      );
    }

    const season = await this.seasonService.getSeasonById(app.seasonId);
    const unitId = await this.resolveReviewUnitId(app.institutionId);
    const now = new Date();
    this.seasonService.assertCollectiveSubmissionOpen(season, now);

    return this.repo.updateApplication(
      id,
      {
        workflowStatus: 'SCHOOL_REVIEW',
        schoolReviewUnitId: unitId,
        schoolReview: createProgramSchoolReview({ seasonId: season.id, unitId, now }),
      },
      expectedVersion ?? app.version,
      {
        actorUserId: actor.userId,
        actorRole: actor.activeRole,
        actorUnitId: unitId,
        action: 'SUBMIT_COLLECTIVE_TO_SCHOOL',
        metadata: { applicationCode: app.applicationCode, seasonId: app.seasonId, institutionId: app.institutionId },
      }
    );
  }

  public async updateSchoolReview(
    actor: AuthenticatedActor,
    id: string,
    action: ProgramSchoolReviewAction
  ): Promise<CollectiveApplicationDto> {
    const app = await this.findApplication(id);
    if (app.workflowStatus !== 'SCHOOL_REVIEW' || app.schoolReview?.seasonId !== app.seasonId) {
      throw ApiError.conflict('Hồ sơ hiện không ở bước sơ tuyển cấp đơn vị.', 'INVALID_WORKFLOW_STATE');
    }
    if (action.action === 'resubmit') {
      this.assertOwner(actor, app);
    } else {
      if (actor.activeRole !== 'SCHOOL_OFFICER') {
        throw ApiError.forbidden('Chỉ cán bộ đơn vị mới có quyền sơ tuyển hồ sơ này.');
      }
      this.unitService.enforceSchoolOfficerScope(actor.schoolReviewUnitId, app.schoolReview.unitId);
    }

    const season = await this.seasonService.getSeasonById(app.seasonId);
    const now = new Date();
    assertProgramSchoolReviewOpen(season, now);
    const review = applyProgramSchoolReviewAction(app.schoolReview, action, collectiveReviewCriteria, now);
    return this.repo.updateApplication(id, { schoolReview: review }, app.version, {
      actorUserId: actor.userId,
      actorRole: actor.activeRole,
      actorUnitId: review.unitId,
      action: 'COLLECTIVE_SCHOOL_REVIEW',
      metadata: { ...action, seasonId: app.seasonId, institutionId: app.institutionId, status: review.status, revision: review.version },
    });
  }

  private async findApplication(id: string): Promise<CollectiveApplicationDto> {
    const app = await this.repo.findById(id);
    if (!app) throw ApiError.notFound('hồ sơ tập thể', 'APPLICATION_NOT_FOUND');
    return app;
  }

  private async resolveReviewUnitId(institutionId: string): Promise<string> {
    const resolution = await this.unitService.resolveUnitForInstitution(institutionId, 'COLLECTIVE');
    if (!resolution.resolved || !resolution.unit) {
      throw ApiError.badRequest(
        resolution.errorMessage ?? 'Chưa xác định được đơn vị sơ tuyển của trường ghi trên hồ sơ.',
        'SCHOOL_REVIEW_UNIT_NOT_CONFIGURED'
      );
    }
    return resolution.unit.id;
  }

  private async syncRosterMetrics(id: string, repo: ICollectiveApplicationRepository): Promise<void> {
    const app = await repo.findById(id);
    if (!app) return;

    const metrics = await repo.recalculateRosterMetrics(id);
    const { tt02Meets, tt03Meets } = this.calculateThresholds(
      app.totalMembers,
      metrics.participatingMembers,
      metrics.recognizedMembers
    );

    await repo.updateApplication(id, {
      rosterRowCount: metrics.rosterRowCount,
      participatingMembers: metrics.participatingMembers,
      recognizedMembers: metrics.recognizedMembers,
      tt02MeetsThreshold: tt02Meets,
      tt03MeetsThreshold: tt03Meets,
    });
  }

  public calculateThresholds(
    totalMembers: number,
    participatingMembers: number,
    recognizedMembers: number
  ): { tt02Meets: boolean; tt03Meets: boolean } {
    if (totalMembers <= 0) {
      return { tt02Meets: false, tt03Meets: false };
    }

    // Invariant 2 (TT02 = 100%): participatingMembers === totalMembers
    const tt02Meets = participatingMembers === totalMembers;

    // Invariant 3 (TT03 >= 20%): recognizedMembers * 100 >= totalMembers * 20 (integer arithmetic)
    const tt03Meets = recognizedMembers * 100 >= totalMembers * 20;

    return { tt02Meets, tt03Meets };
  }

  private assertOwner(actor: AuthenticatedActor, app: CollectiveApplicationDto): void {
    if (actor.activeRole !== 'ADMIN' && (actor.activeRole !== 'COLLECTIVE_PREPARER' || app.preparerUserId !== actor.userId)) {
      throw ApiError.forbidden('Chỉ người đại diện lập hồ sơ mới có quyền chỉnh sửa hồ sơ này.');
    }
  }

  private async assertPreparerMutationAllowed(actor: AuthenticatedActor, app: CollectiveApplicationDto): Promise<void> {
    this.assertOwner(actor, app);
    const season = await this.seasonService.getSeasonById(app.seasonId);
    if (app.workflowStatus === 'DRAFT' && season.isActive) return;
    if (app.workflowStatus !== 'SCHOOL_REVIEW' || app.schoolReview?.status !== 'supplement_requested') {
      throw ApiError.badRequest('Hồ sơ tập thể đã được nộp hoặc đã đóng chỉnh sửa.');
    }
    assertProgramSchoolReviewOpen(season);
  }

  private async writePreparerMutation<T>(
    actor: AuthenticatedActor,
    app: CollectiveApplicationDto,
    expectedSubmittedRevision: unknown,
    write: (repo: ICollectiveApplicationRepository) => Promise<T>,
  ): Promise<T> {
    await this.assertPreparerMutationAllowed(actor, app);
    if (app.workflowStatus !== 'SCHOOL_REVIEW') return write(this.repo);
    const review = app.schoolReview;
    const revisedByUnit = Boolean(review?.lastUnitAmendment);
    const supplied = typeof expectedSubmittedRevision === 'string' && /^[1-9]\d*$/.test(expectedSubmittedRevision)
      ? Number(expectedSubmittedRevision) : expectedSubmittedRevision;
    if (revisedByUnit && supplied !== (review?.submittedRevision ?? 1)) {
      throw ApiError.conflict('Hồ sơ vừa được đơn vị bổ sung. Vui lòng tải lại trước khi tiếp tục.', 'APPLICATION_REVISION_CONFLICT');
    }
    const inPilot = canUseApplicationRevision(process.env.UNIT_AMENDMENTS_ALLOWLIST, {
      track: 'collective', seasonId: app.seasonId, unitId: app.schoolReviewUnitId,
    });
    if ((revisedByUnit || inPilot) && this.repo.withSchoolSupplementWrite) {
      return this.repo.withSchoolSupplementWrite(app.id, app.version, write);
    }
    return write(this.repo);
  }

  private assertAccessScope(actor: AuthenticatedActor, app: CollectiveApplicationDto): void {
    if (actor.activeRole === 'ADMIN' || (actor.activeRole === 'COLLECTIVE_PREPARER' && app.preparerUserId === actor.userId)) return;
    if (
      actor.activeRole === 'SCHOOL_OFFICER' &&
      app.schoolReview &&
      actor.schoolReviewUnitId === app.schoolReview.unitId
    ) {
      return;
    }
    if (actor.activeRole === 'CITY_OFFICER' && isCollectiveAwaitingCityTransfer(app)) return;
    if (actor.activeRole === 'CITY_MANAGER' || actor.activeRole === 'CITY_COMMITTEE' || actor.activeRole === 'CITY_OFFICER') {
      assertCollectiveAtCity(app);
      return;
    }
    throw ApiError.forbidden('Bạn không có quyền truy cập hồ sơ tập thể này.');
  }
}
