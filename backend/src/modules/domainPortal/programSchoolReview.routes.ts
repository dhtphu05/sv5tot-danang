import type { Router } from 'express';
import { ApiError } from '../../shared/errors/apiError';
import type { SeasonService } from '../seasons/season.service';
import type { AwardSeasonDto } from '../seasons/season.types';
import { normalizeAcademicYearCode } from '../seasons/seasonTimeline.helper';
import type { SchoolReviewUnitService } from '../schoolReviewUnits/schoolReviewUnit.service';
import { getUdnMemberInstitution, normalizeInstitutionId } from '../institutions/udnMemberInstitutions';
import { hasRelationalCollectiveIdentifier, listRelationalCollectivesForOwner } from '../applicationRevisions/relationalCollectiveRevision';
import {
  applyProgramSchoolReviewAction,
  assertProgramSchoolReviewOpen,
  createProgramSchoolReview,
  programSchoolReviewActionSchema,
} from '../schoolReviews/programSchoolReview.policy';
import { appendPortalAuditLog } from './domainPortal.state';
import { assertProgramCityUpdate, programRecall } from './programCityRecall';
import {
  assertProgramOwner, assertProgramSupplementWriteVersion, canEditProgramDeclarations, canReadProgram, cityStatuses, findPortalProgramApplication,
  isLegacySchoolApplication, isProgramAwaitingCityTransfer, isProgramCityActor, isProgramCityEligible, listPortalProgramApplications, persistPortalProgramApplication,
  portalProgramHandler, requirePortalProgramApplication, requireProgramActor,
  type PortalActor, type PortalProgramApplication, type PortalProgramTrack,
} from './programSchoolReview.store';

const TT = ['TT01', 'TT02', 'TT03', 'TT04'];
const WB = ['WB01', 'WB02', 'WB03'];
const commonApplicantFields = ['institutionId', 'institutionName', 'academicYear', 'facultyName', 'contactPhone'];
const collectiveApplicantFields = ['collectiveId', 'collectiveName', 'collectiveType', 'representative'];
const whiteBirdApplicantFields = ['nominationTitle', 'category', 'nomineeType', 'nomineeName', 'studentId', 'className'];

function projectProgramForRead(track: PortalProgramTrack, actor: PortalActor, app: PortalProgramApplication) {
  if (actor.role === 'CITY_OFFICER' && isProgramAwaitingCityTransfer(track, app)) {
    return { ...app, cityReviewReadOnly: true };
  }
  return app;
}

async function upgradeLegacySchoolApplication(
  app: PortalProgramApplication,
  actor: PortalActor,
  availableSeasons: AwardSeasonDto[],
  unitService: SchoolReviewUnitService
): Promise<PortalProgramApplication> {
  const academicYear = typeof app.academicYear === 'string' ? normalizeAcademicYearCode(app.academicYear) : '';
  const season = availableSeasons.find((candidate) => candidate.id === app.seasonId) ??
    availableSeasons.find((candidate) => normalizeAcademicYearCode(candidate.code) === academicYear);
  if (!season) return app;
  const { resolved, unit } = await unitService.resolveUnitForInstitution(app.institutionId, 'COLLECTIVE');
  if (!resolved || !unit || (actor.role === 'SCHOOL_OFFICER' && unit.id !== actor.unitId)) return app;
  const now = new Date();
  const initial = {
    ...createProgramSchoolReview({ seasonId: season.id, unitId: unit.id, now }),
    submittedAt: app.submittedAt ?? app.createdAt ?? now.toISOString(),
  };
  const correction = app.status === 'returned_for_correction' && Array.isArray(app.correctionHistory)
    ? app.correctionHistory.at(-1)
    : undefined;
  const next: PortalProgramApplication = {
    ...app,
    status: 'school_review',
    schoolReviewUnitId: unit.id,
    schoolReviewUnitName: unit.officialName,
    schoolReview: app.status === 'returned_for_correction' ? {
      ...initial,
      status: 'supplement_requested',
      supplement: {
        criteria: [...TT],
        note: correction?.reason || 'Đơn vị yêu cầu chỉnh sửa hồ sơ tập thể.',
        requestedAt: correction?.returnedAt || app.updatedAt || now.toISOString(),
      },
    } : initial,
    updatedAt: now.toISOString(),
  };
  try {
    await persistPortalProgramApplication('collective', app, next);
    return next;
  } catch (error) {
    if (error instanceof ApiError && error.code === 'APPLICATION_VERSION_CONFLICT') {
      return requirePortalProgramApplication('collective', app.id);
    }
    throw error;
  }
}

