import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { ApiError } from '../../shared/errors/apiError';
import {
  cachePortalProgramApplication,
  collectionFor,
  type PortalProgramApplication,
  type PortalProgramTrack,
} from '../domainPortal/programSchoolReview.store';
import { validateProgramSubmission } from '../domainPortal/programSchoolReview.routes';
import { isOpenProgramUnitReview } from '../unitAmendments/programUnitAmendmentPolicy';
import { changedProgramRevisionCriteria, programRevisionRequirementKeys, projectProgramStudentRevision } from './programRevisionReview';
import {
  isRelationalCollectiveSource,
  loadRelationalCollective,
  publishRelationalCollective,
} from './relationalCollectiveRevision';
import type { RevisionAdapter, RevisionApplication } from './revisionTypes';

const { 'white-bird': whiteBirdKeys, collective: collectiveKeys } = programRevisionRequirementKeys;
const programFields = {
  collective: ['facultyName', 'contactPhone', 'collectiveName', 'representative'],
  'white-bird': ['facultyName', 'contactPhone', 'nominationTitle', 'nomineeName', 'className'],
} as const;

const requirementFields = {
  tt01: ['isRecognizedSchoolLevel', 'recognitionStatus', 'recognizedCollectiveName', 'recognizedAcademicYear',
    'issuingUnitName', 'decisionNumber', 'decisionDate', 'referenceNotes'],
  tt02: ['totalMembers', 'participatingCount', 'censusDate', 'notes', 'structuredMembers'],
  tt03: ['recognizedCount', 'recognizedAcademicYear', 'issuingInstitutionName', 'recognitionSource',
    'notes', 'structuredRecognizedMembers'],
  tt04: ['noViolationsConfirmed', 'violationStatus', 'confirmingUnitName', 'confirmationDate',
    'scopeYear', 'confirmationDocNumber', 'notes'],
  wb01: ['nominatingUnitType', 'nominatingUnitName', 'nominatingDocumentNumber', 'nominatingDate',
    'nominatorSignerName', 'endorsementSummary'],
  wb02: ['reportTitle', 'implementationPeriod', 'contextAndObjectives', 'solutionAndExecution', 'impactAndResults',
    'scalabilityAndSpread', 'exemplaryNature', 'leadRepresentative', 'leadUnit', 'leadPhone', 'leadEmail',
    'presentationLink', 'coAuthorsOrTeamMembers', 'commitmentConfirmed', 'officerTerms', 'annualAchievements',
    'academicAndPriority'],
  wb03: ['awardOrRecognitionSummary', 'highestAwardLevel', 'decisionNumbersAndDates', 'mediaAndProductLinks',
    'practicalApplicationNote'],
} as const;

const text = z.string();
const boundedCount = z.number().int().min(0).max(2_147_483_647);
const memberSchema = z.object({
  id: text, fullName: text, studentCode: text, className: text.optional(),
  isParticipatingMovement: z.boolean(), isSchoolSv5tRecognized: z.boolean(),
  recognitionDecisionNumber: text.optional(), dataOrigin: text, notes: text.optional(),
});
const fieldValidators: Record<string, z.ZodType> = {
  representative: z.object({
    fullName: text, studentCode: text.optional(), position: text.optional(),
    email: text.optional(), phone: text.optional(),
  }),
  isRecognizedSchoolLevel: z.boolean(),
  totalMembers: boundedCount,
  participatingCount: boundedCount,
  recognizedCount: boundedCount,
  structuredMembers: z.array(memberSchema),
  structuredRecognizedMembers: z.array(memberSchema),
  noViolationsConfirmed: z.boolean(),
  commitmentConfirmed: z.boolean(),
  officerTerms: z.array(z.object({
    id: text, position: text, unit: text, unitType: z.enum(['WITH_HOI', 'WITHOUT_HOI']),
    startMonthYear: text, endMonthYear: text, isCurrent: z.boolean().optional(), notes: text.optional(),
  })),
  annualAchievements: z.array(z.object({
    id: text, academicYear: text, roleOrPosition: text, achievementSummary: text, awardLevel: text,
    documentReference: text.optional(),
  })),
  academicAndPriority: z.object({
    gpaText: text.optional(), trainingScoreText: text.optional(), sv5tRecognitions: text.optional(),
    volunteerActivities: text.optional(), scientificResearch: text.optional(), otherAwards: text.optional(),
  }),
};
const evidenceData = z.object({
  id: z.string().min(1),
  name: text.optional(), fileType: text.optional(), size: text.optional(), uploadedAt: text.optional(),
  evidenceCategory: text.optional(), customCategoryLabel: text.optional(), documentReference: text.optional(),
  academicYear: text.optional(), notes: text.optional(),
});

