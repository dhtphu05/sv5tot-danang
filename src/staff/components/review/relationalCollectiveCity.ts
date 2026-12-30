import { apiRequest } from '../../../shared/api/httpClient';
import type { ProgramSchoolReview } from '../../../entities/application/programSchoolReview';
import { isCollectiveCityEligible } from '../../programCityEligibility';
import type {
  ApplicationEvidence, CityRequirementJudgment, CityRequirementReviewRecord, CollectiveApplication,
  CollectiveRequirementId, CollectiveType, CollectiveWorkflowStatus,
} from '../../collectiveTypes';
import type { RelationalCollectiveReviewRecord } from '../school/programReviewData';

const collectivePath = '/api/v2/collective-applications';
const workflowPath = '/api/v2/city-workflow';
const committeePath = '/api/v2/committee';
type ResponseData<T> = { success: boolean; data: T };

const states = {
  CITY_UNASSIGNED: 'city_unassigned',
  CITY_ASSIGNED: 'city_assigned',
  CITY_IN_REVIEW: 'city_in_review',
  CITY_SUPPLEMENT_REQUESTED: 'city_supplement_requested',
  CITY_SUPPLEMENT_RETURNED: 'city_supplement_returned',
  CITY_REVIEW_COMPLETED: 'city_review_completed',
  COMMITTEE_PENDING: 'committee_pending',
  FINALIZED_RECOGNIZED: 'finalized',
  FINALIZED_NOT_RECOGNIZED: 'finalized',
  PUBLISHED: 'published',
} as const satisfies Record<string, CollectiveWorkflowStatus>;

export const RELATIONAL_JUDGMENT_LABELS = {
  NOT_REVIEWED: 'Chưa xét',
  REVIEWING: 'Đang xét',
  SUITABLE: 'Phù hợp',
  NEEDS_SUPPLEMENT: 'Cần bổ sung',
  UNSUITABLE: 'Không phù hợp',
  NEEDS_CONSIDERATION: 'Cần xem xét thêm',
} as const;

export type RelationalCityJudgmentStatus = keyof typeof RELATIONAL_JUDGMENT_LABELS;
export type RelationalCommitteeOutcome = 'RECOGNIZED' | 'NOT_RECOGNIZED';

export interface RelationalCityJudgment {
  requirementCode: CollectiveRequirementId;
  judgmentStatus: RelationalCityJudgmentStatus;
  reviewerUserId?: string | null;
  reviewerNameSnapshot?: string | null;
  reviewerNote?: string | null;
  reviewedAt?: string | null;
}

interface RelationalFinalResult {
  outcome: RelationalCommitteeOutcome;
  isPublished: boolean;
  decisionNumberSnapshot?: string | null;
  decisionDateSnapshot?: string | null;
  finalizedAt?: string | null;
  publishedAt?: string | null;
  summaryNote?: string | null;
}

export interface RelationalCityDetail {
  application: Omit<RelationalCollectiveReviewRecord['application'], 'schoolReview'> & {
    seasonId: string;
    collectiveUnitId: string;
    collectiveTypeSnapshot: Uppercase<CollectiveType>;
    academicYear: string;
    preparerUserId: string;
    schoolReviewUnitId: string;
    schoolReviewUnitName?: string | null;
    schoolReview?: ProgramSchoolReview | null;
    cityReviewReadOnly?: boolean;
    workflowStatus: keyof typeof states | 'DRAFT' | 'SCHOOL_REVIEW';
    assignedCityOfficerId?: string | null;
    assignedCityOfficerName?: string | null;
    assignedAt?: string | null;
    cityReviewCompletedAt?: string | null;
    officerSummaryNote?: string | null;
    submittedToCityAt?: string | null;
    openSupplementCount: number;
    version: number;
    createdAt: string;
    updatedAt: string;
  };
  requirements: RelationalCollectiveReviewRecord['requirements'];
  cityRequirementJudgments?: RelationalCityJudgment[];
  finalResult?: RelationalFinalResult | null;
  preparerAuthorization?: { contactPhone?: string | null };
}

