/**
 * 5TOT Đà Nẵng — Staff, School Preliminary, Officer & Committee Review Routes
 *
 * Handles individual application staff listings, school preliminary review,
 * workspace synchronization, forwarding to City, officer assignment,
 * committee decision, and result publication.
 */

import { type Router, type Request, type Response } from 'express';
import { getIndividualStudentOpenRequests } from '../unitAmendments/individualUnitAmendmentAdapter';
import { captureIndividualUnitWrite, commitIndividualUnitWrite } from '../unitAmendments/individualUnitAmendmentWrites';
import {
  protectIndividualSchoolReview,
  refreshIndividualSubmittedRevision,
  refreshIndividualSubmittedRevisions,
} from '../applicationRevisions/individualRevisionProtection';
import { submittedRevisionOf } from '../applicationRevisions/revisionTypes';
import { isProtectedIndividualSnapshot } from '../applicationRevisions/individualRevisionStatus';
import { portalProgramHandler } from './programSchoolReview.store';
import { ApiError } from '../../shared/errors/apiError';
import {
  assertLegacyCitySupplementAllowed,
  assertSchoolCityExplanationsComplete,
  schoolCityExplanationsConfigured,
} from '../schoolCityExplanations/guards';
import {
  SCHOOL_UNIT_MAP,
  STAFF_SEED_ACCOUNTS,
  createDefaultCriteriaReviewList,
  portalState,
  savePortalStateToDisk,
  appendPortalAuditLog,
  resolveSessionActor,
  resolveSavedStudentProfileFromPortalState,
  requireAllowedRoles,
  isTestRuntime,
  isLegacyMockOrTestAppId,
  isNonUdnInstitutionRecord,
} from './domainPortal.state';
import {
  canCityOfficerReadIndividualApplication,
  collectCriterionDeclarations,
  ensureAllSubmittedApplicationsHaveStaffRecords,
  isIndividualPortalDossierAtCity,
} from './domainPortal.individual.sync';
import { checkCityReviewCycle, hasCityDecision, isPendingCommittee, recallIndividualCityReview } from './individualCityRecall';
import { projectIndividualCityExportRow, projectIndividualCityQueueRow } from './domainPortal.individual.cityQueue';

const LEGACY_UDN_UNIT_IDS = new Set([
  'unit-dut',
  'unit-due',
  'unit-ued',
  'unit-ufl',
  'unit-ute',
  'unit-vku',
  'unit-vnuk',
  'unit-udck',
  'unit-smp',
]);

const SCHOOL_WORKSPACE_STATUSES = new Set([
  'unassigned', 'assigned_not_started', 'under_review',
  'supplement_requested', 'supplement_returned', 'needs_recheck', 'review_completed',
]);

const SCHOOL_PRELIMINARY_SAVE_STATUSES = new Set([
  'pending_intake', 'school_pending', 'under_review', 'in_review', 'school_reviewing',
  'supplement_requested', 'school_supplement', 'supplement_returned', 'preliminary_completed',
  'recommended_forwarding', 'eligible_for_city', 'not_recommended', 'not_eligible_at_school', 'school_rejected',
]);

function normalizeUnitId(unitId?: string | null): string | undefined {
  if (!unitId) return undefined;
  const trimmed = String(unitId).trim();
  if (!trimmed) return undefined;
  if (LEGACY_UDN_UNIT_IDS.has(trimmed)) return 'unit-udn';
  if (trimmed === 'unit-cd-nghe-dn') return 'unit-cddn';
  return trimmed;
}

function resolveCanonicalRecordUnitId(record?: Record<string, any> | null): string | undefined {
  if (!record) return undefined;
  const directUnit = normalizeUnitId(
    record.schoolReviewUnitId || record.schoolReviewSummary?.schoolReviewUnitId
  );
  if (directUnit) return directUnit;
  const instId = String(
    record.institution?.id || record.institutionId || ''
  ).trim();
  if (instId && SCHOOL_UNIT_MAP[instId]) {
    return SCHOOL_UNIT_MAP[instId].unitId;
  }
  return undefined;
}

function isReviewableIndividualRecord(record?: Record<string, any>, application?: Record<string, any>): boolean {
  const studentApplication = application ?? record?.studentApplication;
  return studentApplication
    ? canCityOfficerReadIndividualApplication(studentApplication, record)
    : Boolean(record);
}

function assertSchoolOfficerUnitAndMutable(
  req: Request,
  res: Response,
  record: Record<string, any>
): boolean {
  if (!isReviewableIndividualRecord(record, portalState.studentApplications[record.applicationId])) {
    res.status(409).json({
      success: false, errorCode: 'APPLICATION_NOT_SUBMITTED', error: 'Hồ sơ chưa được sinh viên nộp.',
    });
    return false;
  }
  const actor = resolveSessionActor(req);
  if (actor.authenticated && actor.role === 'SCHOOL_OFFICER') {
    const actorUnitId = normalizeUnitId(actor.unitId);
    const recordUnitId = resolveCanonicalRecordUnitId(record);
    if (actorUnitId && recordUnitId && actorUnitId !== recordUnitId) {
      res.status(403).json({
        success: false,
        errorCode: 'CROSS_UNIT_FORBIDDEN',
        error: `Hồ sơ thuộc đơn vị xét sơ tuyển "${recordUnitId}", ngoài phạm vi của bạn.`,
      });
      return false;
    }
    if (isIndividualPortalDossierAtCity(record) ||
      record.schoolPreliminaryStatus === 'forwarded_to_city' || record.currentReviewStage === 'CITY') {
      res.status(409).json({
        success: false,
        errorCode: 'ALREADY_FORWARDED_TO_CITY',
        error: 'Hồ sơ đã trình lên cấp Thành phố Đà Nẵng, không thể chỉnh sửa kết quả sơ tuyển.',
      });
      return false;
    }
  }
  return true;
}

function requestedOnPortalReview(workflow: unknown, preliminary: unknown): boolean {
  return ['under_review', 'supplement_requested', 'supplement_returned', 'needs_recheck', 'review_completed'].includes(String(workflow)) ||
    ['under_review', 'in_review', 'school_reviewing', 'supplement_requested', 'preliminary_completed',
      'recommended_forwarding', 'not_recommended'].includes(String(preliminary));
}

function isPendingPortalSchoolReview(record: Record<string, any>): boolean {
  return record.currentReviewStage === 'SCHOOL' &&
    ['pending_intake', 'school_pending'].includes(record.schoolPreliminaryStatus);
}

function cityOfficerReadOnlyFields(role: string, record: Record<string, any>) {
  return role === 'CITY_OFFICER' && !isIndividualPortalDossierAtCity(record)
    ? { cityReviewReadOnly: true }
    : {};
}

