/**
 * 5TOT Đà Nẵng — Frontend Domain Portal V2 Collective, Evidence & Audit Routes (Backend V2)
 * Cơ quan chỉ đạo: Thành Đoàn Đà Nẵng
 * Đơn vị tổ chức / vận hành nghiệp vụ: Hội Sinh viên Việt Nam Thành phố Đà Nẵng
 */

import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { Router, Request, Response } from 'express';
import { dbManager } from '../../shared/database/prismaClient';
import { MAX_EVIDENCE_SIZE_BYTES, r2StorageClient } from '../../shared/storage/r2StorageClient';
import {
  ALLOWED_EXTENSIONS,
  SCHOOL_UNIT_MAP,
  STAFF_SEED_ACCOUNTS,
  createEmptyCollectiveRequirements,
  portalState,
  appendPortalAuditLog,
  savePortalStateToDisk,
  resolveSessionActor,
  isTestRuntime,
  requireAllowedRoles,
  type StoredEvidenceRecord,
} from './domainPortal.state';
import {
  isNeonDbSyncEnabled,
  hydrateEvidenceRecordFromNeonDb,
  persistEvidenceRecordToNeonDb,
  deleteEvidenceRecordFromNeonDb,
} from './domainPortal.dbSync';
import { isCityAiEnabled } from '../cityAi/config';
import { extractEvidenceWithOpenAI } from '../copilot/openaiOcr.service';
import { ApiError } from '../../shared/errors/apiError';
import { assertLegacyCitySupplementAllowed } from '../schoolCityExplanations/guards';
import { getUdnMemberInstitution, normalizeInstitutionId } from '../institutions/udnMemberInstitutions';
import { canCityOfficerReadIndividualApplication } from './domainPortal.individual.sync';
import { canUseApplicationRevision } from '../applicationRevisions/revisionPolicy';
import { isRevisionEvidenceId, isRevisionEvidenceRetained } from '../applicationRevisions/revisionEvidence';
import { readRevisionEvidenceForViewer, registerRevisionEvidenceRoutes } from '../applicationRevisions/revisionEvidence.routes';
import {
  assertProgramOwner,
  assertProgramSupplementWriteVersion,
  canEditProgramDeclarations,
  canReadProgram,
  findPortalProgramApplication,
  isProgramCityEligible,
  listPortalProgramApplications,
  persistPortalProgramApplication,
  portalProgramHandler,
  requirePortalProgramApplication,
  requireProgramActor,
  type PortalProgramTrack,
} from './programSchoolReview.store';
import { EXT_TO_MIME } from './evidenceMime';

async function resolveProgramEvidenceApplication(applicationId: string, ownerTrack?: string) {
  const preferred = ownerTrack === 'WHITE_BIRD' ? 'white-bird' : 'collective';
  const tracks: PortalProgramTrack[] = [preferred, preferred === 'collective' ? 'white-bird' : 'collective'];
  for (const track of tracks) {
    const app = await findPortalProgramApplication(track, applicationId);
    if (app) return { track, app };
  }
  return undefined;
}

type ProgramEvidenceDossier = Awaited<ReturnType<typeof resolveProgramEvidenceApplication>>;

async function protectedByUnitAmendments(
  record: StoredEvidenceRecord, program: ProgramEvidenceDossier
): Promise<boolean> {
  const config = process.env.UNIT_AMENDMENTS_ALLOWLIST;
  if (!config?.trim() || !isNeonDbSyncEnabled()) return false;
  if (program) {
    const review = program.app.schoolReview;
    return Boolean(program.app.status !== 'draft' && review?.submittedAt &&
      canUseApplicationRevision(config, { track: program.track, seasonId: review.seasonId, unitId: review.unitId }));
  }
  if (record.ownerTrack !== 'INDIVIDUAL') return false;
  const id = record.applicationId;
  const app = await (await dbManager.getClient()).individualApplication.findFirst({
    where: { OR: [{ id }, { applicationCode: id }], submittedToSchoolAt: { not: null } },
    select: { seasonId: true, schoolReviewUnitId: true },
  });
  return Boolean(app && canUseApplicationRevision(config, {
    track: 'individual', seasonId: app.seasonId, unitId: app.schoolReviewUnitId,
  }));
}

// Older uploads registered their storage alias under this sample application code.
const LEGACY_INDIVIDUAL_EVIDENCE_APPLICATION_ID = 'APP-2026-DN-00142';

async function canReadLegacyIndividualEvidence(requestedId: string, record: StoredEvidenceRecord): Promise<boolean> {
  if (requestedId !== record.id || !record.remoteEvidenceId || !record.r2ObjectKey ||
      !record.r2Bucket || !isNeonDbSyncEnabled() || !r2StorageClient.isConfigured() ||
      record.r2Bucket !== r2StorageClient.getBucketName()) {
    return false;
  }

  const prisma = await dbManager.getClient();
  const [result] = await prisma.$queryRaw`
    SELECT EXISTS (
      SELECT 1
      FROM "EvidenceObject" AS file
      JOIN "AwardSeason" AS season ON season."isActive"
      JOIN "IndividualApplication" AS dossier
        ON dossier."seasonId" = season."id" AND dossier."applicantUserId" = file."ownerUserId"
      JOIN "portal_persistent_records" AS snapshot
        ON snapshot."collection" = 'student_application' AND snapshot."record_key" = dossier."applicationCode"
      WHERE file."id" = ${record.remoteEvidenceId}
        AND file."objectKey" = ${record.r2ObjectKey} AND file."bucketName" = ${record.r2Bucket}
        AND file."track" = 'INDIVIDUAL' AND file."scanStatus" = 'CLEAN'
        AND file."isFinalized" AND file."deletedAt" IS NULL
        AND dossier."submittedToSchoolAt" IS NOT NULL AND dossier."currentReviewStage" <> 'STUDENT_DRAFT'
        AND EXISTS (
          SELECT 1 FROM (
            SELECT jsonb_path_query(snapshot."payload", 'lax $.criteria[*].groups[*].requirements[*].declarations[*]') AS declaration
            UNION ALL
            SELECT jsonb_path_query(snapshot."payload", 'lax $.criteria[*].requirements[*].declarations[*]')
            UNION ALL
            SELECT jsonb_path_query(snapshot."payload", 'lax $.otherAchievements[*]')
          ) AS declarations
          WHERE jsonb_path_exists(
            COALESCE(NULLIF(declaration->'evidenceFiles', 'null'::jsonb), declaration->'evidence'),
            'strict $[*] ? (@.id.type() == "string" && @.id == $evidenceId)',
            jsonb_build_object('evidenceId', ${record.id}::text),
            true
          )
        )
    ) AS allowed
  ` as Array<{ allowed: boolean }>;
  return result?.allowed === true;
}

