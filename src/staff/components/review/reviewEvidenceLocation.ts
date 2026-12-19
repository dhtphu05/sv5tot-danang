import {
  buildOtherAchievementsCriterion,
  type ApplicationDeclaration,
  type ApplicationEvidence,
  type ApplicationRequirement,
  type StudentApplicationData,
} from '../../../demo/fixtures/studentApplication';
import type { SelectedReviewScope } from '../../reviewTypes';
import type { ExplanationEvidence } from '../school/schoolCityExplanationApi';

export type IndividualEvidenceLocation = {
  evidence: ApplicationEvidence;
  evidenceList: ApplicationEvidence[];
  scope: SelectedReviewScope;
  requirementTitle: string;
  declaration: ApplicationDeclaration;
  requirement: ApplicationRequirement;
};

export function locateIndividualEvidence(
  app: Pick<StudentApplicationData, 'criteria' | 'otherAchievements'>,
  target: ApplicationEvidence | ExplanationEvidence,
  source?: ApplicationRequirement,
): IndividualEvidenceLocation | undefined {
  // Use the exact objects rendered by the dossier when a file is reused across declarations.
  const requirements = source ? [source] : [
    ...app.criteria.flatMap((criterion) => criterion.groups?.length
      ? criterion.groups.flatMap((group) => group.requirements)
      : criterion.requirements || []),
    ...buildOtherAchievementsCriterion(app.otherAchievements).requirements,
  ];
  const focus = 'criterionCode' in target ? target : null;
  const id = 'criterionCode' in target ? target.evidenceId : target.id;
  const candidates = requirements.flatMap((req) => {
    if (focus && (req.id !== focus.requirementId || req.criterionId.toUpperCase() !== focus.criterionCode)) return [];
    return req.declarations.flatMap((declaration) => {
      if (focus && declaration.id !== focus.declarationId) return [];
      return (declaration.evidenceFiles || []).filter((file) => file.id === id)
        .map((evidence) => ({ req, declaration, evidence }));
    });
  });
  const found = candidates.length === 1 ? candidates[0] : candidates.find((entry) => entry.evidence === target);
  if (!found) return;
  const { req, declaration, evidence } = found;
  return {
    evidence,
    evidenceList: req.declarations.flatMap((entry) => entry.evidenceFiles || []),
    scope: { criterionId: req.criterionId, requirementId: req.id, declarationId: declaration.id, evidenceId: evidence.id },
    requirement: req,
    requirementTitle: req.title,
    declaration,
  };
}

export function locateProgramEvidence<Code extends string, File extends { id: string }>(
  sections: { id: Code; evidence: File[] }[],
  target: ExplanationEvidence,
) {
  const section = sections.find((entry) => entry.id === target.criterionCode);
  const file = section?.evidence.find((entry) => entry.id === target.evidenceId);
  return section && file ? { code: section.id, file } : undefined;
}