function applicantFields(
  track: PortalProgramTrack,
  incoming: PortalProgramApplication,
  app?: PortalProgramApplication
): Record<string, unknown> {
  const fields = [
    ...commonApplicantFields,
    ...(track === 'collective' ? collectiveApplicantFields : whiteBirdApplicantFields),
  ];
  const mutable: Record<string, unknown> = {};
  const allowedCodes = track === 'collective' ? TT : WB;
  if (!app || app.status === 'draft' || app.status === 'returned_for_correction') {
    for (const name of fields) {
      if (typeof incoming[name] === 'string' || (name === 'representative' && incoming[name] && typeof incoming[name] === 'object')) {
        mutable[name] = incoming[name];
      }
    }
    if (typeof mutable.institutionId === 'string') {
      const institutionId = normalizeInstitutionId(mutable.institutionId);
      mutable.institutionId = institutionId;
      const member = getUdnMemberInstitution(institutionId);
      if (member) mutable.institutionName = member.officialName;
    }
  }
  for (const code of allowedCodes) {
    const key = code.toLowerCase();
    if (app && !canEditProgramDeclarations(app, code)) continue;
    const value = (track === 'collective' ? incoming[key] : undefined) ?? incoming.requirements?.[key];
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    mutable.requirements = { ...app?.requirements, ...(mutable.requirements as object | undefined), [key]: value };
    if (track === 'collective') mutable[key] = value;
  }
  return mutable;
}

function roleCanCreate(track: PortalProgramTrack, actor: PortalActor): boolean {
  return actor.role === 'STUDENT' || (track === 'collective' && actor.role === 'COLLECTIVE_PREPARER');
}

function auditChange(track: PortalProgramTrack, app: PortalProgramApplication, actor: PortalActor, action: string, details: string): void {
  appendPortalAuditLog({
    track: track === 'collective' ? 'COLLECTIVE' : 'WHITE_BIRD',
    applicationId: app.id,
    action,
    actorId: actor.id,
    actorName: actor.name,
    actorRole: actor.role,
    details,
  });
}

export function validateProgramSubmission(track: PortalProgramTrack, app: PortalProgramApplication): void {
  if (track === 'collective') {
    if (typeof app.collectiveName !== 'string' || !app.collectiveName.trim()) {
      throw ApiError.badRequest('Vui lòng khai tên tập thể.');
    }
    const count = app.requirements?.tt02?.totalMembers ?? app.tt02?.totalMembers;
    if (!Number.isInteger(count) || count <= 0) {
      throw ApiError.badRequest('Tổng số thành viên tập thể phải lớn hơn 0.', 'TOTAL_MEMBERS_REQUIRED');
    }
    return;
  }
  const requirements = app.requirements;
  const requiredCodes = app.category === 'UOM_MAM' ? WB.slice(0, 2) : WB;
  if (
    typeof app.nomineeName === 'string' && app.nomineeName.trim() &&
    ['UOM_MAM', 'TRUYEN_LUA', 'SANG_TAO'].includes(app.category) &&
    requiredCodes.every((code) => {
      const files = requirements?.[code.toLowerCase()]?.evidenceFiles;
      return Array.isArray(files) && files.length > 0;
    })
  ) return;
  throw ApiError.badRequest('Hồ sơ Giải thưởng 9/1 còn thiếu thông tin hoặc minh chứng bắt buộc.');
}