async function assertProgramEvidenceAccess(
  req: Request, record: StoredEvidenceRecord, write = false
): Promise<ProgramEvidenceDossier> {
  const program = await resolveProgramEvidenceApplication(record.applicationId, record.ownerTrack);
  if (!program) {
    if (record.ownerTrack !== 'INDIVIDUAL') throw ApiError.notFound('hồ sơ chứa minh chứng');
    const actor = resolveSessionActor(req);
    if (actor.role !== 'CITY_OFFICER') return;
    if (write) throw ApiError.forbidden();

    const id = record.applicationId;
    if (id === LEGACY_INDIVIDUAL_EVIDENCE_APPLICATION_ID) {
      if (actor.authenticated && await canReadLegacyIndividualEvidence(req.params.id, record)) return;
      throw ApiError.forbidden();
    }

    const dossier = portalState.studentApplications[id];
    const staffRecord = portalState.individualStaffRecords.find((item) => item.applicationId === id);
    if (canCityOfficerReadIndividualApplication(dossier, staffRecord)) return;

    if (isNeonDbSyncEnabled()) {
      const { dbManager } = await import('../../shared/database/prismaClient');
      const prisma = await dbManager.getClient();
      const submitted = await prisma.individualApplication.findFirst({
        where: {
          AND: [
            { OR: [{ id }, { applicationCode: id }] },
            { OR: [{ submittedToSchoolAt: { not: null } }, { schoolForwardedAt: { not: null } }] },
          ],
        },
        select: { id: true },
      });
      if (submitted) return;
    }
    throw ApiError.forbidden();
  }
  const actor = requireProgramActor(req);
  if (!canReadProgram(program.track, actor, program.app, !write)) throw ApiError.forbidden();
  if (write) {
    assertProgramOwner(actor, program.app);
    await assertLegacyCitySupplementAllowed(undefined, program.track === 'collective' ? 'COLLECTIVE' : 'WHITE_BIRD', record.applicationId);
    if (!canEditProgramDeclarations(program.app, record.requirementOrCriterionId)) {
      throw ApiError.conflict('Minh chứng đã khóa hoặc không thuộc yêu cầu bổ sung.');
    }
    assertProgramSupplementWriteVersion(program.app, req.get('x-submitted-revision'));
  }
  return program;
}

