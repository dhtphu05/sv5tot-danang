import type { SchoolForwardingTrack } from '../schoolReviews/schoolForwardingBatch.types';
import type { SchoolCityTarget } from '../schoolCityExplanations/targets';
import type { OcrEvidenceExtraction } from '../copilot/openaiOcr.service';
import type { PreliminaryStatusCode } from '../copilot/criteriaEvaluation.service';

export type AiFile = {
  criterionCode: string;
  category?: string;
  officerTerms?: {
    position: string;
    unitType: string;
    startMonthYear: string;
    endMonthYear: string;
    isCurrent: boolean;
  }[];
  evidenceId: string;
  fileName: string;
  fingerprint: string;
  requirementId?: string | null;
  declarationId?: string | null;
  declaredValue?: string;
  declaredDetail?: string;
  requirementTitle?: string;
  criterionName?: string;
  studentFullName?: string;
  studentCode?: string;
  schoolName?: string;
};
export type AiDossier = {
  track: SchoolForwardingTrack;
  applicationId: string;
  seasonId: string;
  unitId: string;
  batchId: string;
  submittedRevision: number;
  files: AiFile[];
  target: SchoolCityTarget;
};
export type AiInput = AiFile & { mimeType: string; fileUrl?: string; fileBase64?: string };
export type AiResult = { ocr: OcrEvidenceExtraction; preliminaryStatus: PreliminaryStatusCode; summary: string };
