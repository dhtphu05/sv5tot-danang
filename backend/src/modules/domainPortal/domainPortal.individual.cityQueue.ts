type PortalRecord = Record<string, unknown>;

function asRecord(value: unknown): PortalRecord | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as PortalRecord
    : undefined;
}

function records(value: unknown): PortalRecord[] {
  return Array.isArray(value)
    ? value.map(asRecord).filter((record): record is PortalRecord => record !== undefined)
    : [];
}

export function projectIndividualCityQueueRow(row: PortalRecord, studentApplication?: PortalRecord) {
  const {
    workspaceState: _workspaceState,
    studentApplication: _embeddedApplication,
    criteria: legacyCriteria,
    schoolReviewSummary,
    ...summary
  } = row;
  const schoolReview = asRecord(schoolReviewSummary);
  const decisionDocument = asRecord(schoolReview?.decisionDocumentMetadata);
  const { fileUrl: _fileUrl, ...decisionMetadata } = decisionDocument ?? {};
  const criteria = studentApplication?.criteria ?? legacyCriteria;
  return {
    ...summary,
    schoolReviewSummary: schoolReview && decisionDocument
      ? { ...schoolReview, decisionDocumentMetadata: decisionMetadata }
      : schoolReviewSummary,
    cityQueueCriteria: Array.isArray(criteria) ? records(criteria).map((criterion) => {
      const groupedRequirements = records(criterion.groups).flatMap((group) => records(group.requirements));
      const requirements = groupedRequirements.length > 0 ? groupedRequirements : records(criterion.requirements);
      return {
        id: criterion.id,
        requirements: requirements.map((requirement) => ({
          id: requirement.id,
          code: requirement.code,
          declarations: records(requirement.declarations).map((declaration) => ({
            id: declaration.id,
            value: declaration.value,
            detail: declaration.detail,
            metadata: declaration.metadata,
            evidenceFiles: records(declaration.evidenceFiles ?? declaration.evidence).map((evidence) => ({
              id: evidence.id,
              name: evidence.name,
              fileName: evidence.fileName,
              status: evidence.status,
            })),
          })),
        })),
      };
    }) : undefined,
  };
}