export function registerCollectiveAndEvidencePortalRoutes(router: Router): void {
  // =========================================================================
  // 3. COLLECTIVE & WHITE BIRD APPLICATIONS LIFECYCLE
  // =========================================================================
  router.post('/collective/applications', portalProgramHandler(async (req, res) => {
    const actor = requireProgramActor(req);
    if (actor.role !== 'STUDENT' && actor.role !== 'COLLECTIVE_PREPARER') throw ApiError.forbidden();
    const {
      collectiveName,
      collectiveType,
      institutionId: requestedInstitutionId,
      institutionName,
      facultyName,
      academicYear,
      contactPhone,
    } = (req.body || {}) as Record<string, string>;

    if (!collectiveName || !collectiveType || !requestedInstitutionId) {
      res.status(400).json({
        success: false,
        errorCode: 'MISSING_REQUIRED_FIELDS',
        error: 'Thiếu thông tin bắt buộc của tập thể',
      });
      return;
    }

    const institutionId = normalizeInstitutionId(requestedInstitutionId);
    const mappedUnit = SCHOOL_UNIT_MAP[institutionId];
    const id = `COL-${randomUUID()}`;
    const created: Record<string, any> = {
      id,
      collectiveName,
      collectiveType,
      institutionId,
      institutionName:
        getUdnMemberInstitution(institutionId)?.officialName || institutionName || mappedUnit?.instName || 'Trường Đại học Bách khoa – ĐHĐN',
      schoolReviewUnitId: mappedUnit?.unitId,
      schoolReviewUnitName: mappedUnit?.unitName,
      facultyName: facultyName || 'Khoa Đào tạo',
      academicYear: academicYear || '2025–2026',
      contactPhone: contactPhone || '',
      preparedByUserId: actor.id,
      preparedByUserName: actor.name,
      preparedByUserEmail: actor.email,
      status: 'draft',
      requirements: createEmptyCollectiveRequirements(),
      requirementJudgments: {},
      evidenceJudgments: {},
      supplementRequests: [],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    await persistPortalProgramApplication('collective', undefined, created);
    appendPortalAuditLog({
      track: 'COLLECTIVE',
      applicationId: id,
      action: 'CREATE_COLLECTIVE_APPLICATION',
      actorId: created.preparedByUserId,
      actorName: created.preparedByUserName,
      actorRole: 'COLLECTIVE_PREPARER',
      details: `Khởi tạo hồ sơ tập thể: ${collectiveName}`,
    });

    res.status(201).json({ success: true, data: created });
  }));

  router.put('/collective/applications/:id/basic-info', portalProgramHandler(async (req, res) => {
    const original = await requirePortalProgramApplication('collective', req.params.id);
    assertProgramOwner(requireProgramActor(req), original);
    if (!['draft', 'returned_for_correction'].includes(original.status)) {
      throw ApiError.conflict('Thông tin cơ bản đã khóa trong quá trình xét duyệt.');
    }
    const app = { ...original };
    const { collectiveName, collectiveType, institutionId, institutionName, facultyName, contactPhone } =
      (req.body || {}) as Record<string, string>;
    if (collectiveName) app.collectiveName = collectiveName;
    if (collectiveType) app.collectiveType = collectiveType;
    if (institutionId) {
      app.institutionId = normalizeInstitutionId(institutionId);
      app.schoolReviewUnitId = SCHOOL_UNIT_MAP[app.institutionId]?.unitId;
      app.schoolReviewUnitName = SCHOOL_UNIT_MAP[app.institutionId]?.unitName;
    }
    const member = institutionId && getUdnMemberInstitution(institutionId);
    if (member) app.institutionName = member.officialName;
    else if (institutionName) app.institutionName = institutionName;
    if (facultyName) app.facultyName = facultyName;
    if (contactPhone) app.contactPhone = contactPhone;
    app.updatedAt = new Date().toISOString();
    await persistPortalProgramApplication('collective', original, app);

    res.status(200).json({ success: true, data: app });
  }));

  router.put(
    '/collective/applications/:id/declarations/:requirementId',
    portalProgramHandler(async (req, res) => {
      const { id, requirementId } = req.params;
      const original = await requirePortalProgramApplication('collective', id);
      assertProgramOwner(requireProgramActor(req), original);
      if (!canEditProgramDeclarations(original, requirementId)) {
        throw ApiError.conflict('Kê khai đã khóa hoặc không thuộc yêu cầu bổ sung.');
      }
      assertProgramSupplementWriteVersion(original, req.body?.expectedSubmittedRevision ?? req.get('x-submitted-revision'));
      const app = structuredClone(original);

      const key = requirementId.toLowerCase() as 'tt01' | 'tt02' | 'tt03' | 'tt04';
      if (!['tt01', 'tt02', 'tt03', 'tt04'].includes(key) || !app.requirements?.[key]) {
        res.status(400).json({ success: false, error: `Mã tiêu chuẩn không hợp lệ: ${requirementId}` });
        return;
      }

      const payloadData = (req.body?.data || req.body || {}) as Record<string, any>;
      app.requirements[key] = {
        ...app.requirements[key],
        ...payloadData,
      };
      app[key] = app.requirements[key];
      app.updatedAt = new Date().toISOString();
      await persistPortalProgramApplication('collective', original, app);

      const actor = resolveSessionActor(req);
      appendPortalAuditLog({
        track: 'COLLECTIVE',
        applicationId: id,
        action: `UPDATE_COLLECTIVE_${requirementId.toUpperCase()}`,
        actorId: actor.id,
        actorName: actor.name,
        actorRole: actor.role,
        details: `Cập nhật kê khai tiêu chuẩn ${requirementId.toUpperCase()}`,
      });

      res.status(200).json({ success: true, data: app });
    })
  );

  router.put(
    '/collective/applications/:id/members/:requirementId',
    portalProgramHandler(async (req, res) => {
      const { id, requirementId } = req.params;
      const original = await requirePortalProgramApplication('collective', id);
      assertProgramOwner(requireProgramActor(req), original);
      if (!canEditProgramDeclarations(original, requirementId)) {
        throw ApiError.conflict('Kê khai đã khóa hoặc không thuộc yêu cầu bổ sung.');
      }
      assertProgramSupplementWriteVersion(original, req.body?.expectedSubmittedRevision ?? req.get('x-submitted-revision'));
      const app = structuredClone(original);

      const members = Array.isArray(req.body?.members) ? req.body.members : [];
      const reqUpper = requirementId.toUpperCase();
      if (reqUpper === 'TT02') {
        app.requirements.tt02 = {
          ...app.requirements.tt02,
          structuredMembers: members,
          totalMembers: members.length,
          participatingCount: members.filter((m: Record<string, any>) => m.isParticipatingMovement !== false).length,
        };
      } else if (reqUpper === 'TT03') {
        app.requirements.tt03 = {
          ...app.requirements.tt03,
          structuredRecognizedMembers: members,
          recognizedCount: members.length,
        };
      } else {
        res.status(400).json({ success: false, error: 'Chỉ hỗ trợ TT02 hoặc TT03' });
        return;
      }
      app[reqUpper.toLowerCase()] = app.requirements[reqUpper.toLowerCase()];
      app.updatedAt = new Date().toISOString();
      await persistPortalProgramApplication('collective', original, app);
      res.status(200).json({ success: true, data: app });
    })
  );

  router.post(
    '/collective/applications/:id/assign',
    requireAllowedRoles('CITY_MANAGER', 'ADMIN'),
    portalProgramHandler(async (req, res) => {
      const { id } = req.params;
      const { officerId, assignmentNote } = (req.body || {}) as {
        officerId?: string;
        assignmentNote?: string;
      };
      requireProgramActor(req);
      const original = await requirePortalProgramApplication('collective', id);
      if (!isProgramCityEligible('collective', original)) {
        throw ApiError.conflict('Hồ sơ chưa được chuyển đến Thành phố.', 'NOT_FORWARDED');
      }
      const app = structuredClone(original);

      const isReassignment = Boolean(app.assignedOfficerId);
      const officerAcc =
        STAFF_SEED_ACCOUNTS.find((s) => s.id === officerId) ||
        STAFF_SEED_ACCOUNTS.find((s) => s.role === 'CITY_OFFICER');
      app.status = 'city_assigned';
      app.assignedOfficerId = officerAcc?.id || 'staff-off-nam';
      app.assignedOfficerName =
        officerAcc?.fullName || 'Cán bộ xét duyệt cấp Thành phố Đà Nẵng';
      app.assignmentNote = assignmentNote || '';
      app.updatedAt = new Date().toISOString();

      await persistPortalProgramApplication('collective', original, app);
      const actor = resolveSessionActor(req);
      appendPortalAuditLog({
        track: 'COLLECTIVE',
        applicationId: id,
        action: isReassignment ? 'REASSIGN_COLLECTIVE_OFFICER' : 'ASSIGN_COLLECTIVE_OFFICER',
        actorId: actor.id,
        actorName: actor.name,
        actorRole: actor.role,
        details: `Phân công cán bộ ${app.assignedOfficerName} thẩm định hồ sơ tập thể`,
      });

      res.status(200).json({
        success: true,
        message: `Đã phân công hồ sơ cho cán bộ ${app.assignedOfficerName}.`,
        isReassignment,
        data: app,
      });
    })
  );

  router.post(
    '/collective/applications/:id/review/start',
    requireAllowedRoles('CITY_OFFICER', 'CITY_MANAGER', 'ADMIN'),
    portalProgramHandler(async (req, res) => {
      requireProgramActor(req);
      const original = await requirePortalProgramApplication('collective', req.params.id);
      if (!isProgramCityEligible('collective', original)) {
        throw ApiError.conflict('Hồ sơ chưa được chuyển đến Thành phố.', 'NOT_FORWARDED');
      }
      const app = structuredClone(original);
      app.status = 'city_in_review';
      app.updatedAt = new Date().toISOString();
      await persistPortalProgramApplication('collective', original, app);
      res.status(200).json({ success: true, data: app });
    })
  );

  router.post(
    '/collective/applications/:id/review/requirement',
    requireAllowedRoles('CITY_OFFICER', 'CITY_MANAGER', 'ADMIN'),
    portalProgramHandler(async (req, res) => {
      requireProgramActor(req);
      const original = await requirePortalProgramApplication('collective', req.params.id);
      if (!isProgramCityEligible('collective', original)) {
        throw ApiError.conflict('Hồ sơ chưa được chuyển đến Thành phố.', 'NOT_FORWARDED');
      }
      const app = structuredClone(original);
      const { requirementId, judgment, notes } = (req.body || {}) as {
        requirementId?: string;
        judgment?: string;
        notes?: string;
      };
      if (!requirementId || !judgment) {
        res.status(400).json({ success: false, error: 'Thiếu requirementId hoặc judgment' });
        return;
      }
      const nowIso = new Date().toISOString();
      const actor = resolveSessionActor(req);
      app.requirementJudgments = app.requirementJudgments || {};
      app.requirementJudgments[requirementId] = {
        judgment,
        notes: notes || '',
        updatedAt: nowIso,
      };
      app.cityRequirementReviews = app.cityRequirementReviews || {};
      app.cityRequirementReviews[requirementId] = {
        requirementId,
        judgment,
        officerNotes: notes || '',
        notes: notes || '',
        reviewedAt: nowIso,
        officerName: actor.name,
      };
      app.updatedAt = nowIso;
      await persistPortalProgramApplication('collective', original, app);
      res.status(200).json({ success: true, data: app });
    })
  );

  router.post(
    '/collective/applications/:id/review/evidence',
    requireAllowedRoles('CITY_OFFICER', 'CITY_MANAGER', 'ADMIN'),
    portalProgramHandler(async (req, res) => {
      requireProgramActor(req);
      const original = await requirePortalProgramApplication('collective', req.params.id);
      if (!isProgramCityEligible('collective', original)) {
        throw ApiError.conflict('Hồ sơ chưa được chuyển đến Thành phố.', 'NOT_FORWARDED');
      }
      const app = structuredClone(original);
      const { requirementId, evidenceId, status, notes } = (req.body || {}) as {
        requirementId?: string;
        evidenceId?: string;
        status?: string;
        notes?: string;
      };
      if (!requirementId || !evidenceId || !status) {
        res.status(400).json({ success: false, error: 'Thiếu thông tin đánh giá minh chứng' });
        return;
      }
      const nowIso = new Date().toISOString();
      const actor = resolveSessionActor(req);
      app.evidenceJudgments = app.evidenceJudgments || {};
      app.evidenceJudgments[evidenceId] = {
        requirementId,
        status,
        notes: notes || '',
        updatedAt: nowIso,
      };
      app.cityEvidenceReviews = app.cityEvidenceReviews || {};
      app.cityEvidenceReviews[evidenceId] = {
        evidenceId,
        requirementId,
        status,
        officerNotes: notes || '',
        reviewedAt: nowIso,
        officerName: actor.name,
      };
      app.updatedAt = nowIso;
      await persistPortalProgramApplication('collective', original, app);
      res.status(200).json({ success: true, data: app });
    })
  );

  router.post(
    '/collective/applications/:id/review/supplement-request',
    requireAllowedRoles('CITY_OFFICER', 'CITY_MANAGER', 'ADMIN'),
    portalProgramHandler(async (req, res) => {
      requireProgramActor(req);
      const original = await requirePortalProgramApplication('collective', req.params.id);
      if (!isProgramCityEligible('collective', original)) {
        throw ApiError.conflict('Hồ sơ chưa được chuyển đến Thành phố.', 'NOT_FORWARDED');
      }
      const app = structuredClone(original);
      const { requirementId, reason, deadline, scopeType } = (req.body || {}) as {
        requirementId?: string;
        reason?: string;
        deadline?: string;
        scopeType?: string;
      };
      if (!requirementId || !reason) {
        res.status(400).json({
          success: false,
          error: 'Vui lòng cung cấp tiêu chuẩn cần bổ sung và nội dung hướng dẫn.',
        });
        return;
      }
      app.status = 'city_supplement_pending';
      app.supplementRequests.push({
        id: `col-supp-${Date.now()}`,
        requirementId,
        reason,
        deadline,
        scopeType: scopeType || 'REQUIREMENT',
        status: 'pending',
        requestedAt: new Date().toISOString(),
      });
      app.updatedAt = new Date().toISOString();

      await persistPortalProgramApplication('collective', original, app);
      const actor = resolveSessionActor(req);
      appendPortalAuditLog({
        track: 'COLLECTIVE',
        applicationId: app.id,
        action: 'REQUEST_COLLECTIVE_SUPPLEMENT',
        actorId: actor.id,
        actorName: actor.name,
        actorRole: actor.role,
        details: `Yêu cầu bổ sung tiêu chuẩn ${requirementId}: ${reason}`,
      });

      res.status(200).json({ success: true, data: app });
    })
  );

  router.post('/collective/applications/:id/supplement', portalProgramHandler(async (req, res) => {
    const actor = requireProgramActor(req);
    const original = await requirePortalProgramApplication('collective', req.params.id);
    assertProgramOwner(actor, original);
    if (!isProgramCityEligible('collective', original) || !['city_supplement_pending', 'city_supplement_requested'].includes(original.status)) {
      throw ApiError.conflict('Hồ sơ chưa có yêu cầu bổ sung của Thành phố.');
    }
    const { requirementId, files, notes } = (req.body || {}) as {
      requirementId?: string;
      files?: Array<Record<string, any>>;
      notes?: string;
    };
    if (requirementId && !['TT01', 'TT02', 'TT03', 'TT04'].includes(requirementId)) {
      throw ApiError.badRequest('Mã tiêu chuẩn bổ sung không hợp lệ.');
    }
    const app = structuredClone(original);
    const now = new Date().toISOString();
    const key = requirementId?.toLowerCase();
    if (key && Array.isArray(files)) {
      const requirement = app.requirements?.[key] ?? app[key];
      if (requirement) {
        const knownIds = new Set((requirement.evidenceFiles || []).map((file: Record<string, any>) => file.id));
        requirement.evidenceFiles = [...(requirement.evidenceFiles || []), ...files.filter((file) => !knownIds.has(file.id))];
        app.requirements = { ...app.requirements, [key]: requirement };
        app[key] = requirement;
      }
    }
    app.supplementRequests = (app.supplementRequests || []).map((request: Record<string, any>) =>
      request.status === 'pending' && (!requirementId || request.requirementId === requirementId)
        ? { ...request, status: 'returned', returnedAt: now, returnedNotes: notes }
        : request
    );
    app.cityRequirementReviews = { ...app.cityRequirementReviews };
    for (const code of requirementId ? [requirementId] : ['TT01', 'TT02', 'TT03', 'TT04']) {
      const review = app.cityRequirementReviews[code];
      if (review?.judgment === 'needs_supplement') {
        app.cityRequirementReviews[code] = { ...review, judgment: 'reviewing' };
      }
    }
    if (!app.supplementRequests.some((request: Record<string, any>) => request.status === 'pending')) {
      app.status = 'city_supplement_returned';
    }
    app.updatedAt = now;
    await persistPortalProgramApplication('collective', original, app);
    appendPortalAuditLog({
      track: 'COLLECTIVE',
      applicationId: app.id,
      action: 'SUBMIT_COLLECTIVE_SUPPLEMENT',
      actorId: actor.id,
      actorName: actor.name,
      actorRole: actor.role,
      details: notes || 'Đã gửi bổ sung đến Thành phố.',
    });

    res.status(200).json({ success: true, data: app });
  }));

  router.post(
    '/collective/applications/:id/review/complete',
    requireAllowedRoles('CITY_OFFICER', 'CITY_MANAGER', 'ADMIN'),
    portalProgramHandler(async (req, res) => {
      requireProgramActor(req);
      const original = await requirePortalProgramApplication('collective', req.params.id);
      if (!isProgramCityEligible('collective', original)) {
        throw ApiError.conflict('Hồ sơ chưa được chuyển đến Thành phố.', 'NOT_FORWARDED');
      }
      const app = structuredClone(original);
      const { summaryNote } = (req.body || {}) as { summaryNote?: string };
      app.status = 'city_review_completed';
      app.reviewSummaryNote = summaryNote || '';
      app.updatedAt = new Date().toISOString();
      await persistPortalProgramApplication('collective', original, app);

      res.status(200).json({
        success: true,
        message: 'Đã hoàn tất thẩm định hồ sơ tập thể và chuyển Hội đồng xét chọn.',
        data: app,
      });
    })
  );

  router.post(
    '/collective/applications/:id/review/reopen',
    requireAllowedRoles('CITY_OFFICER', 'CITY_MANAGER', 'ADMIN'),
    portalProgramHandler(async (req, res) => {
      requireProgramActor(req);
      const original = await requirePortalProgramApplication('collective', req.params.id);
      if (!isProgramCityEligible('collective', original)) {
        throw ApiError.conflict('Hồ sơ chưa được chuyển đến Thành phố.', 'NOT_FORWARDED');
      }
      const app = structuredClone(original);
      app.status = 'city_in_review';
      app.updatedAt = new Date().toISOString();
      await persistPortalProgramApplication('collective', original, app);
      res.status(200).json({
        success: true,
        message: 'Đã mở lại thẩm định hồ sơ tập thể.',
        data: app,
      });
    })
  );

  router.post(
    '/collective/applications/:id/committee/decision',
    requireAllowedRoles('CITY_COMMITTEE'),
    portalProgramHandler(async (req, res) => {
      requireProgramActor(req);
      const original = await requirePortalProgramApplication('collective', req.params.id);
      if (!isProgramCityEligible('collective', original)) {
        throw ApiError.conflict('Hồ sơ chưa được chuyển đến Thành phố.', 'NOT_FORWARDED');
      }
      const app = structuredClone(original);
      const { outcome, notes } = (req.body || {}) as { outcome?: string; notes?: string };
      if (outcome !== 'recognized' && outcome !== 'not_recognized') {
        res.status(400).json({
          success: false,
          error: 'Kết luận Hội đồng phải là recognized hoặc not_recognized.',
        });
        return;
      }

      const actor = resolveSessionActor(req);
      app.status = 'finalized';
      app.committeeDecision = {
        outcome,
        notes: notes || '',
        decidedAt: new Date().toISOString(),
        decidedBy: actor.name,
      };
      app.updatedAt = new Date().toISOString();
      await persistPortalProgramApplication('collective', original, app);

      appendPortalAuditLog({
        track: 'COLLECTIVE',
        applicationId: app.id,
        action: 'COMMITTEE_COLLECTIVE_DECISION',
        actorId: actor.id,
        actorName: actor.name,
        actorRole: 'CITY_COMMITTEE',
        details: `Hội đồng kết luận hồ sơ tập thể: ${outcome}`,
      });

      res.status(200).json({
        success: true,
        message: 'Đã ghi nhận quyết định Hội đồng cho hồ sơ tập thể.',
        data: app,
      });
    })
  );

  router.post(
    '/collective/applications/:id/committee/publish',
    requireAllowedRoles('CITY_COMMITTEE'),
    portalProgramHandler(async (req, res) => {
      requireProgramActor(req);
      const original = await requirePortalProgramApplication('collective', req.params.id);
      if (!isProgramCityEligible('collective', original)) {
        throw ApiError.conflict('Hồ sơ chưa được chuyển đến Thành phố.', 'NOT_FORWARDED');
      }
      const app = structuredClone(original);
      const { decisionNumber, decisionDate } = (req.body || {}) as {
        decisionNumber?: string;
        decisionDate?: string;
      };

      const actor = resolveSessionActor(req);
      app.status = 'published';
      app.finalResult = {
        outcome: app.committeeDecision?.outcome || 'recognized',
        decisionNumber: decisionNumber || '112/QĐ-HSVTP',
        decisionDate: decisionDate || new Date().toLocaleDateString('vi-VN'),
        publishedAt: new Date().toISOString(),
        publishedBy: actor.name,
      };
      app.updatedAt = new Date().toISOString();
      await persistPortalProgramApplication('collective', original, app);

      appendPortalAuditLog({
        track: 'COLLECTIVE',
        applicationId: app.id,
        action: 'PUBLISH_COLLECTIVE_RESULT',
        actorId: actor.id,
        actorName: actor.name,
        actorRole: 'CITY_COMMITTEE',
        details: `Công bố kết quả Tập thể Sinh viên 5 Tốt (${app.finalResult.decisionNumber})`,
      });

      res.status(200).json({
        success: true,
        message: 'Đã công bố kết quả chính thức cho tập thể.',
        data: app,
      });
    })
  );

  router.post(
    '/collective/applications/:id/committee/reopen',
    requireAllowedRoles('CITY_COMMITTEE'),
    portalProgramHandler(async (req, res) => {
      requireProgramActor(req);
      const original = await requirePortalProgramApplication('collective', req.params.id);
      if (!isProgramCityEligible('collective', original)) {
        throw ApiError.conflict('Hồ sơ chưa được chuyển đến Thành phố.', 'NOT_FORWARDED');
      }
      const app = structuredClone(original);
      app.status = 'city_review_completed';
      app.updatedAt = new Date().toISOString();
      await persistPortalProgramApplication('collective', original, app);
      res.status(200).json({
        success: true,
        message: 'Đã mở lại kết luận Hội đồng cho hồ sơ tập thể.',
        data: app,
      });
    })
  );

  // =========================================================================
  // 4. EVIDENCE UPLOAD / RETRIEVAL & AUDIT LOGS
  // =========================================================================
  registerRevisionEvidenceRoutes(router, EXT_TO_MIME);

  router.post('/evidence/upload', portalProgramHandler(async (req, res) => {
    const expectedSubmittedRevision = req.body?.expectedSubmittedRevision ?? req.get('x-submitted-revision');
    const {
      id: clientEvidenceId,
      ownerTrack,
      applicationId,
      requirementOrCriterionId,
      fileName,
      fileType,
      fileSizeBytes,
      base64Content,
      fileUrl,
      r2ObjectKey: clientR2ObjectKey,
      r2Bucket: clientR2Bucket,
      remoteEvidenceId,
    } = (req.body || {}) as {
      id?: string;
      ownerTrack?: StoredEvidenceRecord['ownerTrack'];
      applicationId?: string;
      requirementOrCriterionId?: string;
      fileName?: string;
      fileType?: string;
      fileSizeBytes?: number;
      base64Content?: string;
      fileUrl?: string;
      r2ObjectKey?: string;
      r2Bucket?: string;
      remoteEvidenceId?: string;
    };

    if (!ownerTrack || !applicationId || !requirementOrCriterionId || !fileName) {
      res.status(400).json({
        success: false,
        errorCode: 'MISSING_EVIDENCE_METADATA',
        error: 'Thiếu thông tin hồ sơ, tiêu chí hoặc tên tệp minh chứng.',
      });
      return;
    }

    const program = await resolveProgramEvidenceApplication(applicationId, ownerTrack);
    if (program) {
      assertProgramOwner(requireProgramActor(req), program.app);
      await assertLegacyCitySupplementAllowed(undefined, program.track === 'collective' ? 'COLLECTIVE' : 'WHITE_BIRD', applicationId);
      const code = requirementOrCriterionId.toUpperCase();
      const validCodes = program.track === 'collective' ? ['TT01', 'TT02', 'TT03', 'TT04'] : ['WB01', 'WB02', 'WB03'];
      if (!validCodes.includes(code)) throw ApiError.badRequest('Mã tiêu chuẩn minh chứng không hợp lệ.');
      if (!canEditProgramDeclarations(program.app, code)) {
        throw ApiError.conflict('Minh chứng đã khóa hoặc không thuộc yêu cầu bổ sung.');
      }
      assertProgramSupplementWriteVersion(program.app, expectedSubmittedRevision);
      if (!(typeof base64Content === 'string' && base64Content.trim()) &&
          !(typeof clientR2ObjectKey === 'string' && clientR2ObjectKey.trim())) {
        throw ApiError.badRequest('Thiếu nội dung tệp minh chứng.');
      }
    } else if (ownerTrack !== 'INDIVIDUAL') {
      throw ApiError.notFound('hồ sơ chứa minh chứng');
    } else {
      if (resolveSessionActor(req).role === 'CITY_OFFICER') throw ApiError.forbidden();
      await assertLegacyCitySupplementAllowed(undefined, 'INDIVIDUAL', applicationId,
        typeof clientEvidenceId === 'string' ? clientEvidenceId.trim() : undefined);
    }

    const ext = (fileName.split('.').pop() || fileType || 'pdf')
      .toLowerCase()
      .replace(/^\./, '');

    if (!ALLOWED_EXTENSIONS.has(ext)) {
      res.status(400).json({
        success: false,
        errorCode: 'UNSUPPORTED_FILE_TYPE',
        error: `Định dạng tệp .${ext} không được hỗ trợ.`,
      });
      return;
    }

    const numericSize = Number(fileSizeBytes) || 1024;
    if (numericSize > MAX_EVIDENCE_SIZE_BYTES) {
      res.status(413).json({
        success: false,
        code: 'FILE_TOO_LARGE',
        errorCode: 'FILE_TOO_LARGE',
        error: 'Dung lượng tệp vượt quá giới hạn tối đa 100 MB.',
      });
      return;
    }

    const sizeKb = Math.max(1, Math.round(numericSize / 1024));
    const sizeLabel = sizeKb >= 1024 ? `${(sizeKb / 1024).toFixed(1)} MB` : `${sizeKb} KB`;
    const evidenceId =
      clientEvidenceId && typeof clientEvidenceId === 'string' && clientEvidenceId.trim()
        ? clientEvidenceId.trim()
        : `ev-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    if (isRevisionEvidenceId(evidenceId)) throw ApiError.conflict('Mã minh chứng dành cho bản chỉnh sửa.');

    const normalizedTrack = program?.track === 'white-bird' ? 'WHITE_BIRD' : program ? 'COLLECTIVE' : 'INDIVIDUAL';
    const priorEvidence = portalState.evidenceIndex.get(evidenceId)
      ?? (await hydrateEvidenceRecordFromNeonDb(evidenceId));
    if (priorEvidence && (
      priorEvidence.applicationId !== applicationId ||
      priorEvidence.requirementOrCriterionId.toLowerCase() !== requirementOrCriterionId.toLowerCase()
    )) {
      throw ApiError.conflict('Mã minh chứng đã được liên kết với hồ sơ hoặc tiêu chuẩn khác.');
    }
    if (priorEvidence && isNeonDbSyncEnabled() && (await protectedByUnitAmendments(priorEvidence, program) ||
        await isRevisionEvidenceRetained(
          await dbManager.getClient(),
          priorEvidence.remoteEvidenceId ? [priorEvidence.id, priorEvidence.remoteEvidenceId] : [priorEvidence.id]
        ))) {
      throw ApiError.conflict('Minh chứng đã được lưu trong một phiên bản hồ sơ và không thể thay thế.');
    }
    let resolvedR2ObjectKey =
      typeof clientR2ObjectKey === 'string' && clientR2ObjectKey.trim()
        ? clientR2ObjectKey.trim()
        : undefined;
    let resolvedR2Bucket =
      typeof clientR2Bucket === 'string' && clientR2Bucket.trim()
        ? clientR2Bucket.trim()
        : undefined;

    if (resolvedR2ObjectKey && !base64Content) {
      if (!isNeonDbSyncEnabled()) throw ApiError.badRequest('Cần tải trực tiếp nội dung tệp minh chứng.');
      if (!remoteEvidenceId) throw ApiError.badRequest('Thiếu mã tệp đã xác nhận.');
      const { dbManager } = await import('../../shared/database/prismaClient');
      const prisma = await dbManager.getClient();
      const linked = await prisma.evidenceObject.findFirst({
        where: {
          id: remoteEvidenceId, ownerUserId: requireProgramActor(req).id, objectKey: resolvedR2ObjectKey,
          ...(program ? { collectiveAppId: applicationId } : { individualAppId: applicationId }),
          isFinalized: true, deletedAt: null,
        },
        select: { bucketName: true },
      });
      if (!linked) throw ApiError.forbidden('Tệp lưu trữ không thuộc hồ sơ.');
      resolvedR2Bucket = linked.bucketName;
    }
    if (base64Content) {
      resolvedR2ObjectKey = undefined;
      resolvedR2Bucket = undefined;
    }
    if (!resolvedR2ObjectKey && base64Content && r2StorageClient.isConfigured() && isNeonDbSyncEnabled()) {
      try {
        const cleanBase64 = base64Content.includes(',')
          ? base64Content.slice(base64Content.indexOf(',') + 1)
          : base64Content;
        const bodyBuffer = Buffer.from(cleanBase64, 'base64');
        const sanitizedFileName = fileName.replace(/[^a-zA-Z0-9._-]/g, '_');
        const targetObjectKey = `evidence/${normalizedTrack.toLowerCase()}/${applicationId}/${evidenceId}-${sanitizedFileName}`;
        const mimeType = EXT_TO_MIME[ext] || 'application/pdf';
        const uploaded = await r2StorageClient.putObjectBuffer({
          objectKey: targetObjectKey,
          mimeType,
          body: bodyBuffer,
        });
        resolvedR2ObjectKey = uploaded.objectKey;
        resolvedR2Bucket = uploaded.bucketName;
      } catch (err) {
        console.warn(
          '[R2 Evidence Upload] Direct R2 upload fallback to PostgreSQL point-record:',
          err instanceof Error ? err.message : String(err)
        );
      }
    }

    const publicTestPath = path.resolve(process.cwd(), 'public/minhchung_test', path.basename(fileName));
    const portalEvidenceUrl = `/api/v2/portal/evidence/${encodeURIComponent(evidenceId)}`;
    const resolvedViewUrl = program ? portalEvidenceUrl :
      fileUrl ||
      (fs.existsSync(publicTestPath)
        ? `/minhchung_test/${encodeURIComponent(path.basename(fileName))}`
        : portalEvidenceUrl);

    const metadataRecord: StoredEvidenceRecord = {
      id: evidenceId,
      ownerTrack: normalizedTrack,
      applicationId,
      requirementOrCriterionId,
      name: fileName,
      fileType: ext,
      size: sizeLabel,
      uploadedAt: new Date().toLocaleDateString('vi-VN'),
      status: 'achieved',
      url: resolvedViewUrl,
      ...(resolvedR2ObjectKey ? { r2ObjectKey: resolvedR2ObjectKey } : {}),
      ...(resolvedR2Bucket ? { r2Bucket: resolvedR2Bucket } : {}),
      ...(remoteEvidenceId ? { remoteEvidenceId } : {}),
    };

    const onlineDbMode = isNeonDbSyncEnabled();
    if (onlineDbMode) {
      // Never store base64Content in Node.js RAM in online mode
      const dbRecord: StoredEvidenceRecord = resolvedR2ObjectKey
        ? metadataRecord
        : { ...metadataRecord, base64Content };
      await persistEvidenceRecordToNeonDb(dbRecord, Boolean(program));
      portalState.evidenceIndex.set(evidenceId, metadataRecord);
    } else {
      portalState.evidenceIndex.set(evidenceId, {
        ...metadataRecord,
        base64Content: resolvedR2ObjectKey ? undefined : base64Content,
      });
    }

    if (program) {
      const original = await requirePortalProgramApplication(program.track, applicationId);
      const key = requirementOrCriterionId.toLowerCase();
      const declaration = original.requirements?.[key] ?? original[key];
      if (!canEditProgramDeclarations(original, key)) {
        throw ApiError.conflict('Minh chứng đã khóa hoặc không thuộc yêu cầu bổ sung.');
      }
      assertProgramSupplementWriteVersion(original, expectedSubmittedRevision);
      if (declaration) {
        const evidenceFiles = Array.isArray(declaration.evidenceFiles) ? declaration.evidenceFiles : [];
        if (!evidenceFiles.some((file: Record<string, any>) => file.id === metadataRecord.id)) {
          const saved = {
            ...declaration,
            evidenceFiles: [...evidenceFiles, {
              id: metadataRecord.id, name: metadataRecord.name, fileType: metadataRecord.fileType,
              size: metadataRecord.size, uploadedAt: metadataRecord.uploadedAt,
              status: program.track === 'white-bird' ? 'ready' : metadataRecord.status, url: metadataRecord.url,
            }],
          };
          await persistPortalProgramApplication(program.track, original, {
            ...original,
            ...(program.track === 'collective' ? { [key]: saved } : {}),
            requirements: { ...original.requirements, [key]: saved },
          });
        }
      }
    }

    const actor = resolveSessionActor(req);
    appendPortalAuditLog({
      track: metadataRecord.ownerTrack,
      applicationId,
      action: 'UPLOAD_EVIDENCE_FILE',
      actorId: actor.id,
      actorName: actor.name,
      actorRole: actor.role,
      details: `Tải lên minh chứng "${metadataRecord.name}" (${metadataRecord.size}) cho ${requirementOrCriterionId}`,
    });
    savePortalStateToDisk();

    // The City worker processes the official forwarded version, not drafts at upload time.
    const studentApp = portalState.studentApplications[applicationId] as Record<string, any> | undefined;
    const dossier = program?.app ?? studentApp;
    const usesCityWorker = isCityAiEnabled(
      program?.app.schoolReview?.seasonId ?? dossier?.seasonId,
      program?.app.schoolReview?.unitId ?? dossier?.schoolReviewUnitId,
    );
    if (!isTestRuntime() && !usesCityWorker) void extractEvidenceWithOpenAI({
      evidenceId,
      fileName,
      mimeType: EXT_TO_MIME[ext] || 'application/pdf',
      fileBase64: base64Content,
      fileUrl: resolvedViewUrl,
      studentFullName: studentApp?.fullName || studentApp?.studentName,
      studentCode: studentApp?.studentCode,
      schoolName: studentApp?.schoolName || studentApp?.university,
      criterionId: requirementOrCriterionId,
      declaredValue: typeof (req.body as any)?.declaredValue === 'string' ? (req.body as any).declaredValue : undefined,
    }).catch(() => {
      // background OCR failure is non-blocking for student upload
    });

    res.status(201).json({
      success: true,
      data: onlineDbMode ? metadataRecord : portalState.evidenceIndex.get(evidenceId)!,
    });
  }));

  router.get('/evidence/:id', portalProgramHandler(async (req, res) => {
    const targetId = req.params.id;
    const revisionId = isRevisionEvidenceId(targetId);
    let record = revisionId
      ? await readRevisionEvidenceForViewer(targetId, requireProgramActor(req))
      : portalState.evidenceIndex.get(targetId);
    if (!record && !revisionId) {
      for (const item of portalState.evidenceIndex.values()) {
        if (item.name === targetId || item.remoteEvidenceId === targetId) {
          record = item;
          break;
        }
      }
    }
    if (!revisionId && (!record || (!record.r2ObjectKey && !record.base64Content))) {
      const hydrated = await hydrateEvidenceRecordFromNeonDb(record?.id || targetId);
      if (hydrated) {
        record = hydrated;
      }
    }
    // Fallback to authoritative EvidenceObject table in Neon PostgreSQL (for direct 3-step R2 uploads & portrait photos)
    if (!revisionId && (!record || (!record.r2ObjectKey && record.remoteEvidenceId)) && isNeonDbSyncEnabled()) {
      try {
        const { dbManager } = await import('../../shared/database/prismaClient');
        const prisma = await dbManager.getClient();
        const evObj = await prisma.evidenceObject.findFirst({
          where: {
            deletedAt: null,
            ...(record ? {
              id: record.remoteEvidenceId,
              ...(record.ownerTrack === 'INDIVIDUAL'
                ? { individualAppId: record.applicationId } : { collectiveAppId: record.applicationId }),
            } : {
              OR: [{ id: targetId }, { objectKey: targetId }, { originalFileName: targetId }],
            }),
          },
          orderBy: { uploadedAt: 'desc' },
        });
        if (evObj) {
          const sizeKb = Math.max(1, Math.round(Number(evObj.sizeBytes) / 1024));
          record = {
            id: record?.id || evObj.id,
            ownerTrack: record?.ownerTrack ?? evObj.track,
            applicationId: evObj.individualAppId || evObj.collectiveAppId || '',
            requirementOrCriterionId: record?.requirementOrCriterionId || 'general',
            name: evObj.originalFileName,
            fileType: evObj.extension,
            size: sizeKb >= 1024 ? `${(sizeKb / 1024).toFixed(1)} MB` : `${sizeKb} KB`,
            uploadedAt: evObj.uploadedAt.toLocaleDateString('vi-VN'),
            status: 'achieved',
            url: `/api/v2/portal/evidence/${encodeURIComponent(evObj.id)}`,
            r2ObjectKey: evObj.objectKey,
            r2Bucket: evObj.bucketName,
            remoteEvidenceId: evObj.id,
          };
          portalState.evidenceIndex.set(record.id, record);
        }
      } catch {
        // Ignore DB lookup fallback errors
      }
    }

    // Filename or object-key fallback must apply the same authorization as an exact revision ID.
    if (!revisionId && record) {
      const alias = [record.id, record.remoteEvidenceId].find((key) => key && isRevisionEvidenceId(key));
      if (alias) record = await readRevisionEvidenceForViewer(alias, requireProgramActor(req));
    }
    if (!record) {
      res.status(404).json({
        success: false,
        errorCode: 'EVIDENCE_NOT_FOUND',
        error: `Không tìm thấy tệp minh chứng ${targetId}`,
      });
      return;
    }

    const scoped = isRevisionEvidenceId(record.id);
    if (!scoped) await assertProgramEvidenceAccess(req, record);
    res.set('Cache-Control', 'private, no-store');
    const fetchDest = String(req.headers['sec-fetch-dest'] || '').toLowerCase();
    const isDirectMediaNavigation =
      req.query.raw === '1' ||
      fetchDest === 'iframe' ||
      fetchDest === 'image' ||
      fetchDest === 'document' ||
      fetchDest === 'embed' ||
      fetchDest === 'object';

    if (record.r2ObjectKey && r2StorageClient.isConfigured() && (scoped || isNeonDbSyncEnabled())) {
      try {
        const presignedGet = await r2StorageClient.createPresignedGetUrl({
          objectKey: record.r2ObjectKey,
          fileName: record.name,
          mimeType: EXT_TO_MIME[record.fileType] || 'application/pdf',
        });
        if (isDirectMediaNavigation) {
          res.redirect(302, presignedGet.viewUrl);
          return;
        }
        res.status(200).json({
          success: true,
          data: {
            ...record,
            url: presignedGet.viewUrl,
            viewUrl: presignedGet.viewUrl,
          },
        });
        return;
      } catch {
        // Fall through to returning record
      }
    }

    if (isDirectMediaNavigation && record.base64Content) {
      const cleanBase64 = record.base64Content.includes(',')
        ? record.base64Content.slice(record.base64Content.indexOf(',') + 1)
        : record.base64Content;
      const buf = Buffer.from(cleanBase64, 'base64');
      res.setHeader('Content-Type', EXT_TO_MIME[record.fileType] || 'application/pdf');
      const fallbackName = record.name.replace(/[^\x20-\x7e]|["\\]/g, '_');
      const name = encodeURIComponent(record.name).replace(/['()]/g, (char) => `%${char.charCodeAt(0).toString(16)}`);
      res.setHeader('Content-Disposition', `inline; filename="${fallbackName}"; filename*=UTF-8''${name}`);
      res.status(200).send(buf);
      return;
    }

    res.status(200).json({ success: true, data: record });
  }));

  router.delete('/evidence/:id', portalProgramHandler(async (req, res) => {
    const { id } = req.params;
    if (isRevisionEvidenceId(id)) {
      // Revision files are removed only by editing links. History keeps the original file.
      res.json({ success: true });
      return;
    }
    const existing = portalState.evidenceIndex.get(id) ?? await hydrateEvidenceRecordFromNeonDb(id);
    if (!existing) {
      res.json({ success: true });
      return;
    }
    const program = await assertProgramEvidenceAccess(req, existing, true);
    if (!program) await assertLegacyCitySupplementAllowed(undefined, 'INDIVIDUAL', existing.applicationId, existing.id);
    if (isRevisionEvidenceId(existing.id) || (isNeonDbSyncEnabled() && (
      await protectedByUnitAmendments(existing, program) ||
      await isRevisionEvidenceRetained(
        await dbManager.getClient(),
        existing.remoteEvidenceId ? [existing.id, existing.remoteEvidenceId, id] : [existing.id, id]
      )
    ))) {
      res.json({ success: true });
      return;
    }
    if (existing?.r2ObjectKey && r2StorageClient.isConfigured() && isNeonDbSyncEnabled()) {
      void r2StorageClient.deleteObject(existing.r2ObjectKey).catch(() => {});
    }
    portalState.evidenceIndex.delete(id);
    void deleteEvidenceRecordFromNeonDb(id);
    savePortalStateToDisk();

    const actor = resolveSessionActor(req);
    appendPortalAuditLog({
      track: existing.ownerTrack,
      applicationId: existing.applicationId,
      action: 'DELETE_EVIDENCE_FILE',
      actorId: actor.id,
      actorName: actor.name,
      actorRole: actor.role,
      details: `Xóa tệp minh chứng ${id}`,
    });

    res.status(200).json({ success: true });
  }));

  router.get('/audit-logs', portalProgramHandler(async (req, res) => {
    const applicationId = req.query.applicationId as string | undefined;
    const track = req.query.track as string | undefined;
    const actor = resolveSessionActor(req);
    if (actor.role === 'CITY_OFFICER') res.set('Cache-Control', 'private, no-store');
    const entries = portalState.auditLogs.filter((entry) => {
      if (applicationId && entry.applicationId !== applicationId) return false;
      if (track && entry.track !== track) return false;
      return true;
    });
    const needsProgramScope = entries.some((entry) => entry.track === 'COLLECTIVE' || entry.track === 'WHITE_BIRD');
    const visibleProgramIds = new Set<string>();
    if (needsProgramScope && actor.authenticated) {
      for (const programTrack of ['collective', 'white-bird'] as const) {
        const applications = applicationId
          ? [await findPortalProgramApplication(programTrack, applicationId)]
          : await listPortalProgramApplications(programTrack);
        for (const application of applications) {
          if (application && canReadProgram(programTrack, actor, application)) visibleProgramIds.add(application.id);
        }
      }
    }
    const individualStaffById = actor.role === 'CITY_OFFICER'
      ? new Map(portalState.individualStaffRecords.map((record) => [record.applicationId, record]))
      : null;
    const filtered = entries.filter((entry) => {
      if (entry.track === 'COLLECTIVE' || entry.track === 'WHITE_BIRD') {
        return Boolean(entry.applicationId && visibleProgramIds.has(entry.applicationId));
      }
      if (entry.track === 'INDIVIDUAL' && individualStaffById) {
        const id = entry.applicationId;
        return Boolean(id && canCityOfficerReadIndividualApplication(
          portalState.studentApplications[id], individualStaffById.get(id)
        ));
      }
      return true;
    });

    res.status(200).json({
      success: true,
      count: filtered.length,
      data: filtered,
    });
  }));
}