export interface RelationalCityCollective extends CollectiveApplication {
  relationalCityRecord: { version: number; seasonId: string; applicationCode: string };
}

export function isRelationalCityCollective(app: CollectiveApplication): app is RelationalCityCollective {
  return 'relationalCityRecord' in app;
}

function criterionProjection(records: RelationalCityJudgment[], requirementId: CollectiveRequirementId): CityRequirementReviewRecord {
  const record = records.find((row) => row.requirementCode === requirementId);
  return {
    requirementId,
    judgment: record ? record.judgmentStatus.toLowerCase() as CityRequirementJudgment : 'not_reviewed',
    officerNotes: record?.reviewerNote || undefined,
    officerName: record?.reviewerNameSnapshot || undefined,
    reviewedAt: record?.reviewedAt || undefined,
    reviewedBy: record?.reviewerUserId || undefined,
  };
}

export function projectRelationalCityCollective(detail: RelationalCityDetail): RelationalCityCollective | null {
  const { application, requirements, cityRequirementJudgments = [], finalResult } = detail;
  if (application.workflowStatus === 'DRAFT') return null;
  const waiting = application.workflowStatus === 'SCHOOL_REVIEW' && application.cityReviewReadOnly === true;
  const status = application.workflowStatus === 'SCHOOL_REVIEW' ? 'school_review' : states[application.workflowStatus];
  if (!waiting && !isCollectiveCityEligible({
    status, schoolReview: application.schoolReview ?? undefined, cityReviewReadOnly: application.cityReviewReadOnly,
  })) return null;

  const byCode = new Map(requirements.map((row) => [row.requirementCode, row]));
  const tt01 = byCode.get('TT01');
  const tt02 = byCode.get('TT02');
  const tt03 = byCode.get('TT03');
  const tt04 = byCode.get('TT04');
  const evidenceFiles = (row?: RelationalCityDetail['requirements'][number]): ApplicationEvidence[] => (row?.evidenceLinks || []).map((file) => ({
    id: file.evidenceObjectId, name: file.fileName, fileType: file.mimeType, status: 'ready', size: '', uploadedAt: '',
  }));
  const result = finalResult?.outcome || (
    application.workflowStatus === 'FINALIZED_RECOGNIZED' ? 'RECOGNIZED' :
    application.workflowStatus === 'FINALIZED_NOT_RECOGNIZED' ? 'NOT_RECOGNIZED' : undefined
  );
  const outcome = result === 'RECOGNIZED' ? 'recognized' : result === 'NOT_RECOGNIZED' ? 'not_recognized' : undefined;
  const submittedAt = waiting ? application.schoolReview?.submittedAt :
    application.submittedToCityAt || application.schoolReview?.forwardedAt || undefined;
  return {
    id: application.id,
    cityReviewReadOnly: waiting || undefined,
    applicationType: 'COLLECTIVE',
    relationalCityRecord: { version: application.version, seasonId: application.seasonId, applicationCode: application.applicationCode },
    collectiveId: application.collectiveUnitId,
    collectiveName: application.collectiveNameSnapshot,
    collectiveType: application.collectiveTypeSnapshot === 'CLUB_TEAM_GROUP' ? 'club_team_group' : application.collectiveTypeSnapshot as CollectiveType,
    institutionId: application.institutionId,
    institutionName: application.institutionName || application.institutionId,
    schoolReviewUnitId: application.schoolReviewUnitId as CollectiveApplication['schoolReviewUnitId'],
    schoolReviewUnitName: application.schoolReviewUnitName || application.schoolReviewUnitId,
    academicYear: application.academicYear,
    preparedByUserId: application.preparerUserId,
    preparedByUserName: application.preparerName || '',
    preparedByUserEmail: '',
    contactPhone: detail.preparerAuthorization?.contactPhone || '',
    facultyName: '',
    status,
    createdAt: application.createdAt,
    updatedAt: application.updatedAt,
    submittedAt,
    submittedDirectlyToCityAt: application.schoolReview ? undefined : submittedAt,
    schoolReview: application.schoolReview || undefined,
    assignedOfficerId: application.assignedCityOfficerId || undefined,
    assignedOfficerName: application.assignedCityOfficerName || undefined,
    assignedAt: application.assignedAt || undefined,
    cityReviewCompletedAt: application.cityReviewCompletedAt || undefined,
    cityReviewSummaryNote: application.officerSummaryNote || undefined,
    tt01: {
      isRecognizedSchoolLevel: application.tt01IsSchoolRecognized,
      recognitionStatus: tt01?.tt01RecognitionStatus?.toLowerCase() as CollectiveApplication['tt01']['recognitionStatus'],
      recognizedCollectiveName: tt01?.tt01RecognizedCollectiveName,
      recognizedAcademicYear: tt01?.tt01RecognizedAcademicYear || '',
      issuingUnitName: tt01?.tt01IssuingUnitName || '', decisionNumber: tt01?.tt01DecisionNumber || '',
      decisionDate: tt01?.tt01DecisionDate || '', referenceNotes: tt01?.applicantNotes, evidenceFiles: evidenceFiles(tt01),
    },
    tt02: {
      totalMembers: application.totalMembers, participatingCount: application.participatingMembers,
      censusDate: tt02?.tt02CensusDate || '', notes: tt02?.applicantNotes, structuredMembers: [], evidenceFiles: evidenceFiles(tt02),
    },
    tt03: {
      recognizedCount: application.recognizedMembers, recognizedAcademicYear: tt03?.tt03RecognizedAcademicYear || '',
      issuingInstitutionName: tt03?.tt03IssuingInstitutionName || '', recognitionSource: tt03?.tt03RecognitionSource,
      notes: tt03?.applicantNotes, structuredRecognizedMembers: [], evidenceFiles: evidenceFiles(tt03),
    },
    tt04: {
      noViolationsConfirmed: application.tt04ViolationStatus === 'NO_VIOLATIONS',
      violationStatus: application.tt04ViolationStatus.toLowerCase() as CollectiveApplication['tt04']['violationStatus'],
      confirmingUnitName: tt04?.tt04ConfirmingUnitName || '', confirmationDate: tt04?.tt04ConfirmationDate || '',
      confirmationDocNumber: tt04?.tt04ConfirmationDocNumber, scopeYear: tt04?.tt04ScopeYear || application.academicYear,
      notes: tt04?.applicantNotes, evidenceFiles: evidenceFiles(tt04),
    },
    correctionHistory: [],
    cityRequirementReviews: {
      TT01: criterionProjection(cityRequirementJudgments, 'TT01'), TT02: criterionProjection(cityRequirementJudgments, 'TT02'),
      TT03: criterionProjection(cityRequirementJudgments, 'TT03'), TT04: criterionProjection(cityRequirementJudgments, 'TT04'),
    },
    cityEvidenceReviews: {},
    supplementRequests: [],
    auditHistory: [],
    committeeOutcome: outcome,
    committeeDecidedAt: finalResult?.finalizedAt || undefined,
    committeeNotes: finalResult?.summaryNote || undefined,
    finalResult: outcome ? {
      applicationId: application.id, outcome, isPublished: finalResult?.isPublished ?? status === 'published',
      decisionNumber: finalResult?.decisionNumberSnapshot || undefined, decisionDate: finalResult?.decisionDateSnapshot || undefined,
      finalizedAt: finalResult?.finalizedAt || undefined, publishedAt: finalResult?.publishedAt || undefined,
    } : undefined,
  };
}

