import { createHash } from 'node:crypto';
import { ApiError } from '../../shared/errors/apiError';
import type { RevisionTx } from '../applicationRevisions/revisionTypes';
import { EXT_TO_MIME } from '../domainPortal/evidenceMime';
import {
  locateExplanationEvidence, portalStorageVersions, programSection, relationalStorageVersion,
} from '../schoolCityExplanations/evidenceLocator';
import { readLocatedExplanationEvidence } from '../schoolCityExplanations/evidencePreview';
import { explanationCriteria } from '../schoolCityExplanations/policy';
import {
  findSchoolCityTargets, indexSchoolCityTargets, objectValue, type SchoolCityTarget,
} from '../schoolCityExplanations/targets';
import type { SchoolForwardingTrack } from '../schoolReviews/schoolForwardingBatch.types';
import type { AiDossier, AiFile, AiInput } from './types';

type Row = Record<string, unknown>;
type Candidate = Omit<AiFile, 'fingerprint'> & { storageVersion?: string };
type Context = Omit<Candidate, 'fileName' | 'evidenceId' | 'storageVersion'>;

const rows = (value: unknown): Row[] => Array.isArray(value) ? value.map(objectValue) : [];
const text = (...values: unknown[]) => values.find((v): v is string => typeof v === 'string' && Boolean(v.trim()));
const details = (...values: unknown[]) => values.filter(v => text(v)).join(' · ').slice(0, 2000) || undefined;

function attachments(context: Context, declaration: Row): Candidate[] {
  return rows(declaration.evidenceFiles ?? declaration.evidence).flatMap(file => {
    const evidenceId = text(file.id), fileName = text(file.name, file.fileName, file.title);
    if (!evidenceId || !fileName) return [];
    const declaredDetail = context.criterionCode.startsWith('WB')
      ? details(file.evidenceCategory, file.customCategoryLabel, file.documentReference, file.academicYear, file.notes,
        context.declaredDetail)
      : context.declaredDetail;
    return [{ ...context, declaredDetail, evidenceId, fileName }];
  });
}

function individualFiles(app: Row): Candidate[] {
  const result: Candidate[] = [];
  const criteria = [...rows(app.criteria), {
    id: 'OTHER_ACHIEVEMENTS', name: 'Thành tích khác', groups: [],
    requirements: [{ id: 'other-achievements-general', declarations: app.otherAchievements }],
  }];
  for (const criterion of criteria) {
    const criterionCode = text(criterion.id)?.toUpperCase();
    if (!criterionCode || !explanationCriteria.INDIVIDUAL.includes(criterionCode)) continue;
    const requirements = [
      ...rows(criterion.groups).flatMap(group => rows(group.requirements)), ...rows(criterion.requirements),
    ];
    // Match the locator's first (grouped) copy when a flat projection is also present.
    const visited = new Set<string>();
    for (const requirement of requirements) {
      const requirementId = text(requirement.id);
      if (!requirementId || visited.has(requirementId)) continue;
      visited.add(requirementId);
      for (const item of rows(requirement.declarations)) {
        const declarationId = text(item.id);
        if (!declarationId) continue;
        result.push(...attachments({
          criterionCode, criterionName: text(criterion.name), requirementId, declarationId,
          requirementTitle: text(requirement.title), declaredValue: text(item.value, item.title),
          declaredDetail: text(item.detail, item.description),
        }, item));
      }
    }
  }
  return result;
}

function programContext(criterionCode: string, section: Row, counts: Row): Context {
  // Select only the fields used for local comparison and versioning.
  const count = (name: string, value: unknown) => typeof value === 'number' || text(value) ? `${name} ${value}` : undefined;
  const total = count('Tổng số', counts.totalMembers);
  const values: Record<string, unknown[]> = {
    TT01: [section.decisionNumber, section.decisionDate, section.recognizedAcademicYear, section.issuingUnitName],
    TT02: [count('Tham gia', section.participatingCount), total, section.censusDate],
    TT03: [count('Đạt SV5T', section.recognizedCount), total, section.recognizedAcademicYear, section.issuingInstitutionName],
    TT04: [section.violationStatus, section.confirmationDocNumber, section.confirmationDate, section.confirmingUnitName],
    WB01: [section.nominatingDocumentNumber, section.nominatingUnitName, section.nominatingDate],
    WB02: [section.reportTitle, section.implementationPeriod, section.nomineeCurrentRole],
    WB03: [section.awardOrRecognitionSummary, section.highestAwardLevel, section.decisionNumbersAndDates],
  };
  const value = values[criterionCode].filter(v => typeof v === 'number' || text(v)).join(' · ');
  return {
    criterionCode, requirementId: null, declarationId: null,
    declaredValue: value || text(section.value, section.title),
    officerTerms: criterionCode === 'WB02' ? rows(section.officerTerms).map(term => ({
      position: text(term.position) ?? '', unitType: text(term.unitType) ?? '',
      startMonthYear: text(term.startMonthYear) ?? '', endMonthYear: text(term.endMonthYear) ?? '',
      isCurrent: Boolean(term.isCurrent),
    })) : undefined,
    declaredDetail: criterionCode === 'WB02' ? details(
      ...rows(section.annualAchievements).slice(0, 10).map(item =>
        details(item.academicYear, item.roleOrPosition, item.achievementSummary, item.awardLevel, item.documentReference)),
      section.impactAndResults,
    ) : text(section.notes, section.referenceNotes, section.endorsementSummary),
  };
}