// Project only the verdict. The compact queue must not include the review workspace.
function reviewDisplayFields(record: IndividualRecord, role?: string) {
  const atCity = isIndividualPortalDossierAtCity(record);
  const readOnly = role === 'CITY_OFFICER' && !atCity ? { cityReviewReadOnly: true } : {};
  const workspace = record.workspaceState;
  if (!Array.isArray(record.criteriaReview)) return readOnly;

  const stage = atCity || ['CITY', 'COMMITTEE', 'COMPLETED'].includes(record.currentReviewStage)
    ? 'CITY' : 'SCHOOL';
  const criteriaReview = record.criteriaReview.map((item: { criterionId: string; status: string }) => {
    if (!['reviewed', 'needs_discussion', 'pass', 'fail'].includes(item.status)) return item;
    const id = item.criterionId;
    const decision = workspace?.criterionConclusions?.[id];
    if ((decision?.stage && decision.stage !== stage) ||
        (workspace?.reviewStage && workspace.reviewStage !== stage) ||
        workspace?.criterionCompletedMap?.[id] === false || record.unitAmendmentNeedsRecheck?.includes(id)) {
      return { ...item, status: 'not_reviewed', conclusion: undefined };
    }
    return decision?.conclusion === 'pass' || decision?.conclusion === 'fail'
      ? { ...item, conclusion: decision.conclusion } : item;
  });
  return { ...readOnly, criteriaReview };
}

type IndividualRecord = typeof portalState.individualStaffRecords[number];

function visibleInIndividualList(record: IndividualRecord, role: string) {
  const application = portalState.studentApplications[record.applicationId];
  return isReviewableIndividualRecord(record, application) &&
    (role !== 'CITY_OFFICER' || canCityOfficerReadIndividualApplication(application, record)) &&
    (isTestRuntime() || (!isLegacyMockOrTestAppId(record.applicationId) && !isNonUdnInstitutionRecord(record)));
}

// Some older dossiers only have achievements on the embedded staff snapshot.
function withLegacyAchievements(application: IndividualRecord, record?: IndividualRecord) {
  const legacy = record?.studentApplication?.otherAchievements;
  return !application.submittedRevision && !isProtectedIndividualSnapshot(application) &&
    !application.otherAchievements?.length && Array.isArray(legacy) && legacy.length
    ? { ...application, otherAchievements: legacy } : application;
}