export async function loadRelationalCityCollectives(
  seasonId?: string, options?: { includeWaiting?: boolean }
): Promise<RelationalCityCollective[]> {
  const params = new URLSearchParams();
  if (seasonId) params.set('seasonId', seasonId);
  if (options?.includeWaiting) params.set('includeWaiting', 'true');
  const suffix = params.size ? `?${params}` : '';
  const { data } = await apiRequest<ResponseData<RelationalCityDetail[]>>(`${collectivePath}/city-review${suffix}`);
  return data.flatMap((detail) => {
    const app = projectRelationalCityCollective(detail);
    return app ? [app] : [];
  });
}

// Pass the authorized detail to the first workspace mount only, never across reloads or refreshes.
const openingDetails = new WeakMap<RelationalCityCollective, RelationalCityDetail>();

async function readCityDetail(id: string): Promise<RelationalCityDetail> {
  const { data } = await apiRequest<ResponseData<RelationalCityDetail>>(`${collectivePath}/${encodeURIComponent(id)}`);
  if (data?.application?.id !== id) throw new Error('Không tìm thấy hồ sơ tập thể.');
  return data;
}

export async function loadRelationalCityOpening(id: string): Promise<RelationalCityCollective | null> {
  const data = await readCityDetail(id);
  const app = projectRelationalCityCollective(data);
  if (app && isCollectiveCityEligible(app)) openingDetails.set(app, data);
  return app;
}

