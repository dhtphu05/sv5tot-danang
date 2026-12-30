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

function requirementsOf(criterion: PortalRecord) {
  const grouped = records(criterion.groups).flatMap((group) => records(group.requirements));
  return grouped.length ? grouped : records(criterion.requirements);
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
      return {
        id: criterion.id,
        requirements: requirementsOf(criterion).map((requirement) => ({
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

function scalarFields(values: PortalRecord) {
  return Object.fromEntries(Object.entries(values).filter(([, value]) =>
    typeof value === 'string' || typeof value === 'number'
  ));
}

function declarationText(declaration: PortalRecord) {
  const metadata = asRecord(declaration.metadata);
  const text = scalarFields({
    value: declaration.value || declaration.title || declaration.description,
    detail: declaration.detail || declaration.description || declaration.authority,
    organizer: metadata?.organizer,
    duration: metadata?.duration,
  });
  const evidence = declaration.evidenceFiles ?? declaration.evidence;
  return !text.value && !text.detail && Array.isArray(evidence) && evidence.length
    ? { ...text, value: 'Đã kê khai minh chứng' } : text;
}

// Keep the bulk export separate from the cached queue and from all attachment data.
export function projectIndividualCityExportRow(
  row: PortalRecord, application: PortalRecord, savedProfile?: PortalRecord | null
) {
  const student = asRecord(application.student);
  const identity = asRecord(row.student);
  const snapshot = asRecord(application.applicantProfileSnapshot) ?? asRecord(row.applicantProfileSnapshot);
  const field = (key: string) => savedProfile?.[key] || snapshot?.[key];
  return {
    applicationId: row.applicationId,
    ...scalarFields({ schoolReviewUnitName: application.schoolReviewUnitName || row.schoolReviewUnitName }),
    cityReviewReadOnly: row.cityReviewReadOnly === true,
    criteriaReview: records(row.criteriaReview)
      .map(({ criterionId, status, conclusion, noteSummary }) => scalarFields({ criterionId, status, conclusion, noteSummary })),
    profile: scalarFields({
      fullName: field('fullName') || student?.fullName || identity?.fullName,
      studentCode: student?.studentId || student?.studentCode || field('studentCode') || identity?.studentCode,
      gender: field('gender'),
      dateOfBirth: field('dateOfBirth'),
      ethnicity: field('ethnicity'),
      homeProvince: field('homeProvince'),
      institutionName: field('institutionName') || application.trainingInstitutionName ||
        student?.university || asRecord(row.institution)?.officialName,
      facultyName: field('facultyName') || field('faculty') || student?.faculty,
      className: field('className') || student?.class,
      academicYearNumber: field('academicYearNumber') || undefined,
      educationLevel: field('educationLevel'),
      unionPosition: field('unionPosition'),
      politicalStatus: field('politicalStatus'),
      phoneNumber: field('phoneNumber'),
      email: field('email') || student?.email || identity?.email,
    }),
    criteria: records(application.criteria ?? row.criteria).map(criterion => ({
      ...scalarFields({ id: criterion.id }),
      requirements: requirementsOf(criterion).map(requirement => ({
        ...scalarFields({ id: requirement.id, code: requirement.code }),
        declarations: records(requirement.declarations).map(declarationText),
      })),
    })),
    otherAchievements: records(application.otherAchievements).map(declarationText),
  };
}
