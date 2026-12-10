import { isDeepStrictEqual } from 'node:util';
import { ApiError } from '../../shared/errors/apiError';
import type { CollectiveApplicationDetailDto, CollectiveMemberRosterEntryDto } from '../collectiveApplications/collectiveApplication.types';
import type { PortalProgramApplication } from '../domainPortal/programSchoolReview.store';
import type { RevisionActor, RevisionApplication } from './revisionTypes';

function dateOnly(value?: Date | string | null): string {
  const date = value ? new Date(value) : null;
  return date && Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : '';
}

function submittedDate(value?: string): string | null {
  if (!value) return null;
  const vietnamese = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value);
  const iso = vietnamese
    ? `${vietnamese[3]}-${vietnamese[2].padStart(2, '0')}-${vietnamese[1].padStart(2, '0')}`
    : value;
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime()) || (/^\d{4}-\d{2}-\d{2}$/.test(iso) && dateOnly(date) !== iso)) {
    throw ApiError.badRequest('Ngày trong kê khai tập thể không hợp lệ.', 'INVALID_PROGRAM_REVISION');
  }
  return date.toISOString();
}

export function projectRelationalCollective(
  detail: CollectiveApplicationDetailDto,
  actor: Pick<RevisionActor, 'email' | 'name'>
): PortalProgramApplication {
  const { application: app, requirements, memberRosterPreview, preparerAuthorization } = detail;
  const records = new Map(requirements.map((record) => [record.requirementCode, record]));
  const tt01 = records.get('TT01');
  const tt02 = records.get('TT02');
  const tt03 = records.get('TT03');
  const tt04 = records.get('TT04');
  const files = (record?: typeof tt01) => (record?.evidenceLinks ?? []).map((link) => ({
    id: link.evidenceObjectId,
    name: link.fileName,
    fileType: link.fileName.split('.').at(-1)?.toLowerCase() ?? 'pdf',
    size: `${Math.max(1, Math.round(link.fileSize / 1024))} KB`,
    uploadedAt: dateOnly(record?.updatedAt),
    status: 'has_evidence',
  }));
  const projectMember = (member: CollectiveMemberRosterEntryDto) => ({
    id: member.id, studentCode: member.studentCode, fullName: member.fullName,
    ...(member.className ? { className: member.className } : {}),
    isParticipatingMovement: member.isParticipatingMovement,
    isSchoolSv5tRecognized: member.isSchoolSv5tRecognized,
    ...(member.recognitionDecisionNumber ? { recognitionDecisionNumber: member.recognitionDecisionNumber } : {}),
    dataOrigin: member.dataOrigin,
    ...(member.notes ? { notes: member.notes } : {}),
  });
  const members = memberRosterPreview.data.map(projectMember);
  const review = app.schoolReview ?? undefined;
  return {
    id: app.id, applicationCode: app.applicationCode, applicationType: 'COLLECTIVE', relationalProjection: true,
    collectiveId: app.collectiveUnitId, collectiveName: app.collectiveNameSnapshot,
    collectiveType: app.collectiveTypeSnapshot === 'CLUB_TEAM_GROUP' ? 'club_team_group' : app.collectiveTypeSnapshot,
    institutionId: app.institutionId, institutionName: app.institutionName ?? '',
    schoolReviewUnitId: app.schoolReviewUnitId, schoolReviewUnitName: app.schoolReviewUnitName ?? '',
    academicYear: app.academicYear, facultyName: '', contactPhone: preparerAuthorization.contactPhone ?? '',
    preparedByUserId: app.preparerUserId, preparedByUserEmail: actor.email, preparedByUserName: app.preparerName ?? actor.name,
    status: app.workflowStatus.startsWith('FINALIZED_') ? 'finalized' : app.workflowStatus.toLowerCase(),
    createdAt: app.createdAt, updatedAt: app.updatedAt, submittedAt: review?.submittedAt,
    schoolReview: review, submittedRevision: review?.submittedRevision ?? 1, lastResubmittedAt: review?.lastResubmittedAt,
    ...(review?.lastUnitAmendment ? { lastUnitAmendment: review.lastUnitAmendment } : {}),
    tt01: {
      isRecognizedSchoolLevel: app.tt01IsSchoolRecognized,
      recognitionStatus: tt01?.tt01RecognitionStatus?.toLowerCase(),
      recognizedCollectiveName: tt01?.tt01RecognizedCollectiveName ?? '', recognizedAcademicYear: tt01?.tt01RecognizedAcademicYear ?? '',
      issuingUnitName: tt01?.tt01IssuingUnitName ?? '', decisionNumber: tt01?.tt01DecisionNumber ?? '',
      decisionDate: dateOnly(tt01?.tt01DecisionDate), referenceNotes: tt01?.applicantNotes ?? '',
      evidenceFiles: files(tt01),
    },
    tt02: {
      totalMembers: app.totalMembers, participatingCount: app.participatingMembers,
      censusDate: dateOnly(tt02?.tt02CensusDate), notes: tt02?.applicantNotes ?? '',
      structuredMembers: members, evidenceFiles: files(tt02),
    },
    tt03: {
      recognizedCount: app.recognizedMembers, recognizedAcademicYear: tt03?.tt03RecognizedAcademicYear ?? '',
      issuingInstitutionName: tt03?.tt03IssuingInstitutionName ?? '', recognitionSource: tt03?.tt03RecognitionSource ?? '',
      notes: tt03?.applicantNotes ?? '',
      structuredRecognizedMembers: members.filter((member) => member.isSchoolSv5tRecognized), evidenceFiles: files(tt03),
    },
    tt04: {
      violationStatus: app.tt04ViolationStatus.toLowerCase(), noViolationsConfirmed: tt04?.tt04NoViolationsConfirmed ?? false,
      confirmingUnitName: tt04?.tt04ConfirmingUnitName ?? '', confirmationDate: dateOnly(tt04?.tt04ConfirmationDate),
      confirmationDocNumber: tt04?.tt04ConfirmationDocNumber ?? '', scopeYear: tt04?.tt04ScopeYear ?? '',
      notes: tt04?.applicantNotes ?? '', evidenceFiles: files(tt04),
    },
    correctionHistory: [], auditHistory: [], cityRequirementReviews: {}, cityEvidenceReviews: {}, supplementRequests: [],
  };
}