export async function loadRelationalCityDetail(id: string, opening?: RelationalCityCollective): Promise<RelationalCityDetail> {
  const encoded = encodeURIComponent(id);
  const initial = opening?.id === id ? openingDetails.get(opening) : undefined;
  if (opening) openingDetails.delete(opening);
  const data = initial ?? await readCityDetail(id);
  if (data.application.cityReviewReadOnly) return data;
  const [judgments, result] = await Promise.all([
    apiRequest<ResponseData<{ judgments: RelationalCityJudgment[] }>>(`${workflowPath}/${encoded}/collective-judgments`),
    apiRequest<ResponseData<{ result: RelationalFinalResult | null }>>(`${committeePath}/${encoded}/result?track=COLLECTIVE`),
  ]);
  return { ...data, cityRequirementJudgments: judgments.data.judgments, finalResult: result.data.result };
}

export async function saveRelationalCityJudgment(id: string, criterion: CollectiveRequirementId, judgmentStatus: RelationalCityJudgmentStatus, reviewerNote: string): Promise<void> {
  await apiRequest(`${workflowPath}/${encodeURIComponent(id)}/collective-judgments/${criterion}`, { method: 'PUT', body: { judgmentStatus, reviewerNote } });
}

export async function completeRelationalCityReview(id: string, expectedVersion: number, summaryNote: string): Promise<void> {
  await apiRequest(`${workflowPath}/${encodeURIComponent(id)}/complete?track=COLLECTIVE`, { method: 'POST', body: { expectedVersion, summaryNote } });
}

export async function reopenRelationalCityReview(id: string, reason: string, expectedVersion: number): Promise<void> {
  await apiRequest(`${workflowPath}/${encodeURIComponent(id)}/reopen?track=COLLECTIVE`, { method: 'POST', body: { reason, expectedVersion } });
}

export async function recordRelationalCommitteeDecision(id: string, outcome: RelationalCommitteeOutcome, decisionNote: string, expectedVersion: number): Promise<void> {
  await apiRequest(`${committeePath}/decision`, { method: 'POST', body: { track: 'COLLECTIVE', applicationId: id, outcome, decisionNote, expectedVersion } });
}

export async function reopenRelationalCommitteeDecision(id: string, reopenReason: string, expectedVersion: number): Promise<void> {
  await apiRequest(`${committeePath}/reopen`, { method: 'POST', body: { track: 'COLLECTIVE', applicationId: id, reopenReason, expectedVersion } });
}

export interface RelationalPublication {
  decisionNumber: string;
  decisionTitle: string;
  decisionDate: string;
  signedByName: string;
  signedByTitle: string;
}

export async function publishRelationalCommitteeDecision(id: string, seasonId: string, publication: RelationalPublication): Promise<void> {
  await apiRequest(`${committeePath}/publish-batch`, {
    method: 'POST', body: { ...publication, decisionDate: new Date(`${publication.decisionDate}T00:00:00+07:00`).toISOString(), seasonId, track: 'COLLECTIVE', applicationIds: [id] },
  });
}