function asRecord(value: unknown): RevisionApplication | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as RevisionApplication;
  return undefined;
}

function pickFields(
  source: RevisionApplication,
  original: RevisionApplication,
  allowed: readonly string[]
): RevisionApplication {
  const changes: RevisionApplication = {};
  for (const key of allowed) {
    if (!Object.hasOwn(source, key) || isDeepStrictEqual(source[key], original[key])) continue;
    const parsed = (fieldValidators[key] ?? text).safeParse(source[key]);
    if (!parsed.success) throw ApiError.badRequest('Thông tin kê khai không hợp lệ.', 'INVALID_PROGRAM_REVISION');
    changes[key] = parsed.data;
  }
  return changes;
}

function reviseEvidenceFiles(candidate: unknown, original: unknown): RevisionApplication[] {
  const parsed = z.array(evidenceData).safeParse(candidate);
  if (!parsed.success || new Set(parsed.data.map(({ id }) => id)).size !== parsed.data.length) {
    throw ApiError.badRequest('Danh sách minh chứng không hợp lệ.', 'REVISION_INVALID_EVIDENCE');
  }
  const oldFiles = Array.isArray(original) ? original : [];
  return parsed.data.map(({ id, name, fileType, size, uploadedAt, ...notes }) => {
    const existing = oldFiles.find((file) => file?.id === id);
    if (existing) return { ...existing, ...notes };
    return {
      id, name, fileType, size, uploadedAt, ...notes,
      status: 'has_evidence',
      url: `/api/v2/portal/evidence/${encodeURIComponent(id)}`,
    };
  });
}

export function applyPortalDraft(
  track: PortalProgramTrack,
  official: PortalProgramApplication,
  candidate: RevisionApplication
): PortalProgramApplication {
  const next = { ...official, ...pickFields(candidate, official, programFields[track]) };
  const requirements = { ...official.requirements };
  const keys = track === 'collective' ? collectiveKeys : whiteBirdKeys;
  for (const key of keys) {
    const fromCandidate = asRecord(track === 'collective'
      ? candidate[key] ?? candidate.requirements?.[key]
      : candidate.requirements?.[key]);
    if (!fromCandidate) continue;
    const fromOfficial = (track === 'collective' ? official[key] ?? requirements[key] : requirements[key]) ?? {};
    const updated = {
      ...fromOfficial,
      ...pickFields(fromCandidate, fromOfficial, requirementFields[key]),
      ...(fromCandidate.evidenceFiles === undefined ? {} : {
        evidenceFiles: reviseEvidenceFiles(fromCandidate.evidenceFiles, fromOfficial.evidenceFiles),
      }),
    };
    requirements[key] = updated;
    if (track === 'collective') next[key] = updated;
  }
  return { ...next, requirements };
}

export function buildPortalProgramRevision(
  track: PortalProgramTrack,
  official: PortalProgramApplication,
  candidate: RevisionApplication,
  version: number,
  now: Date
): PortalProgramApplication {
  if (!official.schoolReview) throw ApiError.conflict('Hồ sơ thiếu thông tin sơ tuyển.', 'REVISION_REVIEW_STARTED');
  const application = applyPortalDraft(track, official, candidate);
  return {
    ...application,
    schoolReview: projectProgramStudentRevision(
      official.schoolReview, changedProgramRevisionCriteria(track, official, application), version, now,
    ),
    submittedRevision: version,
    lastResubmittedAt: now.toISOString(),
    updatedAt: now.toISOString(),
  };
}

function isPortalEligible(app: PortalProgramApplication): boolean {
  return app.status === 'school_review' && isOpenProgramUnitReview(app.schoolReview) &&
    app.schoolReviewUnitId === app.schoolReview?.unitId &&
    Number.isFinite(Date.parse(app.submittedAt)) &&
    !app.finalResult && !app.assignedOfficerId && !app.reviewedAt && !app.institutionalSignOff &&
    !app.submittedDirectlyToCityAt && !app.committeeSubmittedAt &&
    [app.wb01Judgment, app.wb02Judgment, app.wb03Judgment].every((value) => !value || value === 'not_reviewed') &&
    Object.keys(app.cityRequirementReviews ?? {}).length === 0;
}

export function portalEvidenceIds(app: RevisionApplication): string[] {
  const evidenceIds = [...collectiveKeys, ...whiteBirdKeys].flatMap((key) => {
    const requirement = app[key] ?? app.requirements?.[key];
    if (requirement?.evidenceFiles === undefined) return [];
    if (!Array.isArray(requirement.evidenceFiles) ||
        requirement.evidenceFiles.some((file: unknown) => typeof asRecord(file)?.id !== 'string' || !asRecord(file)?.id)) {
      throw ApiError.badRequest('Danh sách minh chứng không hợp lệ.', 'REVISION_INVALID_EVIDENCE');
    }
    return requirement.evidenceFiles.map(({ id }: { id: string }) => id);
  });
  return [...new Set(evidenceIds)];
}