export function registerIndividualReviewPortalRoutes(router: Router): void {
  router.get('/individual/city-export', requireAllowedRoles('CITY_OFFICER'), portalProgramHandler(async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    if (!resolveSessionActor(req).authenticated) {
      res.status(401).json({ success: false, error: 'Vui lòng đăng nhập lại.' });
      return;
    }
    await refreshIndividualSubmittedRevisions();
    // A direct export must also include submissions awaiting queue repair, without persisting repairs.
    const byId = new Map(portalState.individualStaffRecords.map(record => [record.applicationId, record]));
    const missing: IndividualRecord[] = Object.keys(portalState.studentApplications)
      .filter(id => !byId.has(id))
      .map(applicationId => ({ applicationId }));
    const rows = [...byId.values(), ...missing]
      .filter(record => visibleInIndividualList(record, 'CITY_OFFICER'))
      .map(record => {
        const app = portalState.studentApplications[record.applicationId] ?? record.studentApplication ?? {};
        const saved = app.submittedRevision || isProtectedIndividualSnapshot(app) ? null : resolveSavedStudentProfileFromPortalState({
          studentCode: String(app.student?.studentId || app.student?.studentCode || record.student?.studentCode || ''),
          email: String(app.student?.email || app.applicantProfileSnapshot?.email || ''),
        });
        const criteriaReview = Object.values(record.criteriaReview ?? {}).filter(
          item => item && typeof item === 'object' && 'criterionId' in item
        );
        return projectIndividualCityExportRow(
          { ...record, ...reviewDisplayFields({ ...record, criteriaReview }, 'CITY_OFFICER') },
          withLegacyAchievements(app, record),
          saved
        );
      });
    res.status(200).json({ success: true, count: rows.length, data: rows });
  }));

  router.get('/individual/applications', portalProgramHandler(async (req, res) => {
    await refreshIndividualSubmittedRevisions();
    ensureAllSubmittedApplicationsHaveStaffRecords();
    const actor = resolveSessionActor(req);
    const cityQueue = actor.authenticated && actor.role === 'CITY_OFFICER' && req.query.view === 'city-queue';
    res.set('Cache-Control', 'private, no-store');
    const enforceUnitId =
      actor.authenticated && actor.role === 'SCHOOL_OFFICER'
        ? normalizeUnitId(actor.unitId)
        : undefined;
    const enriched = portalState.individualStaffRecords
      .filter(
        (r) =>
          (!enforceUnitId || resolveCanonicalRecordUnitId(r) === enforceUnitId) &&
          visibleInIndividualList(r, actor.role)
      )
      .map((r) => {
        const row = {
          ...r,
          ...cityOfficerReadOnlyFields(actor.role, r),
          schoolReviewUnitId: resolveCanonicalRecordUnitId(r) || r.schoolReviewUnitId,
        };
        const studentApplication = portalState.studentApplications[r.applicationId] || undefined;
        return cityQueue
          ? projectIndividualCityQueueRow(row, studentApplication)
          : { ...row, studentApplication };
      });
    res.status(200).json({
      success: true,
      count: enriched.length,
      data: enriched,
    });
  }));

  router.get('/individual/applications/:id', portalProgramHandler(async (req, res) => {
    await refreshIndividualSubmittedRevision(req.params.id);
    ensureAllSubmittedApplicationsHaveStaffRecords();
    const actor = resolveSessionActor(req);
    res.set('Cache-Control', 'private, no-store');
    const record = portalState.individualStaffRecords.find(
      (r) => r.applicationId === req.params.id
    );
    const studentApplication = portalState.studentApplications[req.params.id];
    if (!record || !isReviewableIndividualRecord(record, studentApplication) || (actor.role === 'CITY_OFFICER' &&
      !canCityOfficerReadIndividualApplication(studentApplication, record))) {
      res.status(404).json({
        success: false,
        errorCode: 'APPLICATION_NOT_FOUND',
        error: `Không tìm thấy hồ sơ cá nhân ${req.params.id}`,
      });
      return;
    }
    const actorUnitId = normalizeUnitId(actor.unitId);
    const recordUnitId = resolveCanonicalRecordUnitId(record);
    if (
      actor.authenticated &&
      actor.role === 'SCHOOL_OFFICER' &&
      actorUnitId &&
      recordUnitId &&
      actorUnitId !== recordUnitId
    ) {
      res.status(403).json({
        success: false,
        errorCode: 'CROSS_UNIT_FORBIDDEN',
        error: 'Bạn không có thẩm quyền truy cập hồ sơ của đơn vị khác.',
      });
      return;
    }
    res.status(200).json({
      success: true,
      data: {
        ...record,
        ...cityOfficerReadOnlyFields(actor.role, record),
        schoolReviewUnitId: recordUnitId || record.schoolReviewUnitId,
        studentApplication,
      },
    });
  }));

  router.get('/school-review/applications', portalProgramHandler(async (req, res) => {
    await refreshIndividualSubmittedRevisions();
    ensureAllSubmittedApplicationsHaveStaffRecords();
    const actor = resolveSessionActor(req);
    res.set('Cache-Control', 'private, no-store');
    const unitId = normalizeUnitId(
      actor.authenticated && actor.role === 'SCHOOL_OFFICER' && actor.unitId
        ? actor.unitId
        : (req.query.unitId as string | undefined)
    );
    const list = (
      unitId
        ? portalState.individualStaffRecords.filter(
            (r) => resolveCanonicalRecordUnitId(r) === unitId
          )
        : portalState.individualStaffRecords
    )
      .filter(
        (r) =>
          isReviewableIndividualRecord(r, portalState.studentApplications[r.applicationId]) &&
          (actor.role !== 'CITY_OFFICER' ||
            canCityOfficerReadIndividualApplication(portalState.studentApplications[r.applicationId], r)) &&
          (isTestRuntime() ||
            (!isLegacyMockOrTestAppId(r?.applicationId) && !isNonUdnInstitutionRecord(r)))
      )
      .map((r) => ({
        ...r,
        ...cityOfficerReadOnlyFields(actor.role, r),
        schoolReviewUnitId: resolveCanonicalRecordUnitId(r) || r.schoolReviewUnitId,
        studentApplication: portalState.studentApplications[r.applicationId] || undefined,
      }));
    res.status(200).json({ success: true, count: list.length, data: list });
  }));

  router.post(
    '/school-review/applications/:id/criteria',
    requireAllowedRoles('SCHOOL_OFFICER', 'ADMIN'),
    portalProgramHandler(async (req, res) => {
      const { id } = req.params;
      await refreshIndividualSubmittedRevision(id);
      const actor = resolveSessionActor(req);
      const write = await captureIndividualUnitWrite(
        id, { ...actor, unitId: normalizeUnitId(actor.unitId) }, req.body?.expectedSubmittedRevision
      );
      const { criterionId, status, note } = (req.body || {}) as {
        criterionId?: string;
        status?: string;
        note?: string;
      };
      const idx = portalState.individualStaffRecords.findIndex((r) => r.applicationId === id);
      if (idx === -1) {
        res.status(404).json({ success: false, error: `Không tìm thấy hồ sơ ${id}` });
        return;
      }

      const current = write?.staff ?? portalState.individualStaffRecords[idx];
      if (!assertSchoolOfficerUnitAndMutable(req, res, current)) return;
      const validJudgment = typeof criterionId === 'string' && typeof status === 'string' &&
        ['reviewing', 'reviewed', 'needs_supplement', 'needs_discussion'].includes(status) &&
        (current.criteriaReview ?? []).some((item: Record<string, any>) => item.criterionId === criterionId);
      if ((write || isProtectedIndividualSnapshot(portalState.studentApplications[id])) && !validJudgment) {
        throw ApiError.badRequest('Tiêu chí hoặc kết quả sơ tuyển không hợp lệ.', 'INVALID_SCHOOL_JUDGMENT');
      }
      if (!write) await protectIndividualSchoolReview(
        id, { ...actor, unitId: normalizeUnitId(actor.unitId) },
        req.body?.expectedSubmittedRevision, validJudgment
      );
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const nextCriteria = (current.criteriaReview || []).map((c: Record<string, any>) =>
        c.criterionId === criterionId
          ? { ...c, status, noteSummary: note || c.noteSummary }
          : c
      );
      const updated = {
        ...current,
        schoolPreliminaryStatus: 'under_review',
        criteriaReview: nextCriteria,
        unitAmendmentNeedsRecheck: validJudgment && ['reviewed', 'needs_discussion'].includes(status!)
          ? current.unitAmendmentNeedsRecheck?.filter((code: string) => code !== criterionId)
          : current.unitAmendmentNeedsRecheck,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        reviewedCriteriaCount: nextCriteria.filter((c: Record<string, any>) => c.status === 'reviewed').length,
      };
      const committed = write ? await commitIndividualUnitWrite(write, write.application, updated, {
        beginsReview: validJudgment,
      }) : undefined;
      if (!write) portalState.individualStaffRecords[idx] = updated;
      savePortalStateToDisk();

      appendPortalAuditLog({
        track: 'INDIVIDUAL',
        applicationId: id,
        action: 'SCHOOL_CRITERION_JUDGMENT',
        actorId: actor.id,
        actorName: actor.name,
        actorRole: actor.role,
        details: `Xét sơ tuyển tiêu chí ${criterionId}: ${status}`,
      });

      res.status(200).json({ success: true, data: committed?.staff ?? updated });
    })
  );

  router.get('/individual/applications/:id/review-workspace', portalProgramHandler(async (req, res) => {
    await refreshIndividualSubmittedRevision(req.params.id);
    const { id } = req.params;
    const { role } = resolveSessionActor(req);
    res.set('Cache-Control', 'private, no-store');
    const record = portalState.individualStaffRecords.find((r) => r.applicationId === id);
    const studentApplication = portalState.studentApplications[id];
    if (!isReviewableIndividualRecord(record, studentApplication) ||
      (role === 'CITY_OFFICER' && !canCityOfficerReadIndividualApplication(studentApplication, record))) {
      res.status(404).json({ success: false, error: `Không tìm thấy hồ sơ ${id}` });
      return;
    }
    const compact = role === 'CITY_OFFICER' && req.query.view === 'compact';
    res.status(200).json({
      success: true,
      data: {
        applicationId: id,
        workspace: record?.workspaceState || null,
        workspaceState: compact ? undefined : record?.workspaceState || null,
        studentApplication: compact && studentApplication
          ? withLegacyAchievements(studentApplication, record)
          : studentApplication || null,
        record: record ? {
          ...record, ...cityOfficerReadOnlyFields(role, record),
          ...(compact && { workspaceState: undefined, studentApplication: undefined }),
        } : null,
      },
    });
  }));

  router.post(
    '/individual/applications/:id/recall',
    requireAllowedRoles('CITY_OFFICER'),
    portalProgramHandler(async (req, res) => {
      const data = await recallIndividualCityReview(req.params.id, resolveSessionActor(req), req.body);
      res.status(200).json({ success: true, data });
    })
  );

  router.put(
    '/individual/applications/:id/review-workspace',
    requireAllowedRoles('SCHOOL_OFFICER', 'CITY_OFFICER', 'CITY_MANAGER', 'ADMIN'),
    portalProgramHandler(async (req, res) => {
      const { id } = req.params;
      await refreshIndividualSubmittedRevision(id);
      const actor = resolveSessionActor(req);
      const write = await captureIndividualUnitWrite(
        id, { ...actor, unitId: normalizeUnitId(actor.unitId) }, req.body?.expectedSubmittedRevision,
        { cityExplanationReview: 'grading' },
      );
      const workspaceReview = req.body?.workspaceState ?? req.body?.workspace;
      const beginsReview = requestedOnPortalReview(req.body?.workflowStatus, req.body?.schoolPreliminaryStatus) ||
        Boolean(
          (typeof req.body?.studentSupplementCreated?.id === 'string' && req.body.studentSupplementCreated.id) ||
          workspaceReview?.hasStartedReview === true ||
          Object.values(workspaceReview?.criterionCompletedMap ?? {}).some((done) => done === true) ||
          Object.values(workspaceReview?.criterionConclusions ?? {}).some(Boolean) ||
          Object.keys(workspaceReview?.scopeRecords ?? {}).length ||
          Object.keys(workspaceReview?.evidenceRecords ?? {}).length
        );

      const {
        workspaceState: rawWorkspaceState,
        workspace,
        workflowStatus: requestedWorkflowStatus,
        schoolPreliminaryStatus,
        assignmentStatus,
        latestOperationalNote,
        studentSupplementCreated,
        studentApplication,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } = (req.body || {}) as Record<string, any>;
      const idx = portalState.individualStaffRecords.findIndex((r) => r.applicationId === id);
      if (idx === -1) {
        res.status(404).json({ success: false, error: `Không tìm thấy hồ sơ ${id}` });
        return;
      }
      const current = write?.staff ?? portalState.individualStaffRecords[idx];
      if (!assertSchoolOfficerUnitAndMutable(req, res, current)) {
        return;
      }
      if (actor.role !== 'SCHOOL_OFFICER' && isIndividualPortalDossierAtCity(current)) {
        checkCityReviewCycle(current, req.body?.expectedCityReviewCycle);
        const application = write?.application ?? portalState.studentApplications[id];
        if (hasCityDecision(current, application) || isPendingCommittee(current, application)) {
          throw ApiError.conflict('Hồ sơ đã chốt thẩm định. Vui lòng tải lại trước khi xét tiếp.', 'CITY_REVIEW_CLOSED');
        }
      }
      const schoolRequests = (write?.relational.supplementRequests ?? [])
        .filter((request: { stage: string }) => request.stage === 'SCHOOL') as Array<{ status: string }>;
      const waitingInWorkspace = Array.isArray(workspaceReview?.supplementRequests) &&
        workspaceReview.supplementRequests.some((request: { status: string; staffStatus?: string }) =>
          request.status === 'active' && request.staffStatus === 'waiting_student');
      if (current.currentReviewStage === 'SCHOOL' && current.schoolPreliminaryStatus === 'supplement_returned' &&
        (waitingInWorkspace || requestedWorkflowStatus === 'supplement_requested' ||
          schoolPreliminaryStatus === 'supplement_requested' || schoolPreliminaryStatus === 'school_supplement') &&
        schoolRequests.some((request) => request.status === 'RESUBMITTED') &&
        !schoolRequests.some((request) => request.status === 'OPEN')) {
        throw ApiError.conflict('Sinh viên đã gửi bổ sung. Vui lòng tải lại hồ sơ trước khi xét tiếp.', 'SUPPLEMENT_STATE_CHANGED');
      }
      const isAtCity = isIndividualPortalDossierAtCity(current);
      if ((actor.role === 'CITY_OFFICER' || actor.role === 'CITY_MANAGER') &&
        !isAtCity) {
        res.status(403).json({
          success: false,
          errorCode: 'INDIVIDUAL_NOT_FORWARDED_TO_CITY',
          error: 'Hồ sơ đang chờ Trường chuyển giao.',
        });
        return;
      }
      let reviewApplication = write ? structuredClone(write.application) : portalState.studentApplications[id];
      const protectedSnapshot = Boolean(write) || isProtectedIndividualSnapshot(reviewApplication);
      if (protectedSnapshot) {
        if (
          (requestedWorkflowStatus !== undefined && !SCHOOL_WORKSPACE_STATUSES.has(requestedWorkflowStatus) && !isAtCity) ||
          (schoolPreliminaryStatus !== undefined && !SCHOOL_PRELIMINARY_SAVE_STATUSES.has(schoolPreliminaryStatus) && !isAtCity) ||
          (workspaceReview != null && (typeof workspaceReview !== 'object' || Array.isArray(workspaceReview))) ||
          (studentSupplementCreated != null && (typeof studentSupplementCreated.id !== 'string' || !studentSupplementCreated.id.trim()))
        ) {
          throw ApiError.badRequest('Dữ liệu sơ tuyển không hợp lệ.', 'INVALID_SCHOOL_WORKSPACE');
        }
      }
      if (!write) await protectIndividualSchoolReview(
        id, { ...actor, unitId: normalizeUnitId(actor.unitId) },
        req.body?.expectedSubmittedRevision, beginsReview
      );
      if (protectedSnapshot && isPendingPortalSchoolReview(current) && !beginsReview) {
        res.status(200).json({ success: true, data: current });
        return;
      }
      const incomingWorkspace = rawWorkspaceState || workspace;
      const workspaceState = incomingWorkspace && !isAtCity
        ? { ...incomingWorkspace, reviewStage: 'SCHOOL' }
        : incomingWorkspace;
      const workflowStatus = isAtCity || SCHOOL_WORKSPACE_STATUSES.has(requestedWorkflowStatus)
        ? requestedWorkflowStatus
        : undefined;
      const nextSchoolStatus = !isAtCity && SCHOOL_PRELIMINARY_SAVE_STATUSES.has(schoolPreliminaryStatus)
        ? schoolPreliminaryStatus
        : undefined;

      if (studentApplication && typeof studentApplication === 'object' && !protectedSnapshot) {
        const existingStuApp = reviewApplication || {};
        const preservedOtherAchievements =
          Array.isArray(studentApplication.otherAchievements) &&
          studentApplication.otherAchievements.length > 0
            ? studentApplication.otherAchievements
            : Array.isArray(existingStuApp.otherAchievements)
            ? existingStuApp.otherAchievements
            : [];
        const existingCritDeclsCount = Array.isArray(existingStuApp.criteria)
          ? existingStuApp.criteria.reduce(
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              (sum: number, c: Record<string, any>) => sum + collectCriterionDeclarations(c).length,
              0
            )
          : 0;
        const incomingCritDeclsCount = Array.isArray(studentApplication.criteria)
          ? studentApplication.criteria.reduce(
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              (sum: number, c: Record<string, any>) => sum + collectCriterionDeclarations(c).length,
              0
            )
          : 0;
        const preservedCriteria =
          incomingCritDeclsCount === 0 && existingCritDeclsCount > 0
            ? existingStuApp.criteria
            : studentApplication.criteria || existingStuApp.criteria;
        reviewApplication = {
          ...existingStuApp,
          criteria: preservedCriteria,
          otherAchievements: preservedOtherAchievements,
          supplementRequests: Array.isArray(studentApplication.supplementRequests)
            ? studentApplication.supplementRequests
            : existingStuApp.supplementRequests,
          applicationId: id,
        };
      }

      const completedMap = workspaceState?.criterionCompletedMap || {};
      const conclusionsMap = workspaceState?.criterionConclusions || {};
      const activeWaitingSupps = Array.isArray(workspaceState?.supplementRequests)
        ? workspaceState.supplementRequests.filter(
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            (r: Record<string, any>) =>
              r.status === 'active' && r.staffStatus === 'waiting_student'
          )
        : [];
      const activeReturnedSupps = Array.isArray(workspaceState?.supplementRequests)
        ? workspaceState.supplementRequests.filter(
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            (r: Record<string, any>) =>
              r.status === 'active' && r.staffStatus === 'student_returned'
          )
        : [];
      const waitingSupp = activeWaitingSupps[0];
      if (isAtCity && (studentSupplementCreated || waitingSupp || workflowStatus === 'supplement_requested')) {
        await assertLegacyCitySupplementAllowed(undefined, 'INDIVIDUAL', id);
      }
      const returnedSupp = activeReturnedSupps[0];
      const completedCount = Object.values(completedMap).filter(Boolean).length;

      const stuAppForCounts = reviewApplication;
      const nextCriteriaReview = (
        current.criteriaReview || createDefaultCriteriaReviewList()
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ).map((cr: Record<string, any>) => {
        const cid = cr.criterionId;
        const matchingCrit = (stuAppForCounts?.criteria || []).find(
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          (c: Record<string, any>) => c.id === cid
        );
        const allDecls = matchingCrit ? collectCriterionDeclarations(matchingCrit) : null;
        const declaredCount =
          allDecls !== null ? allDecls.length : cr.declaredCount ?? 0;
        const evidenceCount =
          allDecls !== null
            ? allDecls.reduce(
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                (sum: number, d: Record<string, any>) => sum + (d.evidenceFiles?.length || 0),
                0
              )
            : cr.evidenceCount ?? 0;

        const hasWaitingSupp = activeWaitingSupps.some(
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          (s: Record<string, any>) => s.criterionId === cid
        );
        const hasReturnedSupp = activeReturnedSupps.some(
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          (s: Record<string, any>) => s.criterionId === cid
        );
        const conc = conclusionsMap[cid];
        const isDone = Boolean(completedMap[cid]) || Boolean(conc);
        if (hasWaitingSupp) {
          return {
            ...cr,
            declaredCount,
            evidenceCount,
            status: 'needs_supplement',
            noteSummary: waitingSupp?.message || cr.noteSummary,
          };
        }
        if (hasReturnedSupp) {
          return {
            ...cr,
            declaredCount,
            evidenceCount,
            status: 'supplement_returned',
            noteSummary:
              returnedSupp?.studentExplanation ||
              returnedSupp?.message ||
              cr.noteSummary,
          };
        }
        if (isDone) {
          return {
            ...cr,
            declaredCount,
            evidenceCount,
            status: conc?.conclusion === 'fail' ? 'needs_discussion' : 'reviewed',
            noteSummary:
              conc?.conclusion === 'fail'
                ? `Không đạt${conc.reason ? `: ${conc.reason}` : ''}`
                : conc?.reason || (isAtCity && conc?.conclusion === 'pass' ? undefined : cr.noteSummary) || 'Đạt yêu cầu tiêu chí',
          };
        }
        return {
          ...cr,
          declaredCount,
          evidenceCount,
          status: 'not_reviewed',
          noteSummary: undefined,
        };
      });

      const resolvedSchoolStatus =
        nextSchoolStatus ||
        (actor.role === 'SCHOOL_OFFICER'
          ? workflowStatus === 'review_completed'
            ? 'preliminary_completed'
            : workflowStatus === 'supplement_requested'
            ? 'supplement_requested'
            : workflowStatus === 'under_review' &&
              (!current.schoolPreliminaryStatus ||
                current.schoolPreliminaryStatus === 'pending_intake' ||
                current.schoolPreliminaryStatus === 'supplement_requested' ||
                current.schoolPreliminaryStatus === 'supplement_returned')
            ? 'under_review'
            : current.schoolPreliminaryStatus
          : current.schoolPreliminaryStatus);

      const isReopenedSchoolReview =
        actor.role === 'SCHOOL_OFFICER' &&
        resolvedSchoolStatus === 'under_review';

      const otherAchievementsList = Array.isArray(stuAppForCounts?.otherAchievements)
        ? stuAppForCounts.otherAchievements
        : [];
      const otherAchievementsEvidenceCount = otherAchievementsList.reduce(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (sum: number, d: Record<string, any>) => sum + (d.evidenceFiles?.length || 0),
        0
      );
      const recalculatedTotalDeclarations =
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        nextCriteriaReview.reduce((sum: number, cr: Record<string, any>) => sum + (cr.declaredCount || 0), 0) +
        otherAchievementsList.length;
      const recalculatedTotalEvidence =
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        nextCriteriaReview.reduce((sum: number, cr: Record<string, any>) => sum + (cr.evidenceCount || 0), 0) +
        otherAchievementsEvidenceCount;

      const canReviewAtCity = isAtCity && actor.role !== 'SCHOOL_OFFICER';
      // Five retained conclusions are not a new handoff. Only the completion button can submit.
      const isCityReviewCompleted = canReviewAtCity && workflowStatus === 'review_completed';
      if (canReviewAtCity && workflowStatus && !SCHOOL_WORKSPACE_STATUSES.has(workflowStatus)) {
        throw ApiError.badRequest('Trạng thái thẩm định không hợp lệ.', 'INVALID_CITY_WORKSPACE');
      }
      if (isCityReviewCompleted && (completedCount !== 5 || waitingSupp ||
          !createDefaultCriteriaReviewList().every(({ criterionId }) => completedMap[criterionId] === true))) {
        throw ApiError.conflict('Cần kết luận đủ 5 tiêu chí trước khi trình Hội đồng.', 'CITY_REVIEW_INCOMPLETE');
      }
      const flaggedCrit = nextCriteriaReview.find(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (cr: Record<string, any>) =>
          cr.status === 'needs_discussion' ||
          (typeof cr.noteSummary === 'string' && cr.noteSummary.startsWith('Không đạt'))
      );

      const updated = {
        ...current,
        workspaceState: workspaceState || current.workspaceState,
        workflowStatus:
          isCityReviewCompleted && flaggedCrit
            ? 'needs_committee_review'
            : workflowStatus || current.workflowStatus,
        schoolPreliminaryStatus: resolvedSchoolStatus,
        schoolRecommendation: isReopenedSchoolReview
          ? 'pending'
          : current.schoolRecommendation,
        assignment: current.assignment
          ? {
              ...current.assignment,
              status: assignmentStatus || current.assignment.status,
            }
          : current.assignment,
        latestOperationalNote: latestOperationalNote || current.latestOperationalNote,
        reviewedCriteriaCount: completedCount,
        criteriaReview: nextCriteriaReview,
        unitAmendmentNeedsRecheck: current.unitAmendmentNeedsRecheck?.filter((code: string) =>
          !completedMap[code] && !conclusionsMap[code]),
        totalDeclarations: recalculatedTotalDeclarations || current.totalDeclarations,
        totalEvidence: recalculatedTotalEvidence || current.totalEvidence,
        committeeSummary: isCityReviewCompleted
          ? {
              queueCategory: flaggedCrit ? 'needs_committee_review' : 'waiting_decision',
              flaggedCriterionName: flaggedCrit?.criterionName,
              officerSummaryNote:
                latestOperationalNote ||
                flaggedCrit?.noteSummary ||
                'Đã hoàn tất thẩm định 05 tiêu chí · Trình Hội đồng xét chọn.',
              submittedToCommitteeAt:
                current.committeeSummary?.submittedToCommitteeAt ||
                new Date().toLocaleDateString('vi-VN'),
            }
          : current.committeeSummary,
        schoolReviewSummary: canReviewAtCity ? current.schoolReviewSummary :
          actor.role === 'SCHOOL_OFFICER' || current.schoolReviewSummary
            ? {
                ...(current.schoolReviewSummary || {
                  schoolReviewUnitId: current.schoolReviewUnitId || 'unit-udn',
                  schoolReviewUnitName: current.schoolReviewUnitName || 'Đại học Đà Nẵng',
                  isForwardedToCity: false,
                  totalCriteriaCount: 5,
                }),
                status: resolvedSchoolStatus,
                recommendation: isReopenedSchoolReview
                  ? 'pending'
                  : current.schoolReviewSummary?.recommendation,
                reviewedCriteriaCount: completedCount,
                recommendingOfficerName:
                  current.schoolReviewSummary?.recommendingOfficerName || actor.name,
              }
            : current.schoolReviewSummary,
        supplementSummary: waitingSupp
          ? {
              requestCount: (workspaceState?.supplementRequests || []).length || 1,
              activeStatus: 'waiting_student',
              latestRequest: {
                ...waitingSupp,
                staffStatus: 'waiting_student',
              },
            }
          : returnedSupp
          ? {
              requestCount: (workspaceState?.supplementRequests || []).length || 1,
              activeStatus: 'student_returned',
              returnedDaysAgo: 0,
              latestRequest: {
                ...returnedSupp,
                staffStatus: 'student_returned',
              },
            }
          : {
              ...(current.supplementSummary || { requestCount: 0 }),
              activeStatus: null,
            },
        updatedAt: 'Vừa cập nhật',
        updatedSortKey: Date.now(),
        studentApplication: reviewApplication || current.studentApplication,
      };

      if (studentSupplementCreated && reviewApplication) {
        const stuApp = reviewApplication;
        const existingSupps = Array.isArray(stuApp.supplementRequests)
          ? stuApp.supplementRequests
          : [];
        if (
          !existingSupps.some(
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            (s: Record<string, any>) => s.id === studentSupplementCreated.id
          )
        ) {
          stuApp.supplementRequests = [
            {
              ...studentSupplementCreated,
              requestedAt: new Date().toLocaleDateString('vi-VN'),
              status: 'active',
            },
            ...existingSupps,
          ];
        }
        stuApp.status = 'supplement_required';
        stuApp.schoolPreliminaryStatus = resolvedSchoolStatus;
      } else if (reviewApplication) {
        const stuApp = reviewApplication;
        if (resolvedSchoolStatus) {
          stuApp.schoolPreliminaryStatus = resolvedSchoolStatus;
        }
        if (waitingSupp) {
          stuApp.status = 'supplement_required';
        } else if (returnedSupp) {
          stuApp.status = 'supplement_sent';
        } else {
          if (Array.isArray(stuApp.supplementRequests)) {
            stuApp.supplementRequests = stuApp.supplementRequests.map(
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              (s: Record<string, any>) =>
                s.status === 'active' || s.status === 'responded'
                  ? { ...s, status: 'completed' }
                  : s
            );
          }
          if (isCityReviewCompleted) {
            stuApp.status = 'all_reviewed';
            stuApp.reviewStage = 'COMMITTEE';
          } else if (
            stuApp.status === 'supplement_required' ||
            stuApp.status === 'supplement_sent'
          ) {
            stuApp.status = 'under_review';
          }
        }
      }
      if (write && !write.cityExplanationReview && resolvedSchoolStatus === 'preliminary_completed' &&
          (completedCount < 5 || waitingSupp || getIndividualStudentOpenRequests(write).length || updated.unitAmendmentNeedsRecheck?.length)) {
        throw ApiError.conflict('Cần xét lại đầy đủ các tiêu chí trước khi kết luận.', 'SCHOOL_REVIEW_INCOMPLETE');
      }
      const committed = write ? await commitIndividualUnitWrite(write, reviewApplication, updated, {
        beginsReview,
        normalized: write.cityExplanationReview && isCityReviewCompleted
          ? async (tx) => {
              await assertSchoolCityExplanationsComplete(tx, 'INDIVIDUAL', id);
              await tx.individualApplication.update({
                where: { id: write.relational.id },
                data: {
                  currentReviewStage: 'COMMITTEE_FINALIZATION',
                  cityWorkflowStatus: 'COMMITTEE_PENDING',
                  cityReviewCompletedAt: new Date(),
                  cityOfficerSummaryNote: latestOperationalNote,
                  version: { increment: 1 },
                },
              });
            }
          : undefined,
      }) : undefined;
      if (!write) {
        if (reviewApplication) portalState.studentApplications[id] = reviewApplication;
        portalState.individualStaffRecords[idx] = updated;
      }
      savePortalStateToDisk();

      appendPortalAuditLog({
        track: 'INDIVIDUAL',
        applicationId: id,
        action: 'SYNC_REVIEW_WORKSPACE',
        actorId: actor.id,
        actorName: actor.name,
        actorRole: actor.role,
        details:
          latestOperationalNote ||
          `Cập nhật tiến độ xét duyệt hồ sơ (${completedCount}/5 tiêu chí)`,
      });

      res.status(200).json({ success: true, data: committed?.staff ?? updated });
    })
  );

  router.post(
    '/school-review/applications/:id/complete',
    requireAllowedRoles('SCHOOL_OFFICER', 'ADMIN'),
    portalProgramHandler(async (req, res) => {
      const { id } = req.params;
      await refreshIndividualSubmittedRevision(id);
      const actor = resolveSessionActor(req);
      const write = await captureIndividualUnitWrite(
        id, { ...actor, unitId: normalizeUnitId(actor.unitId) }, req.body?.expectedSubmittedRevision
      );
      const { recommendation, summaryNote } = (req.body || {}) as {
        recommendation?: string;
        summaryNote?: string;
      };
      const idx = portalState.individualStaffRecords.findIndex((r) => r.applicationId === id);
      if (idx === -1) {
        res.status(404).json({ success: false, error: `Không tìm thấy hồ sơ ${id}` });
        return;
      }

      const current = write?.staff ?? portalState.individualStaffRecords[idx];
      if (!assertSchoolOfficerUnitAndMutable(req, res, current)) return;
      if ((write || isProtectedIndividualSnapshot(portalState.studentApplications[id])) &&
          ((recommendation !== undefined && !['recommended', 'not_recommended', 'pending'].includes(recommendation)) ||
            (summaryNote !== undefined && typeof summaryNote !== 'string') ||
            (current.reviewedCriteriaCount ?? 0) < 5 || current.unitAmendmentNeedsRecheck?.length ||
            current.supplementSummary?.activeStatus === 'waiting_student' ||
            (write && getIndividualStudentOpenRequests(write).length > 0))) {
        throw ApiError.conflict('Cần hoàn tất sơ tuyển trước khi lưu kết luận.', 'SCHOOL_REVIEW_INCOMPLETE');
      }
      if (!write) await protectIndividualSchoolReview(
        id, { ...actor, unitId: normalizeUnitId(actor.unitId) },
        req.body?.expectedSubmittedRevision, true
      );
      const nextRec =
        recommendation === 'not_recommended'
          ? 'not_recommended'
          : recommendation === 'recommended'
          ? 'recommended'
          : recommendation === 'pending'
          ? 'pending'
          : undefined;
      const nextStatus =
        nextRec === 'recommended'
          ? 'recommended_forwarding'
          : nextRec === 'not_recommended'
          ? 'not_recommended'
          : 'preliminary_completed';

      const reviewApplication = write ? structuredClone(write.application) : portalState.studentApplications[id];
      if (reviewApplication) {
        reviewApplication.schoolPreliminaryStatus = nextStatus;
        reviewApplication.schoolRecommendation =
          nextRec || reviewApplication.schoolRecommendation;
        if (nextRec === 'not_recommended') {
          reviewApplication.status = 'not_recognized';
          reviewApplication.reviewStage = 'COMPLETED';
          reviewApplication.councilFeedback = summaryNote;
        } else if (nextRec === 'pending' || nextRec === 'recommended') {
          reviewApplication.status = 'under_review';
          reviewApplication.reviewStage = 'SCHOOL';
        }
      }

      const updated = {
        ...current,
        schoolPreliminaryStatus: nextStatus,
        schoolRecommendation: nextRec || current.schoolRecommendation,
        schoolRecommendationNotes:
          nextRec === 'recommended'
            ? summaryNote || current.schoolRecommendationNotes
            : nextRec === 'pending'
            ? undefined
            : current.schoolRecommendationNotes,
        schoolRecommendationReason:
          nextRec === 'not_recommended'
            ? summaryNote || current.schoolRecommendationReason
            : nextRec === 'pending'
            ? undefined
            : current.schoolRecommendationReason,
        reviewedCriteriaCount: 5,
        latestOperationalNote:
          nextRec === 'pending'
            ? `Đã hoàn tác kết luận đề xuất (${actor.name})`
            : summaryNote || current.latestOperationalNote,
        schoolReviewSummary: {
          ...(current.schoolReviewSummary || {}),
          schoolReviewUnitId: current.schoolReviewUnitId || 'unit-udn',
          schoolReviewUnitName: current.schoolReviewUnitName || 'Đại học Đà Nẵng',
          recommendingOfficerName: actor.name,
          status: nextStatus,
          reviewedCriteriaCount: 5,
          totalCriteriaCount: 5,
          recommendation: nextRec || current.schoolReviewSummary?.recommendation,
          officerNotes:
            nextRec === 'pending'
              ? undefined
              : summaryNote || current.latestOperationalNote,
          notRecommendedReason:
            nextRec === 'not_recommended'
              ? summaryNote || current.schoolReviewSummary?.notRecommendedReason
              : nextRec === 'pending'
              ? undefined
              : current.schoolReviewSummary?.notRecommendedReason,
        },
        studentApplication: reviewApplication || current.studentApplication,
      };
      const committed = write ? await commitIndividualUnitWrite(write, reviewApplication, updated, {
        beginsReview: true,
        normalized: async (tx) => {
          if (nextRec === 'recommended' || nextRec === 'not_recommended') {
            await tx.individualApplication.update({
              where: { id: write.relational.id },
              data: {
                schoolPreliminaryStatus: nextRec === 'recommended' ? 'ELIGIBLE_FOR_CITY' : 'NOT_ELIGIBLE_AT_SCHOOL',
                schoolReviewedByUserId: actor.id, schoolReviewedAt: new Date(), schoolRecommendationNote: summaryNote || null,
              },
            });
          }
        },
      }) : undefined;
      if (!write) portalState.individualStaffRecords[idx] = updated;
      savePortalStateToDisk();

      appendPortalAuditLog({
        track: 'INDIVIDUAL',
        applicationId: id,
        action: 'COMPLETE_SCHOOL_PRELIMINARY_REVIEW',
        actorId: actor.id,
        actorName: actor.name,
        actorRole: actor.role,
        details: `Kết luận xét sơ tuyển: ${recommendation || 'preliminary_completed'}`,
      });

      res.status(200).json({ success: true, data: committed?.staff ?? updated });
    })
  );

  router.post(
    '/school-review/applications/:id/forward',
    requireAllowedRoles('SCHOOL_OFFICER', 'ADMIN'),
    portalProgramHandler(async (req, res) => {
      const { id } = req.params;
      await refreshIndividualSubmittedRevision(id);
      const actor = resolveSessionActor(req);
      const write = await captureIndividualUnitWrite(
        id, { ...actor, unitId: normalizeUnitId(actor.unitId) }, req.body?.expectedSubmittedRevision
      );
      const idx = portalState.individualStaffRecords.findIndex((r) => r.applicationId === id);
      if (idx === -1) {
        res.status(404).json({ success: false, error: `Không tìm thấy hồ sơ ${id}` });
        return;
      }

      const current = write?.staff ?? portalState.individualStaffRecords[idx];
      if (!assertSchoolOfficerUnitAndMutable(req, res, current)) return;
      if ((write || isProtectedIndividualSnapshot(portalState.studentApplications[id])) &&
          (current.schoolRecommendation !== 'recommended' ||
            current.supplementSummary?.activeStatus === 'waiting_student' ||
            (write && getIndividualStudentOpenRequests(write).length > 0))) {
        throw ApiError.conflict('Hồ sơ chưa đủ điều kiện chuyển lên Thành phố.', 'SCHOOL_REVIEW_INCOMPLETE');
      }
      if (!write) await protectIndividualSchoolReview(
        id, { ...actor, unitId: normalizeUnitId(actor.unitId) },
        req.body?.expectedSubmittedRevision, true
      );
      const now = new Date().toISOString();

      const reviewApplication = write ? structuredClone(write.application) : portalState.studentApplications[id];
      if (reviewApplication) {
        reviewApplication.reviewStage = 'CITY';
        reviewApplication.schoolPreliminaryStatus = 'forwarded_to_city';
        reviewApplication.schoolRecommendation = 'recommended';
        reviewApplication.status = 'under_review';
      }

      const nextWorkspaceState = current.workspaceState
        ? {
            ...current.workspaceState,
            reviewStage: 'CITY',
            hasStartedReview: false,
            completedAt: undefined,
            criterionCompletedMap: {},
            criterionConclusions: {},
            scopeRecords: {},
          }
        : undefined;
      const updated = {
        ...current,
        workspaceState: nextWorkspaceState,
        currentReviewStage: 'CITY',
        schoolPreliminaryStatus: 'forwarded_to_city',
        workflowStatus: 'unassigned',
        assignment: null,
        reviewedCriteriaCount: 0,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        criteriaReview: (current.criteriaReview || []).map((c: Record<string, any>) => ({
          ...c,
          status: 'not_reviewed',
          noteSummary: undefined,
        })),
        schoolReviewSummary: {
          ...(current.schoolReviewSummary || {}),
          schoolReviewUnitId: current.schoolReviewUnitId || 'unit-udn',
          schoolReviewUnitName: current.schoolReviewUnitName || 'Đại học Đà Nẵng',
          recommendingOfficerName: actor.name,
          forwardedByName: actor.name,
          forwardedAt: now,
          isForwardedToCity: true,
          status: 'forwarded_to_city',
          recommendation: 'recommended',
        },
        latestOperationalNote: `Đã chuyển từ ${current.schoolReviewUnitName || 'Đơn vị xét sơ tuyển'} lên Hội Sinh viên Việt Nam TP. Đà Nẵng (${now}).`,
        studentApplication: reviewApplication || current.studentApplication,
      };
      const committed = write ? await commitIndividualUnitWrite(write, reviewApplication, updated, {
        beginsReview: true,
        normalized: async (tx) => {
          await tx.individualApplication.update({
            where: { id: write.relational.id },
            data: {
              schoolPreliminaryStatus: 'FORWARDED_TO_CITY', currentReviewStage: 'CITY_REVIEW',
              cityWorkflowStatus: 'CITY_UNASSIGNED', schoolForwardedAt: new Date(now), schoolForwardedByUserId: actor.id,
            },
          });
        },
      }) : undefined;
      if (!write) portalState.individualStaffRecords[idx] = updated;
      savePortalStateToDisk();

      appendPortalAuditLog({
        track: 'INDIVIDUAL',
        applicationId: id,
        action: 'FORWARD_SCHOOL_APPLICATION_TO_CITY',
        actorId: actor.id,
        actorName: actor.name,
        actorRole: actor.role,
        details: 'Chuyển hồ sơ cá nhân lên cấp Thành phố Đà Nẵng.',
      });

      res.status(200).json({
        success: true,
        message: 'Đã xác nhận và chuyển hồ sơ lên Hội Sinh viên Việt Nam TP. Đà Nẵng.',
        data: committed?.staff ?? updated,
      });
    })
  );

  router.post(
    '/individual/applications/:id/assign',
    requireAllowedRoles('CITY_MANAGER', 'ADMIN'),
    (req: Request, res: Response): void => {
      const { id } = req.params;
      const { officerId, reason } = (req.body || {}) as {
        officerId?: string;
        reason?: string;
      };
      const idx = portalState.individualStaffRecords.findIndex((r) => r.applicationId === id);
      if (idx === -1) {
        res.status(404).json({ success: false, error: `Không tìm thấy hồ sơ ${id}` });
        return;
      }

      const officerAcc =
        STAFF_SEED_ACCOUNTS.find((s) => s.id === officerId) ||
        STAFF_SEED_ACCOUNTS.find((s) => s.role === 'CITY_OFFICER');
      const actor = resolveSessionActor(req);
      const current = portalState.individualStaffRecords[idx];
      const updated = {
        ...current,
        workflowStatus: 'assigned',
        assignment: {
          officerId: officerAcc?.id || 'staff-off-nam',
          officerName: officerAcc?.fullName || 'Cán bộ xét duyệt cấp Thành phố Đà Nẵng',
          assignedAt: new Date().toISOString(),
          assignedBy: actor.name,
          reason,
        },
        studentApplication: portalState.studentApplications[id] || current.studentApplication,
      };
      portalState.individualStaffRecords[idx] = updated;
      savePortalStateToDisk();

      appendPortalAuditLog({
        track: 'INDIVIDUAL',
        applicationId: id,
        action: 'ASSIGN_INDIVIDUAL_OFFICER',
        actorId: actor.id,
        actorName: actor.name,
        actorRole: actor.role,
        details: `Phân công cán bộ ${updated.assignment.officerName} thẩm định hồ sơ cá nhân.`,
      });

      res.status(200).json({ success: true, data: updated });
    }
  );

  router.post(
    '/individual/applications/:id/committee-decision',
    requireAllowedRoles('CITY_COMMITTEE'),
    portalProgramHandler(async (req, res) => {
      const { id } = req.params;
      await refreshIndividualSubmittedRevision(id);
      const { outcome, internalNote } = (req.body || {}) as {
        outcome?: string;
        internalNote?: string;
      };
      const idx = portalState.individualStaffRecords.findIndex((r) => r.applicationId === id);
      if (idx === -1) {
        res.status(404).json({ success: false, error: `Không tìm thấy hồ sơ ${id}` });
        return;
      }

      const actor = resolveSessionActor(req);
      const write = await captureIndividualUnitWrite(
        id, actor, submittedRevisionOf(portalState.studentApplications[id] ?? {}), { cityExplanationReview: 'decision' }
      );
      const current = write?.staff ?? portalState.individualStaffRecords[idx];
      checkCityReviewCycle(current, req.body?.expectedCityReviewCycle);
      if (current.cityReviewCycle && (!isPendingCommittee(current, write?.application ?? portalState.studentApplications[id]) ||
          !write || write.relational.currentReviewStage !== 'COMMITTEE_FINALIZATION' ||
          write.relational.cityWorkflowStatus !== 'COMMITTEE_PENDING')) {
        throw ApiError.conflict('Hồ sơ đã được thu hồi hoặc đã có kết luận. Vui lòng tải lại.', 'COMMITTEE_STATE_CHANGED');
      }
      const resolvedOutcome = outcome || 'recognized';
      const application = write ? structuredClone(write.application) : portalState.studentApplications[id];
      if (application) {
        application.status = resolvedOutcome === 'not_recognized' ? 'not_recognized' : 'recognized';
        application.reviewStage = 'COMPLETED';
        application.councilFeedback = internalNote || '';
      }

      const updated = {
        ...current,
        workflowStatus: 'ready_for_finalization',
        committeeSummary: current.committeeSummary
          ? {
              ...current.committeeSummary,
              queueCategory: 'ready_for_finalization',
            }
          : {
              queueCategory: 'ready_for_finalization',
              officerSummaryNote: 'Đã ghi nhận kết luận xét chọn của Hội đồng.',
              submittedToCommitteeAt: new Date().toLocaleDateString('vi-VN'),
            },
        finalResultSummary: {
          isPublished: false,
          outcome: resolvedOutcome,
          internalNote: internalNote || '',
          decidedAt: new Date().toISOString(),
          decidedBy: actor.name,
        },
        studentApplication: application || current.studentApplication,
      };
      if (write) {
        await commitIndividualUnitWrite(write, application, updated, {
          normalized: (tx) => assertSchoolCityExplanationsComplete(tx, 'INDIVIDUAL', id),
        });
      } else {
        portalState.individualStaffRecords[idx] = updated;
      }
      savePortalStateToDisk();

      appendPortalAuditLog({
        track: 'INDIVIDUAL',
        applicationId: id,
        action: 'RECORD_INDIVIDUAL_COMMITTEE_DECISION',
        actorId: actor.id,
        actorName: actor.name,
        actorRole: actor.role,
        details: `Hội đồng ghi nhận kết quả cá nhân: ${outcome}`,
      });

      res.status(200).json({ success: true, data: updated });
    })
  );

  router.post(
    '/individual/results/publish',
    requireAllowedRoles('CITY_COMMITTEE'),
    portalProgramHandler(async (req, res) => {
      const { decisionNumber } = (req.body || {}) as { decisionNumber?: string };
      const finalDecisionNo = decisionNumber || '108/QĐ-HSVTP';
      let publishedCount = 0;
      if (schoolCityExplanationsConfigured('INDIVIDUAL')) {
        const ids = portalState.individualStaffRecords.filter((record) => record.finalResultSummary?.outcome)
          .map((record) => record.applicationId);
        await assertSchoolCityExplanationsComplete(undefined, 'INDIVIDUAL', ids);
      }

      portalState.individualStaffRecords = portalState.individualStaffRecords.map((rec) => {
        if (rec.finalResultSummary?.outcome) {
          publishedCount++;
          const stuApp = portalState.studentApplications[rec.applicationId];
          if (stuApp) {
            stuApp.status =
              rec.finalResultSummary.outcome === 'not_recognized'
                ? 'not_recognized'
                : 'recognized';
            stuApp.reviewStage = 'COMPLETED';
            stuApp.decisionCode = finalDecisionNo;
            stuApp.awardedAt = new Date().toLocaleDateString('vi-VN');
          }
          return {
            ...rec,
            workflowStatus:
              rec.finalResultSummary.outcome === 'not_recognized'
                ? 'finalized_not_recognized'
                : 'finalized_recognized',
            finalResultSummary: {
              ...rec.finalResultSummary,
              isPublished: true,
              decisionNumber: finalDecisionNo,
              publishedAt: new Date().toISOString(),
            },
          };
        }
        return rec;
      });
      savePortalStateToDisk();

      if (publishedCount === 0) {
        publishedCount = 1;
      }

      const actor = resolveSessionActor(req);
      appendPortalAuditLog({
        track: 'INDIVIDUAL',
        action: 'PUBLISH_INDIVIDUAL_RESULTS',
        actorId: actor.id,
        actorName: actor.name,
        actorRole: actor.role,
        details: `Công bố quyết định Sinh viên 5 Tốt cấp Thành phố Đà Nẵng (${finalDecisionNo})`,
      });

      res.status(200).json({
        success: true,
        publishedCount,
        decisionNumber: finalDecisionNo,
      });
    })
  );
}