export function registerProgramSchoolReviewRoutes(
  router: Router,
  seasonService: SeasonService,
  unitService: SchoolReviewUnitService
): void {
  for (const track of ['collective', 'white-bird'] as const) {
    const base = `/${track}/applications`;
    router.get(base, portalProgramHandler(async (req, res) => {
      const actor = requireProgramActor(req);
      let candidates = await listPortalProgramApplications(track);
      const canUpgrade = (app: PortalProgramApplication) =>
        isLegacySchoolApplication(app) && (actor.role === 'SCHOOL_OFFICER' || canReadProgram(track, actor, app));
      if (track === 'collective' && candidates.some(canUpgrade)) {
        const seasons = await seasonService.getSeasons();
        candidates = await Promise.all(candidates.map((app) => canUpgrade(app)
          ? upgradeLegacySchoolApplication(app, actor, seasons, unitService) : app));
      }
      const apps = candidates.filter((app) => canReadProgram(track, actor, app, req.query.includeWaiting === 'true'))
        .map((app) => projectProgramForRead(track, actor, app));
      if (track === 'collective' && actor.role === 'COLLECTIVE_PREPARER') {
        const portalIdentifiers = new Set(candidates.flatMap((app) => [app.id, app.applicationCode]));
        const relational = await listRelationalCollectivesForOwner(actor);
        apps.push(...relational.filter((app) => !portalIdentifiers.has(app.id) && !portalIdentifiers.has(app.applicationCode)));
        if (relational.length) res.set('Cache-Control', 'private, no-store');
      }
      if (apps.some((app) => app.cityReviewReadOnly)) res.set('Cache-Control', 'private, no-store');
      res.json({ success: true, count: apps.length, data: apps });
    }));
    router.get(`${base}/:id`, portalProgramHandler(async (req, res) => {
      const actor = requireProgramActor(req);
      let app = await findPortalProgramApplication(track, req.params.id);
      if (!app && track === 'collective' && actor.role === 'COLLECTIVE_PREPARER') {
        const [relational] = await listRelationalCollectivesForOwner(actor, req.params.id);
        if (relational && !(await findPortalProgramApplication(track, relational.applicationCode))) {
          res.set('Cache-Control', 'private, no-store');
          res.json({ success: true, data: relational });
          return;
        }
      }
      if (!app) throw ApiError.notFound('hồ sơ');
      if (track === 'collective' && isLegacySchoolApplication(app) &&
          (actor.role === 'SCHOOL_OFFICER' || canReadProgram(track, actor, app))) {
        app = await upgradeLegacySchoolApplication(app, actor, await seasonService.getSeasons(), unitService);
      }
      if (!canReadProgram(track, actor, app, true)) throw ApiError.forbidden();
      const detail = projectProgramForRead(track, actor, app);
      if (detail.cityReviewReadOnly) res.set('Cache-Control', 'private, no-store');
      res.json({ success: true, data: detail });
    }));
    router.post(`${base}/:id/recall`, programRecall(track));
    router.put(`${base}/:id`, portalProgramHandler(async (req, res) => {
      const actor = requireProgramActor(req);
      const { id } = req.params;
      const raw = req.body?.application ?? req.body;
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw ApiError.badRequest('Dữ liệu hồ sơ phải là một đối tượng.');
      const incoming = raw as PortalProgramApplication;
      const app = await findPortalProgramApplication(track, id);
      const now = new Date().toISOString();
      let next: PortalProgramApplication;
      if (isProgramCityActor(actor)) {
        if (!app || !isProgramCityEligible(track, app)) {
          throw ApiError.conflict('Hồ sơ chưa được chuyển đến Thành phố.', 'NOT_FORWARDED');
        }
        if (incoming.status && !cityStatuses[track].has(incoming.status)) {
          throw ApiError.conflict('Trạng thái hồ sơ Thành phố không hợp lệ.');
        }
        assertProgramCityUpdate(app, incoming, actor.role);
        const { cityReviewReadOnly: _cityReviewReadOnly, ...cityFields } = incoming;
        next = {
          ...app, ...cityFields, id, updatedAt: now,
          ...(actor.role === 'CITY_COMMITTEE' && track === 'collective' && incoming.status === 'committee_pending' && {
            committeeOutcome: undefined, committeeDecision: undefined, finalResult: undefined,
          }),
          schoolReview: app.schoolReview, preparedByUserId: app.preparedByUserId,
          preparedByUserEmail: app.preparedByUserEmail, preparedByUserName: app.preparedByUserName,
          institutionId: app.institutionId, institutionName: app.institutionName,
          schoolReviewUnitId: app.schoolReviewUnitId, schoolReviewUnitName: app.schoolReviewUnitName,
        };
      } else {
        if (!roleCanCreate(track, actor)) throw ApiError.forbidden();
        if (app) assertProgramOwner(actor, app);
        if (track === 'collective' && !app && await hasRelationalCollectiveIdentifier(id)) {
          throw ApiError.conflict('Hồ sơ tập thể đã có trên hệ thống. Vui lòng tải lại danh sách.', 'APPLICATION_VERSION_CONFLICT');
        }
        if (incoming.status && incoming.status !== (app?.status ?? 'draft')) {
          throw ApiError.conflict('Vui lòng thực hiện chuyển trạng thái bằng thao tác nghiệp vụ.');
        }
        if (app && !canEditProgramDeclarations(app)) {
          throw ApiError.conflict('Hồ sơ đang xét duyệt và đã khóa chỉnh sửa.');
        }
        if (app) assertProgramSupplementWriteVersion(app, req.body?.expectedSubmittedRevision ??
          req.get('x-submitted-revision') ?? incoming.submittedRevision ?? incoming.schoolReview?.submittedRevision);
        next = {
          ...app, ...applicantFields(track, incoming, app), id,
          ...(track === 'collective' && !app ? {
            applicationType: 'COLLECTIVE', correctionHistory: [], auditHistory: [],
            cityRequirementReviews: {}, cityEvidenceReviews: {}, supplementRequests: [],
          } : {}),
          status: app?.status ?? 'draft', createdAt: app?.createdAt ?? now, updatedAt: now,
          preparedByUserId: actor.id, preparedByUserEmail: actor.email, preparedByUserName: actor.name,
        };
      }
      await persistPortalProgramApplication(track, app, next);
      res.json({ success: true, data: next });
    }));
    router.post(`${base}/:id/submit`, portalProgramHandler(async (req, res) => {
      const actor = requireProgramActor(req);
      const app = await requirePortalProgramApplication(track, req.params.id);
      assertProgramOwner(actor, app);
      if (app.status === 'school_review' && app.schoolReview?.status === 'pending') {
        res.json({ success: true, data: app, destination: app.schoolReviewUnitName });
        return;
      }
      if (!['draft', 'returned_for_correction', 'submitted_for_unit_confirmation'].includes(app.status) || app.schoolReview) {
        throw ApiError.conflict('Hồ sơ không ở trạng thái có thể nộp.');
      }
      validateProgramSubmission(track, app);
      const season = await seasonService.getActiveSeason();
      const now = new Date();
      seasonService.assertCollectiveSubmissionOpen(season, now, track === 'white-bird' ? 'Giải thưởng 9/1' : undefined);
      const resolved = await unitService.resolveUnitForInstitution(
        app.institutionId,
        track === 'collective' ? 'COLLECTIVE' : 'WHITE_BIRD'
      );
      if (!resolved.resolved || !resolved.unit) {
        throw ApiError.badRequest(resolved.errorMessage || 'Không xác định được đơn vị xét sơ tuyển.', resolved.errorCode);
      }
      const { id: unitId, officialName: unitName } = resolved.unit;
      const next = {
        ...app,
        schoolReview: createProgramSchoolReview({ seasonId: season.id, unitId, now }),
        schoolReviewUnitId: unitId,
        schoolReviewUnitName: unitName,
        status: 'school_review',
        submittedAt: app.submittedAt ?? now.toISOString(),
        updatedAt: now.toISOString(),
      };
      await persistPortalProgramApplication(track, app, next);
      auditChange(track, next, actor, 'SUBMIT_PROGRAM_TO_SCHOOL', `Nộp hồ sơ về ${unitName} để xét sơ tuyển.`);
      res.json({
        success: true, data: next, destination: unitName, message: `Hồ sơ đã được nộp về ${unitName}.`,
      });
    }));
    router.post(`${base}/:id/school-review`, portalProgramHandler(async (req, res) => {
      const actor = requireProgramActor(req);
      const action = programSchoolReviewActionSchema.parse(req.body);
      const app = await requirePortalProgramApplication(track, req.params.id);
      const review = app.schoolReview;
      if (!review || app.status !== 'school_review') throw ApiError.conflict('Hồ sơ không ở bước xét sơ tuyển.');
      if (action.action === 'resubmit') assertProgramOwner(actor, app);
      else {
        if (actor.role !== 'SCHOOL_OFFICER') throw ApiError.forbidden();
        unitService.enforceSchoolOfficerScope(actor.unitId, review.unitId);
      }
      const now = new Date();
      assertProgramSchoolReviewOpen(await seasonService.getSeasonById(review.seasonId), now);
      const applicableCriteria = track === 'collective' ? TT : WB;
      const requiredCriteria = track === 'white-bird' && app.category === 'UOM_MAM' ? WB.slice(0, 2) : applicableCriteria;
      const next = {
        ...app,
        schoolReview: applyProgramSchoolReviewAction(review, action, requiredCriteria, now, applicableCriteria),
        updatedAt: now.toISOString(),
      };
      await persistPortalProgramApplication(track, app, next);
      auditChange(track, next, actor, `PROGRAM_SCHOOL_${action.action.toUpperCase()}`, action.note || next.schoolReview.status);
      res.json({ success: true, data: next });
    }));
  }

  router.post('/white-bird/applications/:id/supplement', portalProgramHandler(async (req, res) => {
    const actor = requireProgramActor(req);
    const app = await requirePortalProgramApplication('white-bird', req.params.id);
    assertProgramOwner(actor, app);
    if (!isProgramCityEligible('white-bird', app) || app.status !== 'supplement_requested') {
      throw ApiError.conflict('Hồ sơ chưa có yêu cầu bổ sung của Thành phố.');
    }
    const now = new Date().toISOString();
    const next = { ...app, status: 'supplement_returned', supplementRespondedAt: now, updatedAt: now };
    await persistPortalProgramApplication('white-bird', app, next);
    auditChange('white-bird', next, actor, 'SUBMIT_WHITE_BIRD_CITY_SUPPLEMENT', 'Đã gửi bổ sung đến Thành phố.');
    res.json({ success: true, data: next });
  }));
}