function validateProgramRevision(
  track: PortalProgramTrack,
  draft: PortalProgramApplication,
  before: RevisionApplication,
): void {
  validateProgramSubmission(track, draft);
  if (track !== 'collective') return;
  const tt02 = draft.tt02 ?? draft.requirements?.tt02;
  const tt03 = draft.tt03 ?? draft.requirements?.tt03;
  const total = tt02?.totalMembers;
  if ([tt02?.participatingCount, tt03?.recognizedCount]
    .some((count) => count !== undefined && (!Number.isSafeInteger(count) || count < 0 || count > total))) {
    throw ApiError.badRequest('Số thành viên tham gia hoặc được công nhận không thể vượt quá tổng số thành viên.', 'INVALID_MEMBER_COUNT');
  }
  const priorTt01 = before.tt01 ?? before.requirements?.tt01;
  const tt01 = draft.tt01 ?? draft.requirements?.tt01;
  const relatedFields = ['issuingUnitName', 'decisionNumber', 'recognitionStatus', 'isRecognizedSchoolLevel'];
  if (tt01 && relatedFields.some((key) => tt01[key] !== priorTt01?.[key]) &&
      (typeof tt01.issuingUnitName !== 'string' || !tt01.issuingUnitName.trim() ||
        (tt01.isRecognizedSchoolLevel && (typeof tt01.decisionNumber !== 'string' || !tt01.decisionNumber.trim())))) {
    throw ApiError.badRequest('Vui lòng kiểm tra đơn vị và số quyết định công nhận TT01.', 'INVALID_TT01_DECLARATION');
  }
  const tt04 = draft.tt04 ?? draft.requirements?.tt04;
  const priorTt04 = before.tt04 ?? before.requirements?.tt04;
  if (tt04 && tt04.confirmingUnitName !== priorTt04?.confirmingUnitName &&
      (typeof tt04.confirmingUnitName !== 'string' || !tt04.confirmingUnitName.trim())) {
    throw ApiError.badRequest('Vui lòng nhập đơn vị xác nhận TT04.', 'INVALID_TT04_DECLARATION');
  }
}

export const programRevisionAdapter: RevisionAdapter = {
  async load(tx, track, id, actor) {
    if (track === 'individual') return null;
    const rows = await tx.$queryRawUnsafe(
      'SELECT payload FROM portal_persistent_records WHERE collection = $1 AND record_key = $2 FOR UPDATE',
      collectionFor(track), id,
    ) as Array<{ payload: PortalProgramApplication }>;
    const app = rows[0]?.payload;
    if (!app) return track === 'collective' ? loadRelationalCollective(tx, id, actor) : null;
    if (app.preparedByUserId !== actor.id ||
        !(actor.role === 'STUDENT' || (track === 'collective' && actor.role === 'COLLECTIVE_PREPARER'))) {
      throw ApiError.forbidden('Bạn không có quyền cập nhật hồ sơ này.');
    }
    return {
      id, application: app, seasonId: app.schoolReview?.seasonId ?? '',
      unitId: app.schoolReview?.unitId ?? '', eligible: isPortalEligible(app),
      source: track,
    };
  },
  build(target, application, final) {
    const track = isRelationalCollectiveSource(target.source) ? 'collective' : target.source as PortalProgramTrack;
    const draft = applyPortalDraft(track, target.application, application);
    if (final) validateProgramRevision(track, draft, target.application);
    return draft;
  },
  evidenceIds(application) {
    return portalEvidenceIds(application);
  },
  async publish(tx, target, application, info) {
    if (isRelationalCollectiveSource(target.source)) return publishRelationalCollective(tx, target, application, info);
    const track = target.source as PortalProgramTrack;
    const next = buildPortalProgramRevision(track, target.application, application, info.version, new Date(info.updatedAt));
    const written = await tx.$executeRawUnsafe(
      'UPDATE portal_persistent_records SET payload = $3::jsonb, updated_at = NOW() WHERE collection = $1 AND record_key = $2',
      collectionFor(track), target.id, JSON.stringify(next),
    );
    if (written !== 1) throw ApiError.conflict('Hồ sơ đã thay đổi. Vui lòng tải lại.', 'APPLICATION_VERSION_CONFLICT');
    return next;
  },
  afterPublish(target, application) {
    if (!isRelationalCollectiveSource(target.source)) {
      cachePortalProgramApplication(target.source as PortalProgramTrack, application);
    }
  },
};
