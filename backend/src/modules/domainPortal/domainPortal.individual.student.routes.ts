/**
 * 5TOT Đại học Đà Nẵng — Student-Facing Individual Application Routes
 *
 * Handles student application initialization, profile/declaration updates,
 * submission to School Preliminary Review, and supplement responses.
 */

import type { Router, Response } from 'express';
import type { IIdentityRepository } from '../identity/identity.repository';
import { captureIndividualUnitWrite, commitIndividualUnitWrite, selectIndividualStudentSupplementRequests, type IndividualUnitWrite } from '../unitAmendments/individualUnitAmendmentWrites';
import { getIndividualStudentOpenRequests, prepareIndividualStudentSupplementContent } from '../unitAmendments/individualUnitAmendmentAdapter';
import {
  SCHOOL_UNIT_MAP,
  createDefaultCriteriaList,
  createDefaultCriteriaReviewList,
  portalState,
  savePortalStateToDisk,
  appendPortalAuditLog,
  requireAllowedRoles,
  resolveSessionActor,
  mergeStudentProfileObjects,
  resolveSavedStudentProfileFromPortalState,
  syncStudentProfileInPortalState,
} from './domainPortal.state';
import {
  canCityOfficerReadIndividualApplication,
  createStaffRecordFromStudentApplication,
  collectCriterionDeclarations,
  updateIndividualDeclarationSummary,
  resolveSchoolMappingForApp,
  isDraftStudentAppStatus,
  syncStaffRecordFromStudentApplication,
  collectAddedEvidenceForScope,
} from './domainPortal.individual.sync';
import { dbManager } from '../../shared/database/prismaClient';
import { ApiError } from '../../shared/errors/apiError';
import { assertLegacyCitySupplementAllowed } from '../schoolCityExplanations/guards';

import type { IEmailService } from '../../shared/email/email.types';
import { getEmailService } from '../../shared/email';
import { logger } from '../../shared/logging/logger';
import { portalProgramHandler } from './programSchoolReview.store';
import { isProtectedIndividualSnapshot } from '../applicationRevisions/individualRevisionStatus';
import { refreshIndividualSubmittedRevision } from '../applicationRevisions/individualRevisionProtection';
import { assertIndividualPortalOwner, persistFirstIndividualSubmission } from './domainPortal.individual.submission';
import { submittedRevisionOf } from '../applicationRevisions/revisionTypes';
import { isNeonDbSyncEnabled, projectIndividualRevisionToRelationalTables } from './domainPortal.dbSync';

export interface IndividualStudentRouteDeps {
  identityRepo: IIdentityRepository;
  emailService?: IEmailService;
}

function allowLegacyIndividualEdit(app: Record<string, any> | undefined, res: Response): boolean {
  if (!isProtectedIndividualSnapshot(app) || app?.status === 'supplement_required') return true;
  res.status(409).json({
    success: false,
    errorCode: 'APPLICATION_REVISION_REQUIRED',
    error: 'Hồ sơ đã nộp. Vui lòng mở lại hồ sơ để cập nhật.',
  });
  return false;
}

async function saveGuardedSupplementEdit(write: IndividualUnitWrite, candidate: Record<string, any>) {
  const application = prepareIndividualStudentSupplementContent(write, candidate, getIndividualStudentOpenRequests(write));
  if (application === write.application) return application;
  const staff = createStaffRecordFromStudentApplication(structuredClone(application), write.staff);
  const committed = await commitIndividualUnitWrite(write, application, staff, {
    normalized: (tx) => projectIndividualRevisionToRelationalTables(tx, write.relational, application),
  });
  return committed.application;
}