function mapRequirements(candidate: RevisionApplication): RevisionApplication[] {
  const { tt01, tt02, tt03, tt04 } = candidate;
  const sectionEvidence = (section: RevisionApplication) => ({
    evidenceLinks: section.evidenceFiles?.map((file: RevisionApplication) => ({ evidenceObjectId: file.id })),
  });
  return [
      {
        requirementCode: 'TT01', ...sectionEvidence(tt01),
        tt01RecognitionStatus: tt01.recognitionStatus?.toUpperCase() || (tt01.isRecognizedSchoolLevel ? 'RECOGNIZED' : undefined),
        tt01RecognizedCollectiveName: tt01.recognizedCollectiveName || undefined,
        tt01RecognizedAcademicYear: tt01.recognizedAcademicYear || undefined,
        tt01IssuingUnitName: tt01.issuingUnitName || undefined, tt01DecisionNumber: tt01.decisionNumber || undefined,
        tt01DecisionDate: submittedDate(tt01.decisionDate),
        applicantNotes: tt01.referenceNotes,
      },
      {
        requirementCode: 'TT02', ...sectionEvidence(tt02),
        tt02CensusDate: submittedDate(tt02.censusDate),
        applicantNotes: tt02.notes,
      },
      {
        requirementCode: 'TT03', ...sectionEvidence(tt03),
        tt03RecognizedAcademicYear: tt03.recognizedAcademicYear || undefined,
        tt03IssuingInstitutionName: tt03.issuingInstitutionName || undefined, tt03RecognitionSource: tt03.recognitionSource,
        applicantNotes: tt03.notes,
      },
      {
        requirementCode: 'TT04', ...sectionEvidence(tt04),
        tt04ViolationStatus: tt04.violationStatus?.toUpperCase(),
        tt04NoViolationsConfirmed: tt04.noViolationsConfirmed, tt04ConfirmingUnitName: tt04.confirmingUnitName || undefined,
        tt04ConfirmationDate: submittedDate(tt04.confirmationDate),
        tt04ConfirmationDocNumber: tt04.confirmationDocNumber, tt04ScopeYear: tt04.scopeYear || undefined,
        applicantNotes: tt04.notes,
      },
  ];
}

export function mapCollectiveSectionsToRelational(
  candidate: RevisionApplication,
  baseline: RevisionApplication
): RevisionApplication {
  const { tt02, tt03 } = candidate;
  const members = new Map<string, RevisionApplication>();
  for (const member of tt02.structuredMembers ?? []) members.set(member.studentCode, member);
  for (const member of tt03.structuredRecognizedMembers ?? []) members.set(member.studentCode, {
    ...member, ...members.get(member.studentCode), isSchoolSv5tRecognized: true,
  });
  const previousRecognizedMembers = new Set((baseline.tt03.structuredRecognizedMembers ?? [])
    .map((member: RevisionApplication) => member.studentCode));
  const nextRecognizedMembers = new Set((tt03.structuredRecognizedMembers ?? [])
    .map((member: RevisionApplication) => member.studentCode));
  for (const [studentCode, member] of members) {
    if (previousRecognizedMembers.has(studentCode) && !nextRecognizedMembers.has(studentCode)) {
      members.set(studentCode, { ...member, isSchoolSv5tRecognized: false });
    }
  }
  const before = mapRequirements(baseline);
  const requirements = mapRequirements(candidate).map((record, index) => ({
    requirementCode: record.requirementCode,
    ...Object.fromEntries(Object.entries(record).filter(([key, value]) => !isDeepStrictEqual(value, before[index][key]))),
  }));
  return {
    application: {
      totalMembers: tt02.totalMembers, participatingMembers: tt02.participatingCount,
      recognizedMembers: tt03.recognizedCount, collectiveNameSnapshot: candidate.collectiveName,
    },
    memberRosterPreview: { data: [...members.values()] },
    requirements,
  };
}