function portalFiles(track: SchoolForwardingTrack, app: Row): Candidate[] {
  if (track === 'INDIVIDUAL') return individualFiles(app);
  const counts = programSection(app, { criterionCode: 'TT02' });
  return explanationCriteria[track].flatMap(criterionCode => {
    const section = programSection(app, { criterionCode });
    return attachments(programContext(criterionCode, section, counts), section);
  });
}

const linkFields = {
  evidenceObjectId: true, unlinkedAt: true,
  evidenceObject: { select: {
    originalFileName: true, currentVersionNo: true, sha256Checksum: true, objectKey: true, bucketName: true,
    isFinalized: true, scanStatus: true, deletedAt: true, track: true, individualAppId: true, collectiveAppId: true,
  } },
};

function linkedFiles(target: SchoolCityTarget, context: Context, links: Row[]): Candidate[] {
  return links.flatMap(link => {
    const object = objectValue(link.evidenceObject);
    const appId = target.track === 'INDIVIDUAL' ? object.individualAppId : object.collectiveAppId;
    const evidenceId = text(link.evidenceObjectId), fileName = text(object.originalFileName);
    if (link.unlinkedAt || object.deletedAt || !object.isFinalized || object.scanStatus !== 'CLEAN' ||
        object.track !== target.track || (appId !== target.source.id && appId !== target.source.code) ||
        !evidenceId || !fileName) return [];
    return [{ ...context, evidenceId, fileName, storageVersion: relationalStorageVersion(object) }];
  });
}

async function relationalFiles(tx: RevisionTx, target: SchoolCityTarget, evidenceObjectId?: string): Promise<Candidate[]> {
  const { track, source } = target;
  const evidenceLinks = { select: linkFields, where: evidenceObjectId ? { evidenceObjectId } : undefined };
  if (track === 'COLLECTIVE') {
    const requirements: Row[] = await tx.collectiveRequirementRecord.findMany({
      where: { collectiveApplicationId: source.id, requirementCode: { in: explanationCriteria.COLLECTIVE } },
      select: {
        requirementCode: true, applicantNotes: true, tt01DecisionNumber: true, tt01RecognizedAcademicYear: true,
        tt01IssuingUnitName: true, tt03RecognizedAcademicYear: true, tt03IssuingInstitutionName: true,
        tt04ConfirmationDocNumber: true, tt04ViolationStatus: true, tt04ConfirmingUnitName: true,
        application: { select: { participatingMembers: true, recognizedMembers: true, totalMembers: true } }, evidenceLinks,
      },
    });
    return requirements.flatMap(item => {
      const app = objectValue(item.application);
      const context = programContext(String(item.requirementCode), {
        decisionNumber: item.tt01DecisionNumber, issuingUnitName: item.tt01IssuingUnitName,
        recognizedAcademicYear: item.tt01RecognizedAcademicYear ?? item.tt03RecognizedAcademicYear,
        participatingCount: app.participatingMembers, recognizedCount: app.recognizedMembers,
        issuingInstitutionName: item.tt03IssuingInstitutionName, violationStatus: item.tt04ViolationStatus,
        confirmationDocNumber: item.tt04ConfirmationDocNumber, confirmingUnitName: item.tt04ConfirmingUnitName,
        notes: item.applicantNotes,
      }, app);
      return linkedFiles(target, context, rows(item.evidenceLinks));
    });
  }
  const items: Row[] = await tx.individualDeclarationItem.findMany({
    where: { individualApplicationId: source.id, criterionCode: { in: explanationCriteria.INDIVIDUAL } },
    select: { id: true, criterionCode: true, requirementCode: true, title: true, applicantNote: true,
      structuredAttributes: true, evidenceLinks },
  });
  return items.flatMap(item => {
    const attrs = objectValue(item.structuredAttributes), links = rows(item.evidenceLinks);
    const context = {
      criterionCode: String(item.criterionCode), requirementId: String(item.requirementCode),
      declarationId: text(attrs.originalDeclarationId, item.id),
      declaredValue: text(attrs.value, item.title), declaredDetail: text(attrs.detail, item.applicantNote),
    };
    const ids = new Set(links.map(link => link.evidenceObjectId));
    const snapshots = source.hasPortal ? attachments(context, attrs).filter(f => !ids.has(f.evidenceId)) : [];
    return [...linkedFiles(target, context, links), ...snapshots];
  });
}