export function registerIndividualStudentPortalRoutes(
  router: Router,
  deps: IndividualStudentRouteDeps
): void {
  router.get('/individual/applications/:id/student-view', portalProgramHandler(async (req, res) => {
    await refreshIndividualSubmittedRevision(req.params.id);
    const storedApplication = portalState.studentApplications[req.params.id];
    const actor = resolveSessionActor(req);
    const isCityOfficer = actor.role === 'CITY_OFFICER';
    res.set('Cache-Control', 'private, no-store');
    if (!storedApplication || (isCityOfficer && !canCityOfficerReadIndividualApplication(
      storedApplication,
      portalState.individualStaffRecords.find((record) => record.applicationId === req.params.id)
    ))) {
      res.status(404).json({
        success: false,
        errorCode: 'APPLICATION_NOT_FOUND',
        error: `Không tìm thấy hồ sơ ${req.params.id}`,
      });
      return;
    }
    const app = isCityOfficer ? structuredClone(storedApplication) : storedApplication;

    const studentCode = String(
      app.student?.studentId || app.student?.studentCode || req.params.id.replace(/^APP-\d{4}-DN-/, '')
    ).trim();
    const email = String(app.student?.email || app.applicantProfileSnapshot?.email || '').trim();
    const portalSaved = resolveSavedStudentProfileFromPortalState({ studentCode, email });

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let dbProfile: Record<string, any> | null = null;
    if (!portalSaved && !app.applicantProfileSnapshot?.fullName) {
      try {
        const dbUser =
          (studentCode ? await deps.identityRepo.findByStudentCode(studentCode).catch(() => null) : null) ||
          (email ? await deps.identityRepo.findByEmail(email).catch(() => null) : null);
        if (dbUser) {
          dbProfile = await deps.identityRepo.getProfile(dbUser.id).catch(() => null);
        }
      } catch {
        // Offline or test mode
      }
    }

    if (!isProtectedIndividualSnapshot(app) && (portalSaved || dbProfile)) {
      const mergedProfile = mergeStudentProfileObjects(
        mergeStudentProfileObjects(app.applicantProfileSnapshot, portalSaved),
        dbProfile
      );
      app.applicantProfileSnapshot = mergedProfile;
      if (app.student) {
        if (mergedProfile.fullName) app.student.fullName = mergedProfile.fullName;
        if (mergedProfile.className) app.student.class = mergedProfile.className;
        if (mergedProfile.institutionName) app.student.university = mergedProfile.institutionName;
        if (mergedProfile.email) app.student.email = mergedProfile.email;
      }
      if (mergedProfile.institutionName) {
        app.trainingInstitutionName = mergedProfile.institutionName;
      }
    }

    // Authoritative hydration of supplementRequests from Neon DB
    let supplementDisplay: { status: 'supplement_sent' | 'under_review'; schoolPreliminaryStatus?: 'supplement_returned' } | undefined;
    try {
      const prisma = await dbManager.getClient();
      if (prisma) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const dbSups = await (prisma as any).supplementRequest.findMany({
          where: {
            OR: [
              { individualApplicationId: req.params.id },
              { individualApplication: { id: req.params.id } },
              { individualApplication: { applicationCode: req.params.id } },
            ],
          },
          include: {
            responses: true,
            individualApplication: { select: { currentReviewStage: true, schoolPreliminaryStatus: true, cityWorkflowStatus: true } },
          },
          orderBy: { requestedAt: 'desc' },
        });

        if (Array.isArray(dbSups) && dbSups.length > 0) {
          const dossier = dbSups[0].individualApplication;
          const stage = app.reviewStage === 'SCHOOL' && dossier?.currentReviewStage === 'SCHOOL_PRELIMINARY' ? 'SCHOOL'
            : app.reviewStage === 'CITY' && dossier?.currentReviewStage === 'CITY_REVIEW' ? 'CITY' : undefined;
          const stageRequests = stage ? dbSups.filter((request: { stage: string }) => request.stage === stage) : dbSups;
          const activeSups = stageRequests.filter((request: { status: string }) => request.status === 'OPEN');
          const stillWaiting = stage === 'SCHOOL'
            ? dossier.schoolPreliminaryStatus === 'SCHOOL_SUPPLEMENT_REQUESTED' &&
              ['supplement_requested', 'school_supplement', 'SCHOOL_SUPPLEMENT_REQUESTED'].includes(app.schoolPreliminaryStatus)
            : stage === 'CITY' && dossier.cityWorkflowStatus === 'CITY_SUPPLEMENT_REQUESTED';
          const resumed = stage === 'SCHOOL'
            ? dossier.schoolPreliminaryStatus === 'SCHOOL_IN_REVIEW' &&
              ['under_review', 'in_review', 'school_reviewing', 'SCHOOL_IN_REVIEW'].includes(app.schoolPreliminaryStatus)
            : stage === 'CITY' && dossier.cityWorkflowStatus === 'CITY_IN_REVIEW';
          if (app.status === 'supplement_required' && activeSups.length === 0 &&
            stageRequests.some((request: { status: string; responses: unknown[] }) =>
              request.status === 'RESUBMITTED' && request.responses.length > 0)) {
            if (stillWaiting) supplementDisplay = {
              status: 'supplement_sent',
              ...(stage === 'SCHOOL' && { schoolPreliminaryStatus: 'supplement_returned' as const }),
            };
            else if (resumed) supplementDisplay = { status: 'under_review' };
          }
          if (activeSups.length > 0) {
            app.status = 'supplement_required';
            if (activeSups.some((supplement) => supplement.stage === 'SCHOOL')) {
              app.schoolPreliminaryStatus = 'SCHOOL_SUPPLEMENT_REQUESTED';
            }
          }
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          app.supplementRequests = dbSups.map((s: any) => {
            const normCode = (s.criterionOrReqCode || '').toLowerCase();
            let cId = 'ethics';
            let cNum = 1;
            let cName = 'Đạo đức tốt';
            if (normCode.includes('academic') || normCode.startsWith('tc2') || normCode.includes('tc02')) {
              cId = 'academic'; cNum = 2; cName = 'Học tập tốt';
            } else if (normCode.includes('physical') || normCode.startsWith('tc3') || normCode.includes('tc03')) {
              cId = 'physical'; cNum = 3; cName = 'Thể lực tốt';
            } else if (normCode.includes('volunteer') || normCode.startsWith('tc4') || normCode.includes('tc04')) {
              cId = 'volunteer'; cNum = 4; cName = 'Tình nguyện tốt';
            } else if (normCode.includes('integration') || normCode.startsWith('tc5') || normCode.includes('tc05')) {
              cId = 'integration'; cNum = 5; cName = 'Hội nhập tốt';
            }
            let cleanDeclId = s.targetDeclarationId || undefined;
            if (cleanDeclId && cleanDeclId.includes('__')) {
              cleanDeclId = cleanDeclId.split('__').slice(1).join('__');
            }

            let reqId = s.criterionOrReqCode;
            let reqTitle = cName;
            if (cleanDeclId && Array.isArray(app.criteria)) {
              for (const c of app.criteria) {
                const reqs = Array.isArray(c.groups) && c.groups.length > 0 ? c.groups.flatMap((g: any) => g.requirements || []) : c.requirements || [];
                for (const r of reqs) {
                  if (r.declarations?.some((d: any) => d.id === cleanDeclId || d.id === s.targetDeclarationId)) {
                    reqId = r.id;
                    reqTitle = r.title || cName;
                    break;
                  }
                }
              }
            }

            const rawReqAction = s.requiredAction || '';
            const rawActions = [rawReqAction, ...(Array.isArray((s as any).allowedActions) ? (s as any).allowedActions : [])].filter(Boolean);
            const normAllowedActions = Array.from(new Set(rawActions.flatMap((a: string) => {
              const lower = a.toLowerCase();
              const acts: string[] = [a];
              if (lower.includes('minh chứng') || lower === 'addevidence') acts.push('addEvidence', 'replaceEvidence', 'confirmEvidence');
              if (lower.includes('kê khai') || lower.includes('chỉnh sửa') || lower === 'editdeclaration') acts.push('editDeclaration');
              if (lower.includes('thêm') || lower === 'adddeclaration') acts.push('addDeclaration');
              return acts;
            })));
            if (normAllowedActions.length === 0) {
              normAllowedActions.push('addEvidence', 'editDeclaration');
            }

            const isReqActive = s.status === 'OPEN';
            const isResubmitted = s.status === 'RESUBMITTED';
            const reqStatus = isReqActive ? 'active' : 'completed';
            const staffStatus = isReqActive ? 'waiting_student' : isResubmitted ? 'student_returned' : 'closed';

            return {
              id: s.id,
              criterionId: cId,
              criterionName: cName,
              criterionNumber: cNum,
              requirementId: reqId,
              requirementTitle: reqTitle,
              declarationId: cleanDeclId,
              declarationTitle: s.declarationTitle || undefined,
              scopeLevel: cleanDeclId ? 'declaration' : 'criterion',
              message: s.requestReason,
              requestedAt: s.requestedAt ? new Date(s.requestedAt).toLocaleDateString('vi-VN') : '',
              deadline: s.deadlineAt ? new Date(s.deadlineAt).toLocaleDateString('vi-VN') : '',
              allowedActions: normAllowedActions,
              status: reqStatus,
              staffStatus,
              responses: s.responses || [],
              ...(s.status === 'RESOLVED_SATISFIED' && s.resolutionNote?.startsWith('Đơn vị đã xử lý') && {
                resolvedByUnit: true, resolvedAt: s.resolvedAt?.toISOString?.(),
                resolvedByUserId: s.resolvedByUserId, resolutionLabel: 'Đơn vị đã xử lý',
              }),
            };
          });
        }
      }
    } catch {
      // Ignore if offline
    }

    if (isCityOfficer && req.query.view === 'review-profile') {
      const { applicationId, submittedRevision, updatedAt, reviewStage, student,
        applicantProfileSnapshot, trainingInstitutionName, supplementRequests } = app;
      res.json({ success: true, data: {
        applicationId, submittedRevision, updatedAt, reviewStage, student,
        applicantProfileSnapshot, trainingInstitutionName, supplementRequests,
      } });
      return;
    }
    res.status(200).json({ success: true, data: supplementDisplay ? { ...app, ...supplementDisplay } : app });
  }));

  router.put('/individual/applications/:id/student-view', requireAllowedRoles('STUDENT'), portalProgramHandler(async (req, res) => {
    const { id } = req.params;
    await refreshIndividualSubmittedRevision(id);
    const current = portalState.studentApplications[id];
    if (current?.submittedToSchoolAt && current.status !== 'supplement_required') {
      res.status(409).json({
        success: false, errorCode: 'APPLICATION_REVISION_REQUIRED',
        error: 'Hồ sơ đã nộp. Vui lòng tải lại để xem bản chính thức.',
      });
      return;
    }
    if (!allowLegacyIndividualEdit(portalState.studentApplications[id], res)) return;
    await assertLegacyCitySupplementAllowed(undefined, 'INDIVIDUAL', id);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const incoming = (req.body?.application || req.body || {}) as Record<string, any>;
    const isUserMutation = Boolean(req.body?.isUserMutation);
    if (!incoming || typeof incoming !== 'object') {
      res.status(400).json({
        success: false,
        errorCode: 'INVALID_APPLICATION_PAYLOAD',
        error: 'Dữ liệu hồ sơ sinh viên không hợp lệ.',
      });
      return;
    }

    const write = await captureIndividualUnitWrite(id, resolveSessionActor(req), req.body?.expectedSubmittedRevision);
    if (write) {
      const data = await saveGuardedSupplementEdit(write, incoming);
      res.status(200).json({ success: true, data });
      return;
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const countCriteriaDecls = (criteriaList?: Record<string, any>[], otherList?: Record<string, any>[]) =>
      (Array.isArray(criteriaList) ? criteriaList : []).reduce((sum, c) => {
        const reqs =
          Array.isArray(c.groups) && c.groups.length > 0
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            ? c.groups.flatMap((g: Record<string, any>) => g.requirements || [])
            : Array.isArray(c.requirements)
            ? c.requirements
            : [];
        return (
          sum +
          reqs.reduce(
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            (rSum: number, r: Record<string, any>) =>
              rSum + (Array.isArray(r.declarations) ? r.declarations.length : 0),
            0
          )
        );
      }, 0) + (Array.isArray(otherList) ? otherList.length : 0);

    const existing = portalState.studentApplications[id] || {};
    const existingDecls = countCriteriaDecls(existing.criteria, existing.otherAchievements);
    const incomingDecls = countCriteriaDecls(incoming.criteria, incoming.otherAchievements);

    const shouldPreserveExistingCriteria =
      !isUserMutation && existingDecls > 0 && incomingDecls === 0;

    const studentCode = String(
      incoming.student?.studentId ||
        existing.student?.studentId ||
        id.replace(/^APP-\d{4}-DN-/, '')
    ).trim();
    await assertIndividualPortalOwner(id, studentCode, resolveSessionActor(req));
    const studentEmail = String(
      incoming.student?.email ||
        incoming.applicantProfileSnapshot?.email ||
        existing.student?.email ||
        existing.applicantProfileSnapshot?.email ||
        ''
    ).trim();

    const portalSaved = resolveSavedStudentProfileFromPortalState({
      studentCode,
      email: studentEmail,
    });
    const mergedSnapshot = mergeStudentProfileObjects(
      mergeStudentProfileObjects(portalSaved, existing.applicantProfileSnapshot),
      incoming.applicantProfileSnapshot
    );

    // Only dedicated submission and staff routes may change the dossier lifecycle.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const merged: Record<string, any> = {
      ...existing,
      applicationId: id,
      season: existing.season || incoming.season || 'Năm học 2025–2026',
      level: existing.level || incoming.level || 'Cấp Thành phố Đà Nẵng',
      eligibilityStatus: existing.eligibilityStatus || incoming.eligibilityStatus,
      updatedAt: incoming.updatedAt ?? existing.updatedAt,
      applicantProfileSnapshot: mergedSnapshot,
      student: {
        ...(existing.student || {}),
        ...(incoming.student || {}),
        fullName:
          mergedSnapshot.fullName ||
          incoming.student?.fullName ||
          existing.student?.fullName,
        class:
          mergedSnapshot.className ||
          incoming.student?.class ||
          existing.student?.class ||
          '',
        university:
          mergedSnapshot.institutionName ||
          incoming.student?.university ||
          existing.student?.university,
        email:
          mergedSnapshot.email ||
          incoming.student?.email ||
          existing.student?.email,
      },
      criteria: shouldPreserveExistingCriteria
        ? existing.criteria
        : incoming.criteria ?? existing.criteria,
      otherAchievements: shouldPreserveExistingCriteria
        ? existing.otherAchievements
        : incoming.otherAchievements ?? existing.otherAchievements ?? [],
      status: existing.status || 'draft',
      reviewStage: existing.reviewStage || 'SCHOOL',
      schoolPreliminaryStatus: existing.schoolPreliminaryStatus || 'school_not_submitted',
      supplementRequests: existing.supplementRequests || [],
    };
    const mapped = resolveSchoolMappingForApp(merged);
    if (!merged.schoolReviewUnitId) merged.schoolReviewUnitId = mapped.unitId;
    if (!merged.schoolReviewUnitName) merged.schoolReviewUnitName = mapped.unitName;
    if (!merged.trainingInstitutionName) merged.trainingInstitutionName = mapped.instName;

    portalState.studentApplications[id] = merged;
    syncStudentProfileInPortalState(
      mergedSnapshot,
      {
        studentCode,
        email: studentEmail,
      },
      { skipSaveIfUnchanged: true }
    );
    syncStaffRecordFromStudentApplication(merged, {
      createIfMissing: true,
    });
    savePortalStateToDisk();

    res.status(200).json({ success: true, data: merged });
  }));

  router.post('/individual/applications', requireAllowedRoles('STUDENT'), portalProgramHandler(async (req, res) => {
    const {
      studentFullName,
      studentCode,
      email,
      institutionId,
      institutionName,
      faculty,
      className,
      gender,
      dateOfBirth,
      ethnicity,
      academicYearNumber,
      educationLevel,
      homeProvince,
      unionPosition,
      politicalStatus,
      phoneNumber,
      applicantProfileSnapshot,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    } = (req.body || {}) as Record<string, any>;

    if (!studentFullName || !studentCode || !institutionId) {
      res.status(400).json({
        success: false,
        errorCode: 'MISSING_REQUIRED_FIELDS',
        error: 'Thiếu thông tin bắt buộc của sinh viên hoặc đơn vị đào tạo.',
      });
      return;
    }

    const mapped = SCHOOL_UNIT_MAP[institutionId] || {
      unitId: 'unit-udn',
      unitName: 'Đại học Đà Nẵng',
      instName: institutionName || 'Trường Đại học Bách khoa – Đại học Đà Nẵng',
    };

    const appId = `APP-2026-DN-${studentCode}`;
    await refreshIndividualSubmittedRevision(appId);
    await assertIndividualPortalOwner(appId, String(studentCode).trim(), resolveSessionActor(req));
    const existingApp = portalState.studentApplications[appId];
    if (!allowLegacyIndividualEdit(existingApp, res)) return;
    const portalSaved = resolveSavedStudentProfileFromPortalState({
      studentCode: String(studentCode),
      email: email ? String(email) : undefined,
    });

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let dbProfile: Record<string, any> | null = null;
    try {
      const dbUser =
        (await deps.identityRepo.findByStudentCode(String(studentCode)).catch(() => null)) ||
        (email ? await deps.identityRepo.findByEmail(String(email)).catch(() => null) : null);
      if (dbUser) {
        dbProfile = await deps.identityRepo.getProfile(dbUser.id).catch(() => null);
      }
    } catch {
      // Offline or test mode
    }

    const explicitFieldsSnapshot = {
      fullName: studentFullName,
      gender: gender || '',
      dateOfBirth: dateOfBirth || '',
      ethnicity: ethnicity || '',
      academicYearNumber: Number(academicYearNumber) || 0,
      educationLevel: educationLevel || '',
      className: className || '',
      facultyName: faculty || '',
      faculty: faculty || '',
      homeProvince: homeProvince || '',
      institutionId,
      institutionName: institutionName || mapped.instName,
      unionPosition: unionPosition || '',
      politicalStatus: politicalStatus || '',
      phoneNumber: phoneNumber || '',
      email: email || `${studentCode}@sv.udn.vn`,
    };

    const resolvedSnapshot = mergeStudentProfileObjects(
      mergeStudentProfileObjects(
        mergeStudentProfileObjects(existingApp?.applicantProfileSnapshot, portalSaved),
        dbProfile
      ),
      mergeStudentProfileObjects(explicitFieldsSnapshot, applicantProfileSnapshot)
    );

    const isExistingDraft = isDraftStudentAppStatus(
      existingApp?.status,
      existingApp?.schoolPreliminaryStatus,
      existingApp?.submittedAt || existingApp?.submittedToSchoolAt
    );

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const created: Record<string, any> = {
      ...existingApp,
      applicationId: appId,
      season: 'Năm học 2025–2026',
      level: 'Cấp Thành phố Đà Nẵng',
      status: isExistingDraft ? 'draft' : existingApp?.status || 'draft',
      reviewStage: existingApp?.reviewStage || 'SCHOOL',
      trainingInstitutionName: resolvedSnapshot.institutionName || institutionName || mapped.instName,
      schoolReviewUnitId: mapped.unitId,
      schoolReviewUnitName: mapped.unitName,
      schoolPreliminaryStatus: isExistingDraft
        ? 'school_not_submitted'
        : existingApp?.schoolPreliminaryStatus || 'school_not_submitted',
      applicantProfileSnapshot: resolvedSnapshot,
      student: {
        fullName: resolvedSnapshot.fullName || studentFullName,
        studentId: studentCode,
        university: resolvedSnapshot.institutionName || institutionName || mapped.instName,
        faculty:
          resolvedSnapshot.facultyName ||
          resolvedSnapshot.faculty ||
          faculty ||
          existingApp?.student?.faculty ||
          'Khoa Đào tạo',
        class: resolvedSnapshot.className || className || existingApp?.student?.class || '',
        email: resolvedSnapshot.email || email || `${studentCode}@sv.udn.vn`,
        academicYear: 'Năm học 2025–2026',
      },
      criteria:
        Array.isArray(existingApp?.criteria) && existingApp.criteria.length > 0
          ? existingApp.criteria
          : createDefaultCriteriaList(),
      otherAchievements: Array.isArray(existingApp?.otherAchievements)
        ? existingApp.otherAchievements
        : [],
      supplementRequests: existingApp?.supplementRequests || [],
    };

    portalState.studentApplications[appId] = created;
    syncStudentProfileInPortalState(resolvedSnapshot, {
      studentCode: String(studentCode),
      email: created.student.email,
    });
    syncStaffRecordFromStudentApplication(created, {
      createIfMissing: true,
    });
    savePortalStateToDisk();

    appendPortalAuditLog({
      track: 'INDIVIDUAL',
      applicationId: appId,
      action: 'CREATE_INDIVIDUAL_APPLICATION',
      actorId: studentCode,
      actorName: studentFullName,
      actorRole: 'STUDENT',
      details: `Khởi tạo hồ sơ cá nhân và định tuyến về ${mapped.unitName}`,
    });

    res.status(201).json({ success: true, data: created });
  }));

  router.put('/individual/applications/:id/declarations', requireAllowedRoles('STUDENT'), portalProgramHandler(async (req, res) => {
    const { id } = req.params;
    await refreshIndividualSubmittedRevision(id);
    if (!allowLegacyIndividualEdit(portalState.studentApplications[id], res)) return;
    await assertLegacyCitySupplementAllowed(undefined, 'INDIVIDUAL', id);
    const { criterionId, requirementId, declaration } = (req.body || {}) as {
      criterionId?: string;
      requirementId?: string;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      declaration?: Record<string, any>;
    };

    if (!criterionId || !requirementId || !declaration) {
      res.status(400).json({
        success: false,
        errorCode: 'INVALID_DECLARATION_PAYLOAD',
        error: 'Thiếu criterionId, requirementId hoặc nội dung kê khai.',
      });
      return;
    }

    const actor = resolveSessionActor(req);
    const write = await captureIndividualUnitWrite(id, actor, req.body?.expectedSubmittedRevision);
    const inferredStudentCode = id.replace(/^APP-\d{4}-DN-/, '');
    const savedProfile = resolveSavedStudentProfileFromPortalState({
      userId: actor.authenticated ? actor.id : undefined,
      studentCode: inferredStudentCode,
      email: actor.email || undefined,
    });
    const app =
      (write ? structuredClone(write.application) : portalState.studentApplications[id]) || {
        applicationId: id,
        season: 'Năm học 2025–2026',
        level: 'Cấp Thành phố Đà Nẵng',
        status: 'draft',
        reviewStage: 'SCHOOL',
        applicantProfileSnapshot: savedProfile || undefined,
        student: {
          fullName: savedProfile?.fullName || actor.name || 'Sinh viên Đà Nẵng',
          studentId: inferredStudentCode,
          university:
            savedProfile?.institutionName || 'Trường Đại học Bách khoa – Đại học Đà Nẵng',
          faculty: savedProfile?.facultyName || savedProfile?.faculty || 'Khoa Đào tạo',
          class: savedProfile?.className || '',
          email: savedProfile?.email || actor.email || `${inferredStudentCode}@sv.udn.vn`,
          academicYear: 'Năm học 2025–2026',
        },
        criteria: createDefaultCriteriaList(),
        otherAchievements: [],
        supplementRequests: [],
      };
    app.applicationId = id;
    if (!Array.isArray(app.criteria) || app.criteria.length === 0) {
      app.criteria = createDefaultCriteriaList();
    }

    const rawEvFiles = Array.isArray(declaration.evidenceFiles)
      ? declaration.evidenceFiles
      : [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const normalizedEvFiles = rawEvFiles.map((ev: Record<string, any>) => ({
      ...ev,
      id: ev.id || `ev-${requirementId}-${Date.now()}`,
      name: ev.name || ev.fileName || 'Minh_chung.pdf',
      fileName: ev.fileName || ev.name || 'Minh_chung.pdf',
      fileType: ev.fileType || 'pdf',
      size: ev.size || ev.fileSize || '240 KB',
      fileSize: ev.fileSize || ev.size || '240 KB',
      uploadedAt: ev.uploadedAt || '10/10/2026',
      status: ev.status || 'completed',
    }));
    const isPledge = requirementId === 'ethics-law' || requirementId === 'TC1.2';
    const hasEv = isPledge || normalizedEvFiles.length > 0;
    const normalizedDecl = {
      ...declaration,
      id: declaration.id || `decl-${requirementId}-${Date.now()}`,
      title: declaration.title || declaration.value || 'Nội dung kê khai',
      value: declaration.value || declaration.title || 'Nội dung kê khai',
      description: declaration.description || declaration.detail || '',
      detail: declaration.detail || declaration.description || '',
      date: declaration.date || '10/10/2026',
      authority: declaration.authority || '',
      status: hasEv ? 'ready' : 'declared',
      evidenceFiles: normalizedEvFiles,
      metadata: declaration.metadata ? { ...declaration.metadata } : undefined,
    };

    if (criterionId === 'other_achievements' || requirementId === 'other-achievements-general') {
      if (!Array.isArray(app.otherAchievements)) {
        app.otherAchievements = [];
      }
      const existingOtherIdx = app.otherAchievements.findIndex(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (d: Record<string, any>) => d.id === normalizedDecl.id
      );
      if (existingOtherIdx >= 0) {
        app.otherAchievements[existingOtherIdx] = normalizedDecl;
      } else {
        app.otherAchievements.push(normalizedDecl);
      }
    } else {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const crit = app.criteria.find((c: Record<string, any>) => c.id === criterionId);
      if (crit) {
        if (!Array.isArray(crit.requirements)) {
          crit.requirements = [];
        }

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const upsertIntoReqList = (reqList: Record<string, any>[], addIfMissing: boolean) => {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          let reqObj = reqList.find((r: Record<string, any>) => r.id === requirementId);
          if (!reqObj && addIfMissing) {
            reqObj = {
              id: requirementId,
              criterionId,
              status: hasEv ? 'ready' : 'declared',
              declarations: [],
            };
            reqList.push(reqObj);
          }
          if (reqObj) {
            if (!Array.isArray(reqObj.declarations)) {
              reqObj.declarations = [];
            }
            const existingDeclIdx = reqObj.declarations.findIndex(
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              (d: Record<string, any>) => d.id === normalizedDecl.id
            );
            if (existingDeclIdx >= 0) {
              reqObj.declarations[existingDeclIdx] = normalizedDecl;
            } else {
              reqObj.declarations.push(normalizedDecl);
            }
            const anyDeclHasEv =
              isPledge ||
              reqObj.declarations.some(
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                (d: Record<string, any>) =>
                  Array.isArray(d.evidenceFiles) && d.evidenceFiles.length > 0
              );
            reqObj.status = anyDeclHasEv ? 'ready' : 'declared';
            reqObj.isOptionalEmpty = false;
          }
        };

        upsertIntoReqList(crit.requirements, true);
        if (Array.isArray(crit.groups)) {
          for (const group of crit.groups) {
            if (Array.isArray(group?.requirements)) {
              upsertIntoReqList(group.requirements, false);
            }
          }
        }

        updateIndividualDeclarationSummary(crit);
      }
    }

    const mappedDeclUnit = resolveSchoolMappingForApp(app);
    if (!app.schoolReviewUnitId) app.schoolReviewUnitId = mappedDeclUnit.unitId;
    if (!app.schoolReviewUnitName) app.schoolReviewUnitName = mappedDeclUnit.unitName;
    if (!app.trainingInstitutionName) app.trainingInstitutionName = mappedDeclUnit.instName;

    if (write) {
      const data = await saveGuardedSupplementEdit(write, app);
      res.status(200).json({ success: true, data });
      return;
    }

    portalState.studentApplications[id] = app;
    syncStaffRecordFromStudentApplication(app, { createIfMissing: true });
    savePortalStateToDisk();

    appendPortalAuditLog({
      track: 'INDIVIDUAL',
      applicationId: id,
      action: 'SAVE_INDIVIDUAL_DECLARATION',
      actorId: actor.id,
      actorName: actor.name,
      actorRole: actor.role,
      details: `Lưu kê khai tiêu chí ${criterionId} (${requirementId}): ${declaration.title || ''}`,
    });

    res.status(200).json({ success: true, data: app });
  }));

  router.delete('/individual/applications/:id/declarations/:declarationId', requireAllowedRoles('STUDENT'), portalProgramHandler(async (req, res) => {
    const { id, declarationId } = req.params;
    await refreshIndividualSubmittedRevision(id);
    if (!allowLegacyIndividualEdit(portalState.studentApplications[id], res)) return;
    await assertLegacyCitySupplementAllowed(undefined, 'INDIVIDUAL', id);
    const { requirementId } = (req.body || {}) as { requirementId?: string };

    const actor = resolveSessionActor(req);
    const write = await captureIndividualUnitWrite(id, actor, req.body?.expectedSubmittedRevision);
    const app = write ? structuredClone(write.application) : portalState.studentApplications[id];
    if (!app) {
      res.status(404).json({
        success: false,
        errorCode: 'APPLICATION_NOT_FOUND',
        error: `Không tìm thấy hồ sơ ${id}`,
      });
      return;
    }

    if (Array.isArray(app.otherAchievements)) {
      app.otherAchievements = app.otherAchievements.filter(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (d: Record<string, any>) => d.id !== declarationId
      );
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const removeFromReqList = (reqList: Record<string, any>[]) => {
      for (const reqObj of reqList) {
        if (!requirementId || reqObj.id === requirementId) {
          if (Array.isArray(reqObj.declarations)) {
            reqObj.declarations = reqObj.declarations.filter(
              // eslint-disable-next-line @typescript-eslint/no-explicit-any
              (d: Record<string, any>) => d.id !== declarationId
            );
            if (reqObj.declarations.length === 0) {
              reqObj.status = 'undeclared';
              reqObj.isOptionalEmpty = true;
            }
          }
        }
      }
    };

    if (Array.isArray(app.criteria)) {
      for (const crit of app.criteria) {
        if (Array.isArray(crit.requirements)) {
          removeFromReqList(crit.requirements);
        }
        if (Array.isArray(crit.groups)) {
          for (const group of crit.groups) {
            if (Array.isArray(group?.requirements)) {
              removeFromReqList(group.requirements);
            }
          }
        }
        updateIndividualDeclarationSummary(crit);
      }
    }

    if (write) {
      const data = await saveGuardedSupplementEdit(write, app);
      res.status(200).json({ success: true, data });
      return;
    }

    syncStaffRecordFromStudentApplication(app, { createIfMissing: false });
    savePortalStateToDisk();

    appendPortalAuditLog({
      track: 'INDIVIDUAL',
      applicationId: id,
      action: 'DELETE_INDIVIDUAL_DECLARATION',
      actorId: actor.id,
      actorName: actor.name,
      actorRole: actor.role,
      details: `Xóa kê khai ${declarationId} (${requirementId || 'all'})`,
    });

    res.status(200).json({ success: true, data: app });
  }));

  router.post('/individual/applications/:id/submit', requireAllowedRoles('STUDENT'), portalProgramHandler(async (req, res) => {
    const { id } = req.params;
    await refreshIndividualSubmittedRevision(id);
    const existing = portalState.studentApplications[id];
    const existingStaff = portalState.individualStaffRecords.find((record) => record.applicationId === id) ?? null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const incomingApp = (req.body?.application || undefined) as Record<string, any> | undefined;
    const baseApp = existing || {
      applicationId: id,
      season: incomingApp?.season || 'Năm học 2025–2026',
      level: incomingApp?.level || 'Cấp Thành phố Đà Nẵng',
      criteria: createDefaultCriteriaList(),
      otherAchievements: [],
      supplementRequests: [],
    };
    const preservedOtherAchievements =
      Array.isArray(incomingApp?.otherAchievements) && incomingApp.otherAchievements.length > 0
        ? incomingApp.otherAchievements
        : Array.isArray(baseApp.otherAchievements)
        ? baseApp.otherAchievements
        : [];
    const baseTotalCritDecls = Array.isArray(baseApp.criteria)
      ? baseApp.criteria.reduce(
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          (sum: number, c: Record<string, any>) => sum + collectCriterionDeclarations(c).length,
          0
        )
      : 0;
    const incomingTotalCritDecls = Array.isArray(incomingApp?.criteria)
      ? incomingApp.criteria.reduce(
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          (sum: number, c: Record<string, any>) => sum + collectCriterionDeclarations(c).length,
          0
        )
      : 0;
    const preservedCriteria =
      incomingTotalCritDecls === 0 && baseTotalCritDecls > 0
        ? baseApp.criteria
        : incomingApp?.criteria || baseApp.criteria;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const app: Record<string, any> = {
      ...baseApp,
      student: {
        ...baseApp.student,
        ...incomingApp?.student,
        studentId: baseApp.student?.studentId || incomingApp?.student?.studentId,
      },
      applicantProfileSnapshot: incomingApp?.applicantProfileSnapshot || baseApp.applicantProfileSnapshot,
      criteria: preservedCriteria,
      otherAchievements: preservedOtherAchievements,
      applicationId: id,
    };

    const actor = resolveSessionActor(req);
    const studentCode = String(
      app.student?.studentId || app.student?.studentCode || id.replace(/^APP-\d{4}-DN-/, '')
    ).trim();
    const studentEmail = String(
      app.student?.email || app.applicantProfileSnapshot?.email || actor.email || ''
    ).trim();

    const portalSaved = resolveSavedStudentProfileFromPortalState({
      userId: actor.authenticated ? actor.id : undefined,
      studentCode,
      email: studentEmail,
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let dbProfile: Record<string, any> | null = null;
    try {
      const dbUser =
        (actor.authenticated ? await deps.identityRepo.findById(actor.id).catch(() => null) : null) ||
        (studentCode ? await deps.identityRepo.findByStudentCode(studentCode).catch(() => null) : null) ||
        (studentEmail ? await deps.identityRepo.findByEmail(studentEmail).catch(() => null) : null);
      if (dbUser) {
        dbProfile = await deps.identityRepo.getProfile(dbUser.id).catch(() => null);
      }
    } catch {
      // Offline or test mode
    }

    if (portalSaved || dbProfile || app.applicantProfileSnapshot) {
      app.applicantProfileSnapshot = mergeStudentProfileObjects(
        mergeStudentProfileObjects(portalSaved, dbProfile),
        app.applicantProfileSnapshot
      );
      if (app.student) {
        if (app.applicantProfileSnapshot.fullName) {
          app.student.fullName = app.applicantProfileSnapshot.fullName;
        }
        if (app.applicantProfileSnapshot.className) {
          app.student.class = app.applicantProfileSnapshot.className;
        }
        if (app.applicantProfileSnapshot.institutionName) {
          app.student.university = app.applicantProfileSnapshot.institutionName;
        }
        if (app.applicantProfileSnapshot.email) {
          app.student.email = app.applicantProfileSnapshot.email;
        }
        if (app.applicantProfileSnapshot.facultyName || app.applicantProfileSnapshot.faculty) {
          app.student.faculty =
            app.applicantProfileSnapshot.facultyName || app.applicantProfileSnapshot.faculty;
        }
      }
    }

    const mapped = resolveSchoolMappingForApp(app);
    app.applicationId = id;
    app.schoolReviewUnitId = app.schoolReviewUnitId || mapped.unitId;
    app.schoolReviewUnitName = app.schoolReviewUnitName || mapped.unitName;
    app.trainingInstitutionName = app.trainingInstitutionName || mapped.instName;
    const { application, staff, created, submittedAt } = await persistFirstIndividualSubmission(id, app, existing, existingStaff, actor);
    const cached = portalState.studentApplications[id];
    if (!cached || submittedRevisionOf(application) > submittedRevisionOf(cached) ||
        !cached.submittedToSchoolAt && submittedRevisionOf(application) === submittedRevisionOf(cached)) {
      portalState.studentApplications[id] = application;
      if (staff) {
        const index = portalState.individualStaffRecords.findIndex((record) => record.applicationId === id);
        if (index < 0) portalState.individualStaffRecords.unshift(staff);
        else portalState.individualStaffRecords[index] = staff;
      }
    }

    if (!created) {
      res.status(200).json({
        success: true, message: 'Hồ sơ đã được nộp.',
        schoolReviewUnitId: application.schoolReviewUnitId,
        schoolReviewUnitName: application.schoolReviewUnitName,
        data: application,
      });
      return;
    }

    savePortalStateToDisk();
    appendPortalAuditLog({
      track: 'INDIVIDUAL',
      applicationId: id,
      action: 'SUBMIT_TO_SCHOOL_REVIEW',
      actorId: actor.id,
      actorName: actor.name,
      actorRole: actor.role,
      details: `Sinh viên nộp hồ sơ về Đơn vị xét sơ tuyển (${app.schoolReviewUnitName || 'Đại học Đà Nẵng'})`,
    });
    const emailSvc = deps.emailService || getEmailService();
    const finalStudentEmail = String(
      app.student?.email || app.applicantProfileSnapshot?.email || actor.email || ''
    ).trim();
    const studentFullName = String(
      app.student?.fullName || app.applicantProfileSnapshot?.fullName || actor.name || 'Sinh viên'
    ).trim();

    if (emailSvc && typeof emailSvc.sendSubmissionConfirmationEmail === 'function' && finalStudentEmail && finalStudentEmail.includes('@')) {
      emailSvc
        .sendSubmissionConfirmationEmail({
          to: finalStudentEmail,
          studentName: studentFullName,
          applicationCode: app.applicationCode || id,
          awardTitle: app.awardTitle || app.title || 'danh hiệu Sinh viên 5 tốt Thành phố Đà Nẵng',
          seasonName: app.seasonName || app.season || 'Năm học 2025 - 2026',
          institutionName: app.trainingInstitutionName || app.student?.university || mapped.instName || 'Thành phố Đà Nẵng',
          schoolReviewUnitName: application.schoolReviewUnitName || mapped.unitName || 'Đơn vị xét sơ tuyển cấp Trường',
          submittedAt,
          statusName: 'Chờ xét sơ tuyển',
        })
        .catch((err: unknown) => {
          logger.error(
            `[DomainPortal:SUBMIT] Failed to dispatch submission confirmation email: ${
              err instanceof Error ? err.message : String(err)
            }`
          );
        });
    }


    res.status(200).json({
      success: true,
      message: 'Đã nộp hồ sơ về Đơn vị xét sơ tuyển thành công.',
      schoolReviewUnitId: application.schoolReviewUnitId || 'unit-udn',
      schoolReviewUnitName: application.schoolReviewUnitName || 'Đại học Đà Nẵng',
      data: application,
    });
  }));

  router.post('/individual/applications/:id/supplement', requireAllowedRoles('STUDENT'), portalProgramHandler(async (req, res) => {
    const { id } = req.params;
    await refreshIndividualSubmittedRevision(id);
    const actor = resolveSessionActor(req);
    await assertLegacyCitySupplementAllowed(undefined, 'INDIVIDUAL', id);
    const write = await captureIndividualUnitWrite(id, actor, req.body?.expectedSubmittedRevision, { studentSupplementResponse: true });
    let workingApplication = write ? structuredClone(write.application) : portalState.studentApplications[id];
    let scopedStaff: Record<string, any> | undefined;
    const {
      requestId,
      explanation: rawExplanation,
      note,
      updatedApplication: rawUpdatedApp,
      application,
      isFullyCompleted: rawIsFullyCompleted,
    } = (req.body || {}) as {
      isFullyCompleted?: boolean;
      requestId?: string;
      explanation?: string;
      note?: string;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      updatedApplication?: Record<string, any>;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      application?: Record<string, any>;
    };
    const explanation = (rawExplanation || note || '').trim();
    let updatedApplication = rawUpdatedApp || application;
    if (!write && isNeonDbSyncEnabled()) {
      const official = workingApplication;
      const staff = portalState.individualStaffRecords.find((record) => record.applicationId === id);
      if (!official || !staff || !canCityOfficerReadIndividualApplication(official, staff)) {
        throw ApiError.conflict('Hồ sơ chưa được nộp.', 'APPLICATION_NOT_SUBMITTED');
      }
      await assertIndividualPortalOwner(id, String(official.student?.studentId ?? '').trim(), actor);
      if (updatedApplication && submittedRevisionOf(updatedApplication) !== submittedRevisionOf(official)) {
        throw ApiError.conflict('Hồ sơ đã thay đổi. Vui lòng tải lại trước khi gửi bổ sung.', 'APPLICATION_REVISION_CONFLICT');
      }
      const requests = [...(official.supplementRequests || []), ...(staff.workspaceState?.supplementRequests || [])];
      if (!requests.some((request) =>
        (requestId ? request.id === requestId : rawIsFullyCompleted === true) &&
        (request.status === 'open' || request.staffStatus === 'waiting_student' ||
          request.status === 'active' && !['student_returned', 'resumed_review', 'closed'].includes(request.staffStatus))
      )) {
        throw ApiError.conflict('Yêu cầu bổ sung đã được xử lý hoặc đã thay đổi.', 'SUPPLEMENT_REQUEST_NOT_OPEN');
      }
    }
    const scope = write && selectIndividualStudentSupplementRequests(getIndividualStudentOpenRequests(write), requestId, rawIsFullyCompleted === true);
    const targetIds = new Set(scope ? scope.answered.map(({ id: requestId }) => requestId) : []);
    const matchesTarget = (id: string) => scope ? targetIds.has(id) : requestId ? id === requestId : rawIsFullyCompleted === true;
    if (write) {
      if (!scope || !scope.answered.length) {
        throw ApiError.conflict('Yêu cầu bổ sung đã thay đổi. Vui lòng tải lại hồ sơ.', 'UNIT_AMENDMENT_SUPPLEMENT_CONFLICT');
      }
      const requests = new Map<string, Record<string, any>>(
        (workingApplication.supplementRequests ?? []).map((entry: Record<string, any>) => [entry.id, entry]),
      );
      for (const entry of [...scope.answered, ...scope.remaining]) requests.set(entry.id, { ...requests.get(entry.id), ...entry });
      workingApplication.supplementRequests = [...requests.values()];
      if (updatedApplication && typeof updatedApplication === 'object') {
        updatedApplication = prepareIndividualStudentSupplementContent(write, updatedApplication, scope.answered);
      }
    }
    const nowStr = new Date().toLocaleDateString('vi-VN');

    if (updatedApplication && typeof updatedApplication === 'object') {
      const existingStuApp = workingApplication || {};
      const nextOtherAchievements =
        Array.isArray(updatedApplication.otherAchievements) &&
        (scope || updatedApplication.otherAchievements.length > 0)
          ? updatedApplication.otherAchievements
          : Array.isArray(existingStuApp.otherAchievements)
          ? existingStuApp.otherAchievements
          : [];
      const incomingSupps = Array.isArray(existingStuApp.supplementRequests)
        ? existingStuApp.supplementRequests
        : [];
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const normalizedStuSupps = incomingSupps.map((s: Record<string, any>) => {
        if (matchesTarget(s.id) && (s.status === 'active' || s.status === 'open')) {
          return {
            ...s,
            status: 'completed',
            staffStatus: 'student_returned',
            respondedAt: nowStr,
            studentExplanation: explanation || s.studentExplanation,
          };
        }
        return s;
      });
      const remainingActiveStuSupps = normalizedStuSupps.filter(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (s: Record<string, any>) => s.status === 'active'
      );
      workingApplication = {
        ...existingStuApp,
        criteria: updatedApplication.criteria || existingStuApp.criteria,
        otherAchievements: nextOtherAchievements,
        supplementRequests: normalizedStuSupps,
        applicationId: id,
        status: remainingActiveStuSupps.length > 0 ? 'supplement_required' : 'supplement_sent',
      };
      if (write) {
        scopedStaff = createStaffRecordFromStudentApplication(structuredClone(workingApplication), write.staff);
      } else {
        portalState.studentApplications[id] = workingApplication;
        syncStaffRecordFromStudentApplication(workingApplication, { createIfMissing: true });
      }
    } else if (workingApplication) {
      if (Array.isArray(workingApplication.supplementRequests)) {
        workingApplication.supplementRequests =
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          workingApplication.supplementRequests.map((s: Record<string, any>) => {
            if (matchesTarget(s.id) && (s.status === 'active' || s.status === 'open')) {
              return {
                ...s,
                status: 'completed',
                staffStatus: 'student_returned',
                respondedAt: nowStr,
                studentExplanation: explanation || s.studentExplanation,
              };
            }
            return s;
          });
      }
      const remainingActiveStuSupps = Array.isArray(
        workingApplication.supplementRequests
      )
        ? workingApplication.supplementRequests.filter(
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            (s: Record<string, any>) => s.status === 'active'
          )
        : [];
      workingApplication.status =
        remainingActiveStuSupps.length > 0 ? 'supplement_required' : 'supplement_sent';
    }

    const idx = portalState.individualStaffRecords.findIndex((r) => r.applicationId === id);
    if (idx === -1) {
      res.status(404).json({
        success: false,
        error: `Không tìm thấy hồ sơ cá nhân ${id}`,
      });
      return;
    }

    const current = scopedStaff ?? write?.staff ?? portalState.individualStaffRecords[idx];
    const isSchoolStage = current.currentReviewStage === 'SCHOOL';
    const stuApp = workingApplication;

    const existingWs = current.workspaceState || {
      applicationId: id,
      reviewStage: isSchoolStage ? 'SCHOOL' : 'CITY',
      hasStartedReview: true,
      scopeRecords: {},
      evidenceRecords: {},
      criterionCompletedMap: {},
      criterionConclusions: {},
      supplementRequests: [],
      historyEvents: [],
    };

    const workspaceRequests = new Map<string, Record<string, any>>(
      (Array.isArray(existingWs.supplementRequests) ? existingWs.supplementRequests : [])
        .map((entry: Record<string, any>) => [entry.id, entry]),
    );
    if (scope) for (const entry of [...scope.answered, ...scope.remaining]) {
      workspaceRequests.set(entry.id, { ...workspaceRequests.get(entry.id), ...entry });
    }
    const stage = isSchoolStage ? 'SCHOOL' : 'CITY';
    const normalizedRequestIds = new Set<string>(write?.relational.supplementRequests
      ?.filter((request: { stage: string }) => request.stage === stage)
      .map((request: { id: string }) => request.id));
    const nextWsSupplementRequests = Array.isArray(existingWs.supplementRequests) || scope
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ? [...workspaceRequests.values()].map((sr: Record<string, any>) => {
          if (matchesTarget(sr.id) && (sr.status === 'active' || sr.status === 'open' || sr.staffStatus === 'waiting_student')) {
            return {
              ...sr,
              staffStatus: 'student_returned',
              studentReturnedAt: nowStr,
              studentRespondedAt: nowStr,
              studentExplanation: explanation || sr.studentExplanation,
            };
          }
          if (normalizedRequestIds.size && !normalizedRequestIds.has(sr.id) &&
            (!sr.originatingReviewStage || sr.originatingReviewStage === stage) &&
            ['active', 'open'].includes(sr.status) && sr.staffStatus === 'waiting_student') {
            return { ...sr, status: 'completed', staffStatus: 'closed' };
          }
          return sr;
        })
      : [];

    const returnedCriterionIds = new Set<string>(
      nextWsSupplementRequests
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .filter((sr: Record<string, any>) => sr.staffStatus === 'student_returned' && (!scope || targetIds.has(sr.id)))
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        .map((sr: Record<string, any>) => String(sr.criterionId || ''))
        .filter(Boolean)
    );

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const nextScopeRecords: Record<string, any> = {
      ...(existingWs.scopeRecords || {}),
    };
    for (const [scopeKey, rec] of Object.entries(nextScopeRecords)) {
      const matchingReturnedReq = nextWsSupplementRequests.find(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (sr: Record<string, any>) =>
          sr.staffStatus === 'student_returned' &&
          (!scope || targetIds.has(sr.id)) &&
          (sr.declarationId
            ? sr.declarationId === rec.declarationId
            : sr.requirementId === rec.requirementId)
      );
      if ((!scope && rec.status === 'needs_supplement') || Boolean(matchingReturnedReq)) {
        const addedEv = collectAddedEvidenceForScope(
          stuApp,
          rec.criterionId,
          rec.requirementId,
          rec.declarationId
        );
        const effNote =
          explanation ||
          rec.supplementDiff?.explanationNote ||
          'Sinh viên đã bổ sung minh chứng hoàn tất.';
        nextScopeRecords[scopeKey] = {
          ...rec,
          status: 'supplement_returned',
          supplementDiff: {
            requestId:
              matchingReturnedReq?.id ||
              requestId ||
              rec.supplementDiff?.requestId ||
              'sup-req-1',
            returnedAt: nowStr,
            explanationNote: effNote,
            studentResponseNote: effNote,
            addedEvidenceNames:
              addedEv.names.length > 0
                ? addedEv.names
                : rec.supplementDiff?.addedEvidenceNames || [],
            addedEvidenceIds:
              addedEv.ids.length > 0
                ? addedEv.ids
                : rec.supplementDiff?.addedEvidenceIds || [],
            fieldChanges: rec.supplementDiff?.fieldChanges || [],
          },
        };
        if (rec.criterionId) {
          returnedCriterionIds.add(String(rec.criterionId));
        }
      }
    }

    for (const sr of nextWsSupplementRequests) {
      if (sr.staffStatus !== 'student_returned' || !sr.requirementId || scope && !targetIds.has(sr.id)) continue;
      const canonicalKey = sr.declarationId
        ? `decl:${sr.declarationId}`
        : `req:${sr.requirementId}`;
      const hasExistingMatch = Object.values(nextScopeRecords).some(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (rec: Record<string, any>) =>
          sr.declarationId
            ? rec.declarationId === sr.declarationId
            : rec.requirementId === sr.requirementId
      );
      if (!hasExistingMatch && !nextScopeRecords[canonicalKey]) {
        const addedEv = collectAddedEvidenceForScope(
          stuApp,
          sr.criterionId,
          sr.requirementId,
          sr.declarationId
        );
        const effNote =
          explanation ||
          sr.studentExplanation ||
          'Sinh viên đã bổ sung minh chứng hoàn tất.';
        nextScopeRecords[canonicalKey] = {
          scopeKey: canonicalKey,
          applicationId: id,
          criterionId: sr.criterionId,
          requirementId: sr.requirementId,
          declarationId: sr.declarationId,
          reviewerId: sr.requestingOfficerId || 'staff',
          reviewerName: sr.requestingOfficerName || 'Cán bộ xét duyệt',
          status: 'supplement_returned',
          internalNote: '',
          reviewedAt: nowStr,
          supplementDiff: {
            requestId: sr.id || requestId || 'sup-req-1',
            returnedAt: nowStr,
            explanationNote: effNote,
            studentResponseNote: effNote,
            addedEvidenceNames: addedEv.names,
            addedEvidenceIds: addedEv.ids,
            fieldChanges: [],
          },
        };
      }
    }

    const nextHistoryEvents = [
      {
        id: `hist-supp-return-${Date.now()}`,
        timestamp: nowStr,
        actorName: current.fullName || stuApp?.student?.fullName || 'Sinh viên',
        actorRoleLabel: 'Sinh viên',
        description: explanation
          ? `Sinh viên đã gửi bổ sung minh chứng kèm giải trình: "${explanation}".`
          : 'Sinh viên đã gửi bổ sung minh chứng hoàn tất.',
        scopeBadge: 'Đã gửi bổ sung',
        tone: 'brand',
      },
      ...(Array.isArray(existingWs.historyEvents) ? existingWs.historyEvents : []),
    ];

    const nextWorkspaceState = {
      ...existingWs,
      scopeRecords: nextScopeRecords,
      supplementRequests: nextWsSupplementRequests,
      historyEvents: nextHistoryEvents,
    };

    const nextCriteriaReview = (
      current.criteriaReview || createDefaultCriteriaReviewList()
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ).map((cr: Record<string, any>) => {
      const cid = cr.criterionId;
      const matchingCrit = (stuApp?.criteria || []).find(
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

      if ((!scope && cr.status === 'needs_supplement') || returnedCriterionIds.has(cid) &&
          !scope?.remaining.some((request) => request.criterionId === cid)) {
        return {
          ...cr,
          declaredCount,
          evidenceCount,
          status: 'supplement_returned',
          noteSummary: explanation
            ? `Sinh viên đã bổ sung: ${explanation}`
            : 'Sinh viên đã gửi bổ sung · Chờ cán bộ xét lại',
        };
      }
      return {
        ...cr,
        declaredCount,
        evidenceCount,
      };
    });

    const otherAchievementsList = Array.isArray(stuApp?.otherAchievements)
      ? stuApp.otherAchievements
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

    const latestReturnedReq =
      nextWsSupplementRequests.find(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (sr: Record<string, any>) => sr.staffStatus === 'student_returned'
      ) || current.supplementSummary?.latestRequest;

    const hasRemainingActive = (nextWsSupplementRequests || []).some(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (sr: Record<string, any>) =>
        ['active', 'open'].includes(sr.status) && !['student_returned', 'resumed_review', 'closed'].includes(sr.staffStatus)
    );
    const isCompletedFinal = scope ? scope.remaining.length === 0 : !hasRemainingActive &&
      !stuApp?.supplementRequests?.some((request: { status: string }) => ['active', 'open'].includes(request.status));
    const waiting = !isCompletedFinal;
    if (stuApp) stuApp.status = waiting ? 'supplement_required' : 'supplement_sent';
    const schoolStatus = waiting ? 'supplement_requested' : 'supplement_returned';

    if (stuApp && isSchoolStage) {
      stuApp.schoolPreliminaryStatus = scope || isCompletedFinal
        ? schoolStatus : stuApp.schoolPreliminaryStatus || 'supplement_requested';
    }

    const updated = {
      ...current,
      workspaceState: nextWorkspaceState,
      workflowStatus: isCompletedFinal
        ? 'supplement_returned'
        : waiting ? 'supplement_requested' : current.workflowStatus || 'supplement_requested',
      schoolPreliminaryStatus: isSchoolStage
        ? schoolStatus
        : current.schoolPreliminaryStatus,
      schoolReviewSummary:
        isSchoolStage && current.schoolReviewSummary
          ? {
              ...current.schoolReviewSummary,
              status: schoolStatus,
            }
          : current.schoolReviewSummary,
      criteriaReview: nextCriteriaReview,
      totalDeclarations: recalculatedTotalDeclarations || current.totalDeclarations,
      totalEvidence: recalculatedTotalEvidence || current.totalEvidence,
      updatedAt: new Date().toISOString(),
      updatedSortKey: Date.now(),
      latestOperationalNote: explanation
        ? `Sinh viên giải trình: ${explanation}`
        : 'Sinh viên đã gửi bổ sung minh chứng.',
      supplementSummary: {
        ...(current.supplementSummary || {}),
        requestCount:
          nextWsSupplementRequests.length ||
          current.supplementSummary?.requestCount ||
          1,
        activeStatus: waiting ? 'waiting_student' : 'student_returned',
        returnedDaysAgo: waiting ? undefined : 0,
        latestRequest: scope?.remaining[0] ?? (latestReturnedReq
          ? {
              ...latestReturnedReq,
              staffStatus: 'student_returned',
              returnedAt: nowStr,
              studentExplanation: explanation || latestReturnedReq.studentExplanation,
            }
          : undefined),
      },
      studentApplication: stuApp || current.studentApplication,
    };
    let committed;
    if (write) {
      committed = await commitIndividualUnitWrite(write, workingApplication, updated, {
        normalized: async (tx) => {
          await assertLegacyCitySupplementAllowed(tx, 'INDIVIDUAL', id);
          const requests = await tx.supplementRequest.findMany({
            where: {
              individualApplicationId: write.relational.id,
              stage: write.relational.currentReviewStage === 'SCHOOL_PRELIMINARY' ? 'SCHOOL' : 'CITY',
              status: 'OPEN',
              id: { in: [...targetIds] },
            },
            select: { id: true, stage: true },
          });
          for (const request of requests) {
            await tx.supplementResponse.create({ data: {
              supplementRequestId: request.id, responderUserId: actor.id, responderNameSnapshot: actor.name,
              explanationNote: explanation || 'Sinh viên đã bổ sung minh chứng', attachedEvidenceIds: [],
            } });
            await tx.supplementRequest.update({
              where: { id: request.id, status: 'OPEN' }, data: { status: 'RESUBMITTED' },
            });
          }
          await projectIndividualRevisionToRelationalTables(tx, write.relational, workingApplication, {
            linkedByUserId: actor.id,
            openSupplementCount: scope ? scope.remaining.length : 0,
            ...(write.relational.currentReviewStage === 'SCHOOL_PRELIMINARY'
              ? { schoolPreliminaryStatus: waiting ? 'SCHOOL_SUPPLEMENT_REQUESTED' : 'SCHOOL_SUPPLEMENT_RESUBMITTED' }
              : { cityWorkflowStatus: waiting ? 'CITY_SUPPLEMENT_REQUESTED' : 'CITY_SUPPLEMENT_RESUBMITTED' }),
          });
        },
      });
    } else {
      portalState.individualStaffRecords[idx] = updated;
    }
    savePortalStateToDisk();

    appendPortalAuditLog({
      track: 'INDIVIDUAL',
      applicationId: id,
      action: 'SUBMIT_INDIVIDUAL_SUPPLEMENT',
      actorId: actor.id,
      actorName: actor.name,
      actorRole: actor.role,
      details: `Gửi phản hồi bổ sung hồ sơ cá nhân: ${explanation || 'Bổ sung minh chứng'}`,
    });

    // Persist SupplementResponse in Neon DB if available
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    if (!write) dbManager.getClient().then(async (prisma: any) => {
      if (!prisma) return;
      try {
        const targetDbReq = await prisma.supplementRequest.findFirst({
          where: {
            ...(requestId ? { id: requestId } : {}),
            individualApplication: { OR: [{ id }, { applicationCode: id }] },
            status: 'OPEN',
          },
        });
        if (targetDbReq) {
          await prisma.supplementResponse.create({
            data: {
              supplementRequestId: targetDbReq.id,
              responderUserId: actor.id || 'student',
              responderNameSnapshot: actor.name || 'Sinh viên',
              explanationNote: explanation || 'Sinh viên đã bổ sung minh chứng',
              attachedEvidenceIds: [],
            },
          });
          await prisma.supplementRequest.update({
            where: { id: targetDbReq.id },
            data: { status: 'RESUBMITTED' },
          });
        }
        if (isCompletedFinal) {
          await prisma.supplementRequest.updateMany({
            where: {
              individualApplication: {
                OR: [{ id }, { applicationCode: id }],
              },
              status: 'OPEN',
            },
            data: { status: 'RESUBMITTED' },
          });
        }
      } catch (err) {
        console.warn('[DomainPortal] Warning persisting supplement response to DB:', err);
      }
    }).catch(() => {});

    res.status(200).json({ success: true, data: committed?.staff ?? updated });
  }));
}