function fingerprint(target: SchoolCityTarget, file: Omit<AiFile, 'fingerprint'>, storageVersion?: string) {
  // Independent of forwarding and revision numbers. A reused file can have a different declaration.
  return createHash('sha256').update(JSON.stringify([
    target.track, target.season.id, target.applicationId, file.criterionCode, file.requirementId,
    file.declarationId, file.evidenceId, file.fileName, storageVersion, file.criterionName, file.requirementTitle,
    file.declaredValue, file.declaredDetail, file.studentFullName, file.studentCode, file.schoolName,
    ...(file.category ? [file.category] : []),
    ...(file.officerTerms ? [file.officerTerms] : []),
  ])).digest('hex');
}

export async function loadCityAiDossier(
  tx: RevisionTx, track: SchoolForwardingTrack, applicationId: string,
  options: { evidenceId?: string } = {},
): Promise<AiDossier | null> {
  const targets = await findSchoolCityTargets(tx, track, [applicationId], false, true);
  const target = indexSchoolCityTargets(targets).get(applicationId);
  if (!target?.isCityReview || !target.season.isActive) return null;
  const { source, season, unitId, batchId, submittedRevision } = target;
  const app = source.portal;
  if (app?.finalResult || app?.committeeSubmittedAt || app?.cityReviewCompletedAt) return null;
  if (track === 'INDIVIDUAL' && app && (
    ['draft', 'all_reviewed', 'recognized', 'not_recognized'].includes(String(app.status)) ||
    (app.reviewStage != null && app.reviewStage !== 'CITY') ||
    (app.applicationId != null && app.applicationId !== source.id && app.applicationId !== source.code)
  )) return null;
  const entries = app ? portalFiles(track, app) : await relationalFiles(tx, target, options.evidenceId);
  const candidates = options.evidenceId ? entries.filter(f => f.evidenceId === options.evidenceId) : entries;
  const versions = await portalStorageVersions(tx, target, candidates.filter(f => !f.storageVersion).map(f => f.evidenceId));
  const files = new Map<string, AiFile>();
  for (const { storageVersion, ...entry } of candidates) {
    const file = {
      ...entry, studentFullName: target.applicantLabel ?? undefined, studentCode: source.studentCode ?? undefined,
      category: track === 'WHITE_BIRD' ? text(app?.category) : undefined,
      schoolName: text(app?.trainingInstitutionName, app?.institutionName, objectValue(app?.student).university, target.unitName),
    };
    const key = fingerprint(target, file, storageVersion ?? versions.get(file.evidenceId));
    files.set(key, { ...file, fingerprint: key });
  }
  return { track, applicationId: target.applicationId, seasonId: season.id, unitId, batchId, submittedRevision,
    files: [...files.values()], target };
}

export async function openCityAiFile(tx: RevisionTx, dossier: AiDossier, requested: AiFile): Promise<AiInput> {
  const { target } = dossier;
  const file = dossier.files.find(f => f.fingerprint === requested.fingerprint && f.evidenceId === requested.evidenceId);
  const stale = () => ApiError.conflict('Minh chứng đã thay đổi.', 'CITY_AI_FILE_CHANGED');
  if (!target.isCityReview || !target.season.isActive || !file) throw stale();
  const located = await locateExplanationEvidence(tx, target, file);
  if (!located.storageVersion || located.evidenceName !== file.fileName ||
      fingerprint(target, file, located.storageVersion) !== file.fingerprint) throw stale();
  const extension = file.fileName.split('.').pop()?.toLowerCase() ?? '';
  if (!['jpg', 'jpeg', 'webp', 'png', 'pdf'].includes(extension)) {
    throw ApiError.badRequest('Định dạng minh chứng chưa hỗ trợ OCR.', 'CITY_AI_UNSUPPORTED_FILE');
  }
  const opened = await readLocatedExplanationEvidence(tx, target, located);
  const mimeType = EXT_TO_MIME[extension];
  if (opened.viewUrl?.startsWith('https://')) return { ...file, mimeType, fileUrl: opened.viewUrl };
  if (opened.base64Content) return { ...file, mimeType, fileBase64: opened.base64Content };
  throw ApiError.notFound('minh chứng');
}
