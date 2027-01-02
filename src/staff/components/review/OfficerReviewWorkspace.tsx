/**
 * 5TOT Đà Nẵng — Officer Review Workspace Coordinator (Simplified for SRW-4)
 * Cơ quan quản lý: Thành Đoàn - Hội Sinh viên Thành phố Đà Nẵng
 * Đơn vị tổ chức / vận hành nghiệp vụ: Hội Sinh viên Việt Nam Thành phố Đà Nẵng
 *
 * Implements SRW-4 Sections 4, 5, 6, 16:
 * - Direct inspection of the canonical Student dossier (SharedStudentDossier in review mode)
 * - Compact application header (student name, institution, season, status, review progress)
 * - Compact, accessible action section for authorized judgments
 * - Quiet, on-demand AI assistant ("AI hỗ trợ thẩm định", collapsed by default)
 * - Normal scoped supplementation without ResolutionCase creation or detours
 */

import React, { useState, useMemo, useCallback, useEffect, useRef } from 'react';
import { isIndividualAtCityForReview } from '../../individualCityEligibility';
import { CRITERIA, CRITERIA_LIST, CriterionDefinition } from '../../../tokens';
import {
  CRITERIA_DEFINITIONS,
  RequirementDefinition,
} from '../../../demo/fixtures/criteriaDefinitions';
import {
  StudentApplicationData,
  ApplicationDeclaration,
  ApplicationEvidence,
  ApplicationRequirement,
} from '../../../demo/fixtures/studentApplication';
import { StaffApplicationRecord, StaffUser } from '../../types';
import {
  ReviewStage,
  SchoolPreliminaryStatus,
} from '../../schoolReviewTypes';
import {
  ApplicationReviewWorkspaceState,
  OfficerDemoScenarioId,
  SelectedReviewScope,
} from '../../reviewTypes';
import { OFFICER_DEMO_SCENARIOS } from '../../fixtures/officerReviewFixtures';
import {
  canCompleteApplicationReview,
  canOfficerReviewApplication,
  evaluateCriterionAssessment,
  evaluateApplicationDossierReview,
  getActiveSupplementForScope,
  getCriterionReviewState,
  getDeclarationReviewState,
  getDeclarationsForRequirement,
  getRequirementReviewState,
  isItemReviewDone,
  isRequirementRequiredForReview,
} from '../../reviewSelectors';
import { ReviewApplicationHeader } from './ReviewApplicationHeader';
import { InlineRowReviewControls } from './InlineRowReviewControls';
import { EvidenceReviewViewer } from './EvidenceReviewViewer';
import {
  SupplementRequestFormModal,
  SupplementRequestFormPayload,
} from './SupplementRequestFormModal';
import { SharedStudentDossier } from '../../../components/dossier/SharedStudentDossier';
import { RequirementStatus } from '../../../tokens';
import {
  OfficerReviewGuardScreen,
  OfficerReviewTopBanners,
} from '../../../widgets/officer-review/OfficerReviewBannersAndGuards';
import { OfficerReviewInspectorHost } from '../../../widgets/officer-review/OfficerReviewInspectorHost';
import { OfficerReviewAuxiliaryModals } from './OfficerReviewAuxiliaryModals';
import { useOfficerReviewMutations } from './useOfficerReviewMutations';
import { ManualCriterionConclusionBar } from './criterion/ManualCriterionConclusionBar';
import { CommitteeSchoolDecisionPreviewModal } from '../../../widgets/committee-workspace/CommitteeSchoolDecisionPreviewModal';
import {
  AiDemoScenarioId,
  getAiDemoScenario,
  evaluateApplicationPreliminaryVerdict,
  VirtualAiReviewReport,
} from '../../../features/ai-review-copilot';
import {
  Check,
  X,
  AlertTriangle,
  Sparkles,
  CheckCircle2,
  RotateCcw,
} from 'lucide-react';
import { CityAiContext, useCityAiReview } from './CityAiReview';
import { CityAiPanel } from './CityAiPanel';
import { RecallReviewDialog } from './RecallReviewDialog';
import { buildReopenApplicationReviewMutation } from '../../../entities/review/officerReviewMutators';
import { isBackendMode } from '../../../shared/config/executionMode';
import { BackendApiError } from '../../../shared/api/httpClient';
import { UnitAmendmentEditor } from '../school/UnitAmendmentEditor';
import { UnitAmendmentHistory } from '../school/UnitAmendmentHistory';
import { EvidenceExplanationPanel } from '../school/EvidenceExplanationPanel';
import { ReviewExplanationNotice } from './ReviewExplanationNotice';
import { locateIndividualEvidence, type IndividualEvidenceLocation } from './reviewEvidenceLocation';
import { EXPLANATION_COMMITTEE_BLOCK, explanationBlocksCommittee, useSchoolCityExplanationDetail } from '../school/useSchoolCityExplanations';
import { OfficerReviewAiQuietSection } from '../../../widgets/officer-review/OfficerReviewAiQuietSection';
import {
  evaluateDeclarationQuickInsight,
  triggerEvidenceOcr,
  subscribeCopilotOcrUpdates,
} from '../../../shared/api/copilotApi';

export interface OfficerReviewWorkspaceProps {
  currentUser: StaffUser;
  applicationRecord: StaffApplicationRecord | null | undefined;
  studentApp: StudentApplicationData;
  workspaceState: ApplicationReviewWorkspaceState;
  activeOfficerScenarioId: OfficerDemoScenarioId;
  onSelectOfficerScenario: (scenarioId: OfficerDemoScenarioId) => void;
  onBackToQueue: () => void;
  reviewStage?: ReviewStage;
  schoolReviewUnitName?: string;
  onReloadSubmittedVersion?: () => Promise<void>;
  onMutateWorkspaceState: (
    updater: (
      prevWorkspace: ApplicationReviewWorkspaceState,
      prevStudentApp: StudentApplicationData
    ) => {
      nextWorkspace: ApplicationReviewWorkspaceState;
      nextStudentApp?: StudentApplicationData;
      nextStaffStatus?: StaffApplicationRecord['workflowStatus'];
      nextSchoolPreliminaryStatus?: SchoolPreliminaryStatus;
      nextAssignmentStatus?: 'not_started' | 'in_progress' | 'completed';
      nextOperationalNote?: string;
      studentSupplementCreated?: {
        id: string;
        criterionId: CriterionDefinition['id'];
        criterionName: string;
        criterionNumber: number;
        requirementId: string;
        requirementTitle: string;
        declarationId?: string;
        declarationTitle?: string;
        message: string;
        allowedActions: SupplementRequestFormPayload['allowedActions'];
        deadline: string;
      };
    },
    options?: { cityWrite: 'confirmed' | 'autosaveEvidenceNote'; recallReason?: string },
  ) => void | Promise<void>;
}

export const OfficerReviewWorkspace: React.FC<OfficerReviewWorkspaceProps> = ({
  currentUser,
  applicationRecord,
  studentApp,
  workspaceState,
  activeOfficerScenarioId,
  onBackToQueue,
  reviewStage,
  schoolReviewUnitName,
  onReloadSubmittedVersion,
  onMutateWorkspaceState,
}) => {
  const isSchoolUser =
    currentUser.primaryRole === 'SCHOOL_OFFICER' ||
    (Array.isArray(currentUser.roles) && currentUser.roles.includes('SCHOOL_OFFICER')) ||
    Boolean(
      currentUser.schoolReviewUnitId &&
        !['CITY_OFFICER', 'CITY_MANAGER', 'CITY_COMMITTEE', 'ADMIN'].includes(
          currentUser.primaryRole
        )
    );
  const effectiveStage: ReviewStage =
    reviewStage || (isSchoolUser ? 'SCHOOL' : 'CITY');
  const isSchoolStage = effectiveStage === 'SCHOOL' || isSchoolUser;
  const awaitingCityTransfer = currentUser.primaryRole === 'CITY_OFFICER' &&
    Boolean(applicationRecord && !isIndividualAtCityForReview(applicationRecord));
  const displayStage = awaitingCityTransfer ? 'SCHOOL' : effectiveStage;
  const showCityAi = !isSchoolStage && !awaitingCityTransfer;

  const effectiveStudentApp = useMemo(() => {
    if (!studentApp) return studentApp;
    const snap =
      studentApp.applicantProfileSnapshot ||
      (applicationRecord as any)?.applicantProfileSnapshot;
    const recordOtherAchievements = (applicationRecord as any)
      ?.studentApplication?.otherAchievements;
    const resolvedOtherAchievements =
      Array.isArray(studentApp.otherAchievements) &&
      (studentApp.submittedRevision || studentApp.otherAchievements.length > 0)
        ? studentApp.otherAchievements
        : Array.isArray(recordOtherAchievements) &&
          recordOtherAchievements.length > 0
        ? recordOtherAchievements
        : studentApp.otherAchievements;
    if (
      snap !== studentApp.applicantProfileSnapshot ||
      resolvedOtherAchievements !== studentApp.otherAchievements
    ) {
      return {
        ...studentApp,
        applicantProfileSnapshot: snap || studentApp.applicantProfileSnapshot,
        otherAchievements: resolvedOtherAchievements,
      };
    }
    return studentApp;
  }, [studentApp, applicationRecord]);

  const [activeCriterionId, setActiveCriterionId] =
    useState<CriterionDefinition['id']>('volunteer');
  const [submittedVersionStale, setSubmittedVersionStale] = useState(false);
  const mutationInProgress = useRef(false);
  const [selectedScope, setSelectedScope] = useState<SelectedReviewScope>({
    criterionId: 'volunteer',
    requirementId: 'volunteer-activities',
    declarationId: 'decl-vol-mhx',
  });

  useEffect(() => {
    const scenarioCfg = OFFICER_DEMO_SCENARIOS.find(
      (s) => s.id === activeOfficerScenarioId
    );
    if (scenarioCfg) {
      setActiveCriterionId(scenarioCfg.defaultCriterionId);
      setSelectedScope({
        criterionId: scenarioCfg.defaultCriterionId,
        requirementId: scenarioCfg.defaultRequirementId,
        declarationId: scenarioCfg.defaultDeclarationId,
      });
    }
  }, [activeOfficerScenarioId, applicationRecord?.applicationId]);

  const [searchQuery, setSearchQuery] = useState<string>('');
  const [inspectorMode, setInspectorMode] = useState<'review' | 'regulation' | 'copilot'>(
    'review'
  );
  const [isAiSummaryOpen, setIsAiSummaryOpen] = useState<boolean>(false);
  const [isAgentRailOpen, setIsAgentRailOpen] = useState<boolean>(false);
  const [isCompactInspectorOpen, setIsCompactInspectorOpen] =
    useState<boolean>(false);

  // Quiet On-demand AI Advisory State
  const [activeAiDemoScenarioId] =
    useState<AiDemoScenarioId>('insufficient_evidence');
  const [isVirtualAiReportOpen, setIsVirtualAiReportOpen] =
    useState<boolean>(false);
  const [virtualAiReportScope, setVirtualAiReportScope] = useState<{
    scope: 'application' | 'criterion' | 'declaration' | 'evidence';
    targetId?: string;
  }>({ scope: 'application' });

  const scenarioConfig = useMemo(
    () => getAiDemoScenario(activeAiDemoScenarioId),
    [activeAiDemoScenarioId]
  );

  const accessCheck = useMemo(
    () => canOfficerReviewApplication(currentUser, applicationRecord),
    [currentUser, applicationRecord]
  );

  const cityReviewId = showCityAi && accessCheck.allowed && currentUser.primaryRole === 'CITY_OFFICER'
    ? applicationRecord?.applicationId : undefined;
  const revision = effectiveStudentApp?.submittedRevision ?? applicationRecord?.submittedRevision;
  const cityAi = useCityAiReview('INDIVIDUAL', currentUser.id, cityReviewId, revision);
  const isRealBackend = isBackendMode();
  const showAiDemo = showCityAi && !isRealBackend;
  const [ocrTick, setOcrTick] = useState<number>(0);
  const [isReanalyzing, setIsReanalyzing] = useState<boolean>(false);

  useEffect(() => {
    return subscribeCopilotOcrUpdates(() => {
      setOcrTick((t) => t + 1);
    });
  }, []);

  useEffect(() => {
    if (isRealBackend || awaitingCityTransfer || !effectiveStudentApp?.criteria) return;
    let cancelled = false;
    const tasks: Promise<any>[] = [];
    for (const crit of effectiveStudentApp.criteria) {
      for (const req of crit.requirements || []) {
        for (const decl of req.declarations || []) {
          for (const ev of decl.evidenceFiles || []) {
            tasks.push(
              triggerEvidenceOcr(
                {
                  evidenceId: ev.id,
                  fileName: ev.name,
                  mimeType: ev.fileType,
                  fileUrl: ev.url,
                  studentFullName: applicationRecord?.student?.fullName,
                  studentCode: applicationRecord?.student?.studentCode,
                  schoolName: applicationRecord?.institution?.officialName,
                  criterionId: crit.id,
                  requirementTitle: req.title,
                  declaredValue: decl.value,
                },
                false
              )
            );
          }
        }
      }
    }
    if (tasks.length > 0 && !cancelled) {
      void Promise.allSettled(tasks);
    }
    return () => {
      cancelled = true;
    };
  }, [isRealBackend, awaitingCityTransfer, workspaceState.applicationId, effectiveStudentApp]);

  const applicationAiVerdict = useMemo(() => {
    // The server abstains on unsupported criteria. A simulated dossier score would misrepresent those gaps.
    if (!showAiDemo) return;
    return evaluateApplicationPreliminaryVerdict({
      applicationId: workspaceState.applicationId,
      studentApp: effectiveStudentApp,
      customFindings: scenarioConfig.findings,
      forcedVerdict: scenarioConfig.expectedVerdict,
      policySeason: '2025–2026',
    });
  }, [
    workspaceState.applicationId,
    effectiveStudentApp,
    scenarioConfig,
    showAiDemo,
    ocrTick,
  ]);

  const [evidenceViewerState, setEvidenceViewerState] = useState<IndividualEvidenceLocation>();
  const openEvidence = (file: ApplicationEvidence, source?: ApplicationRequirement) => {
    const location = locateIndividualEvidence(effectiveStudentApp, file, source);
    if (location) setEvidenceViewerState(location);
    else showToast('Không xác định được vị trí minh chứng. Vui lòng tải lại hồ sơ.');
  };

  const [supplementModalState, setSupplementModalState] = useState<{
    isOpen: boolean;
    scope: SelectedReviewScope;
    initialDraft?: string;
  }>({
    isOpen: false,
    scope: selectedScope,
  });

  const [recallOpen, setRecallOpen] = useState(false);
  const [isCompleteDialogOpen, setIsCompleteDialogOpen] =
    useState<boolean>(false);
  const [isHistoryDrawerOpen, setIsHistoryDrawerOpen] =
    useState<boolean>(false);
  const [isAppInfoModalOpen, setIsAppInfoModalOpen] = useState<boolean>(false);
  const [isSchoolHistoryOpen, setIsSchoolHistoryOpen] =
    useState<boolean>(false);
  const [toastFeedback, setToastFeedback] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToastFeedback(msg);
    window.setTimeout(() => setToastFeedback(null), 3200);
  }, []);

  const finalResult = applicationRecord?.finalResultSummary;
  const isCityFinal =
    studentApp?.reviewStage === 'COMPLETED' ||
    applicationRecord?.workflowStatus === 'ready_for_finalization' ||
    applicationRecord?.currentReviewStage === 'COMPLETED' ||
    Boolean(finalResult?.outcome || finalResult?.isPublished || finalResult?.decisionNumber ||
      finalResult?.publishedAt || finalResult?.decidedAt) ||
    applicationRecord?.workflowStatus === 'finalized_recognized' ||
    applicationRecord?.workflowStatus === 'finalized_not_recognized';

  const isSchoolForwarded =
    applicationRecord?.schoolPreliminaryStatus === 'forwarded_to_city' ||
    Boolean(applicationRecord?.schoolReviewSummary?.isForwardedToCity);

  const explanations = useSchoolCityExplanationDetail(
    'INDIVIDUAL', `${currentUser.id}:${currentUser.primaryRole}`,
    cityReviewId, revision,
  );
  const legacySupplementsLocked = explanations.loading || Boolean(explanations.error || explanations.capabilities?.legacySupplementsLocked);
  const committeeBlocked = explanationBlocksCommittee(explanations);
  const explanationWrites = explanations.writes;

  const canReopenSchool = Boolean(isSchoolStage && applicationRecord &&
    currentUser.primaryRole === 'SCHOOL_OFFICER' && !isSchoolForwarded &&
    accessCheck.reason !== 'cross_unit_forbidden');
  const pendingCity = !isSchoolStage && Boolean(applicationRecord && (
    ['review_completed', 'needs_committee_review', 'waiting_decision'].includes(applicationRecord.workflowStatus) ||
    applicationRecord.submittedToCommitteeAt || applicationRecord.committeeSummary?.submittedToCommitteeAt
  ));
  const canRecallCity = pendingCity && !submittedVersionStale && !awaitingCityTransfer &&
    currentUser.primaryRole === 'CITY_OFFICER' && isSchoolForwarded && !isCityFinal;
  const effectiveCanMutate = !submittedVersionStale && !awaitingCityTransfer &&
    (isSchoolStage || !(pendingCity || isCityFinal)) && (accessCheck.canMutate || canReopenSchool);
  const effectiveIsReadOnly = !effectiveCanMutate;
  const canReopen = isSchoolStage ? effectiveCanMutate : canRecallCity;

  const dossierReview = useMemo(
    () => evaluateApplicationDossierReview(workspaceState, effectiveStudentApp),
    [workspaceState, effectiveStudentApp]
  );

  const humanReviewSummary = useMemo(() => {
    if (dossierReview.concludedCriteriaCount === 0) {
      return displayStage === 'SCHOOL' ? 'Chưa xét sơ tuyển' : 'Chưa thẩm định';
    }
    const parts: string[] = [];
    if (dossierReview.passedCriteriaCount > 0)
      parts.push(`${dossierReview.passedCriteriaCount} Đạt`);
    if (dossierReview.failedCriteriaCount > 0)
      parts.push(`${dossierReview.failedCriteriaCount} Không đạt`);
    if (dossierReview.hasSupplementBlocker)
      parts.push('Chờ bổ sung');
    const unreviewed = 5 - dossierReview.concludedCriteriaCount;
    if (unreviewed > 0)
      parts.push(`${unreviewed} Chưa kết luận`);

    return parts.length > 0 ? parts.join(', ') : displayStage === 'SCHOOL' ? 'Chưa xét sơ tuyển' : 'Chưa thẩm định';
  }, [dossierReview, displayStage]);

  const unitRecheckCriteria = isSchoolStage ? applicationRecord?.unitAmendmentNeedsRecheck : undefined;
  const hasUnitRecheck = Boolean(unitRecheckCriteria?.length);
  const completionCheck = useMemo(() => {
    const check = canCompleteApplicationReview(workspaceState, effectiveStudentApp);
    if (committeeBlocked) return { ...check, allowed: false, blockerMessage: EXPLANATION_COMMITTEE_BLOCK };
    return hasUnitRecheck
      ? { ...check, allowed: false, blockerMessage: 'Cần xét lại các tiêu chí vừa bổ sung trước khi kết luận.' }
      : check;
  }, [workspaceState, effectiveStudentApp, hasUnitRecheck, committeeBlocked]);

  const selectedRequirementDef: RequirementDefinition =
    useMemo(() => {
      const critDef = CRITERIA_DEFINITIONS[selectedScope.criterionId];
      if (critDef) {
        for (const grp of critDef.groups) {
          const found = grp.requirements.find(
            (r) => r.id === selectedScope.requirementId
          );
          if (found) return found;
        }
      }
      return {
        id: selectedScope.requirementId,
        criterionId: selectedScope.criterionId,
        groupId: 'grp-default',
        ruleBadge: 'Yêu cầu',
        title: 'Yêu cầu tiêu chí',
        code: selectedScope.requirementId,
        description: '',
        regulationRef: '',
        minQuantity: 1,
        unit: 'hoạt động',
        evidenceGuidance: '',
        allowedEvidenceTypes: ['pdf'],
      };
    }, [selectedScope.criterionId, selectedScope.requirementId]);

  const selectedDeclaration: ApplicationDeclaration | undefined =
    useMemo(() => {
      const decls = getDeclarationsForRequirement(
        studentApp,
        selectedScope.criterionId,
        selectedScope.requirementId
      );
      return (
        decls.find((d) => d.id === selectedScope.declarationId) || decls[0]
      );
    }, [
      studentApp,
      selectedScope.criterionId,
      selectedScope.requirementId,
      selectedScope.declarationId,
    ]);

  const currentScopeStatus = useMemo(() => {
    if (selectedScope.declarationId) {
      return getDeclarationReviewState(
        workspaceState,
        selectedScope.requirementId,
        selectedScope.declarationId
      );
    }
    return getRequirementReviewState(
      workspaceState,
      selectedRequirementDef,
      getDeclarationsForRequirement(
        studentApp,
        selectedScope.criterionId,
        selectedScope.requirementId
      )
    );
  }, [
    workspaceState,
    selectedScope,
    selectedRequirementDef,
    studentApp,
  ]);

  const criteriaStatusOverrides = useMemo(() => {
    const overrides: Record<string, { label: string; variant?: RequirementStatus }> = {};
    for (const crit of CRITERIA_LIST) {
      const assessment = dossierReview.criteriaAssessments[crit.id];
      if (!assessment) continue;
      const effectiveVerdict =
        assessment.humanConclusion?.conclusion ||
        (workspaceState.criterionCompletedMap?.[crit.id]
          ? assessment.eligibilityResult === 'fail'
            ? 'fail'
            : 'pass'
          : undefined);

      if (assessment.reviewProgress === 'needs_supplement') {
        overrides[crit.id] = { label: 'Chờ bổ sung', variant: 'requires_supplement' };
      } else if (assessment.reviewProgress === 'supplement_returned') {
        overrides[crit.id] = { label: 'Đã nhận bổ sung', variant: 'requires_supplement' };
      } else if (effectiveVerdict) {
        if (effectiveVerdict === 'pass') {
          overrides[crit.id] = { label: 'Đạt', variant: 'review_completed' };
        } else {
          overrides[crit.id] = { label: 'Không đạt', variant: 'read_failed' };
        }
      } else if (assessment.reviewProgress === 'completed') {
        overrides[crit.id] = { label: 'Chờ kết luận', variant: 'reviewing' };
      } else if (assessment.reviewProgress === 'reviewing') {
        overrides[crit.id] = { label: 'Đang thẩm định', variant: 'reviewing' };
      } else {
        overrides[crit.id] = { label: 'Chưa xét', variant: 'undeclared' };
      }
    }
    return overrides;
  }, [dossierReview, workspaceState.criterionCompletedMap]);

  const handleSelectCriterion = useCallback(
    (critId: CriterionDefinition['id']) => {
      setActiveCriterionId(critId);
      const def = CRITERIA_DEFINITIONS[critId];
      if (def?.groups[0]?.requirements[0]) {
        const firstReq = def.groups[0].requirements[0];
        const decls = getDeclarationsForRequirement(
          studentApp,
          critId,
          firstReq.id
        );
        setSelectedScope({
          criterionId: critId,
          requirementId: firstReq.id,
          declarationId: decls[0]?.id,
        });
      }
    },
    [studentApp]
  );

  const handleJumpToScope = useCallback(
    (
      criterionId: CriterionDefinition['id'],
      requirementId: string,
      declarationId?: string
    ) => {
      setActiveCriterionId(criterionId);
      setSelectedScope({ criterionId, requirementId, declarationId });
      setIsCompactInspectorOpen(true);
    },
    []
  );

  const saveReviewMutation = useCallback(async (
    updater: Parameters<OfficerReviewWorkspaceProps['onMutateWorkspaceState']>[0],
    intent?: 'autosaveEvidenceNote',
  ) => {
    if (mutationInProgress.current || submittedVersionStale) return false;
    mutationInProgress.current = true;
    try {
      if ((!isSchoolStage && isBackendMode()) || explanations.capabilities?.enabled || explanations.error || explanations.loading) {
        // Notes are emitted per keystroke. Waiting on each one would discard the rest of the text.
        if (intent === 'autosaveEvidenceNote') await onMutateWorkspaceState(updater, { cityWrite: intent });
        else await explanationWrites.run(async () => onMutateWorkspaceState(updater, { cityWrite: 'confirmed' }));
      } else {
        await onMutateWorkspaceState(updater);
      }
      return true;
    } catch (error) {
      if (error instanceof BackendApiError && error.code === 'APPLICATION_REVISION_CONFLICT') {
        setSubmittedVersionStale(true);
      } else {
        showToast(error instanceof Error ? error.message : 'Không thể lưu thao tác xét duyệt.');
      }
      return false;
    } finally {
      mutationInProgress.current = false;
    }
  }, [isSchoolStage, explanations.capabilities?.enabled, explanations.error, explanations.loading, explanationWrites.run, onMutateWorkspaceState, showToast, submittedVersionStale]);

  const reloadSubmittedVersion = async () => {
    try {
      if (!onReloadSubmittedVersion) return;
      await onReloadSubmittedVersion();
      setSubmittedVersionStale(false);
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Không thể tải phiên bản hồ sơ mới nhất.');
    }
  };

  const {
    handleStartReview,
    handleUpdateScopeStatus,
    handleUpdateEvidenceStatus,
    handleSaveEvidenceNote,
    handleSaveInternalNote,
    handleSaveConsiderationReason,
    handleConfirmSendSupplement,
    handleContinueReviewAfterSupplement,
    handleConfirmCompleteApplicationReview,
    handleRecordCriterionConclusion,
    handleRevokeCriterionConclusion,
    handleReopenApplicationReview,
  } = useOfficerReviewMutations({
    currentUser,
    applicationRecord,
    studentApp,
    activeCriterionId: evidenceViewerState?.scope.criterionId ?? activeCriterionId,
    selectedScope: evidenceViewerState?.scope ?? selectedScope,
    effectiveCanMutate,
    effectiveStage,
    isSchoolStage,
    schoolReviewUnitName,
    isCompletionAllowed: completionCheck.allowed,
    onMutateWorkspaceState: saveReviewMutation,
    showToast,
  });

  if (!accessCheck.allowed || !applicationRecord) {
    return (
      <OfficerReviewGuardScreen
        mode="unauthorized"
        message={accessCheck.message}
        assignedOfficerName={applicationRecord?.assignment?.officerName}
        onBackToQueue={onBackToQueue}
      />
    );
  }

  const isApplicationCompleted = isSchoolStage || awaitingCityTransfer
    ? Boolean(workspaceState.completedAt) ||
      applicationRecord.schoolPreliminaryStatus === 'preliminary_completed' ||
      applicationRecord.schoolPreliminaryStatus === 'recommended_forwarding' ||
      applicationRecord.schoolPreliminaryStatus === 'not_recommended' ||
      applicationRecord.schoolPreliminaryStatus === 'forwarded_to_city'
    : pendingCity || isCityFinal;
  const hasUnitAmendment = Boolean(applicationRecord.lastUnitAmendment ||
    ('lastUnitAmendment' in studentApp && studentApp.lastUnitAmendment));
  const unitResolvedRequest = applicationRecord.supplementSummary?.latestRequest?.resolutionLabel === 'Đơn vị đã xử lý';

  return (
    <CityAiContext.Provider value={cityAi}>
    <div className="flex-1 min-w-0 bg-[#F4F7FA] p-4 lg:p-5 xl:p-6 max-w-[1720px] 2xl:max-w-[1840px] w-full mx-auto space-y-3.5">
      {recallOpen && canRecallCity && (
        <RecallReviewDialog
          onClose={() => setRecallOpen(false)}
          onConfirm={async reason => {
            await onMutateWorkspaceState(
              prev => buildReopenApplicationReviewMutation(prev, currentUser, false),
              { cityWrite: 'confirmed', recallReason: reason }
            );
            setRecallOpen(false);
            explanations.reload();
            showToast('Đã thu hồi hồ sơ. Bạn có thể xét lại từng tiêu chí.');
          }}
        />
      )}
      {awaitingCityTransfer ? (
        <div role="status" className="rounded-[6px] border border-[#DCE7EE] bg-white px-4 py-3 text-[13px] text-[#334E68]">
          <strong>Chờ Trường chuyển giao</strong> · Hồ sơ đang ở chế độ chỉ xem.
        </div>
      ) : <OfficerReviewTopBanners
        isSimulatedStaleState={submittedVersionStale}
        onReloadStaleState={reloadSubmittedVersion}
        isSchoolStage={isSchoolStage}
        applicationRecord={applicationRecord}
        onOpenSchoolHistory={() => setIsSchoolHistoryOpen(true)}
        hasStartedReview={workspaceState.hasStartedReview}
        onStartReview={handleStartReview}
      />}

      {/* COMPACT APPLICATION HEADER */}
      <ReviewApplicationHeader
        applicationRecord={applicationRecord}
        completedCriteriaCount={dossierReview.concludedCriteriaCount}
        canCompleteApplication={completionCheck.allowed}
        isApplicationCompleted={isApplicationCompleted}
        searchQuery={searchQuery}
        reviewProgressSummary={humanReviewSummary}
        onSearchChange={setSearchQuery}
        onBackToQueue={onBackToQueue}
        onOpenApplicationInfo={() => setIsAppInfoModalOpen(true)}
        onOpenHistory={() => setIsHistoryDrawerOpen(true)}
        onOpenCompleteDialog={() => setIsCompleteDialogOpen(true)}
        historyCount={workspaceState.historyEvents.length}
        onOpenAiSummary={showAiDemo ? () => setIsAiSummaryOpen(true) : undefined}
        onOpenAgentActivity={showAiDemo ? () => setIsAgentRailOpen(true) : undefined}
        isRightInspectorOpenOnCompact={isCompactInspectorOpen}
        onToggleRightInspectorOnCompact={() =>
          setIsCompactInspectorOpen((prev) => !prev)
        }
        hasStartedReview={workspaceState.hasStartedReview}
        onStartReview={effectiveCanMutate ? handleStartReview : undefined}
        reviewStage={displayStage}
        schoolReviewUnitName={awaitingCityTransfer
          ? applicationRecord.schoolReviewSummary?.schoolReviewUnitName || applicationRecord.schoolReviewUnitName
          : schoolReviewUnitName}
        isReadOnly={effectiveIsReadOnly}
      />

      <CityAiPanel review={cityAi} />
      <ReviewExplanationNotice key={applicationRecord.applicationId} detail={explanations} onInspect={(item) => {
        const location = locateIndividualEvidence(effectiveStudentApp, item);
        if (location) setEvidenceViewerState(location);
        return Boolean(location);
      }} />

      {isSchoolStage && currentUser.primaryRole === 'SCHOOL_OFFICER' && !awaitingCityTransfer && (
        <>
          {unitResolvedRequest && (
            <p className="rounded-lg border border-[#DCE7EE] bg-white px-3 py-2 text-[13px] text-[#08744F]">
              Yêu cầu bổ sung · Đơn vị đã xử lý
            </p>
          )}
          <UnitAmendmentEditor track="individual" applicationId={applicationRecord.applicationId}
            onSaved={async () => {
              await onReloadSubmittedVersion?.();
              setSubmittedVersionStale(false);
              showToast('Đã lưu bổ sung hồ sơ.');
            }} />
          <UnitAmendmentHistory track="individual" applicationId={applicationRecord.applicationId} hasHistory={hasUnitAmendment} />
        </>
      )}

      {/* HORIZONTAL CRITERION ANCHOR BAR (UX-S5.2) */}
      <div className="w-full bg-white rounded-[6px] p-2.5 px-3.5 border border-[#DFE5EC] flex flex-wrap items-center justify-between gap-2.5">
        {/* Anchors 1 to 5 */}
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="text-[11px] font-bold text-[#64748B] uppercase tracking-wider mr-1 hidden sm:inline">
            Tiêu chí:
          </span>
          {CRITERIA_LIST.map((crit, idx) => {
            const assessment = dossierReview.criteriaAssessments[crit.id];
            const progress = assessment?.reviewProgress || 'not_reviewed';
            const humanVerdict =
              assessment?.humanConclusion?.conclusion ||
              (workspaceState.criterionCompletedMap?.[crit.id]
                ? assessment?.eligibilityResult === 'fail'
                  ? 'fail'
                  : 'pass'
                : undefined);

            let badgeClasses = 'bg-[#F1F5F9] text-[#475569] border-[#CBD5E1]';
            let icon = null;
            let label = 'Chưa xét';

            if (unitRecheckCriteria?.includes(crit.id)) {
              badgeClasses = 'bg-[#FEF6EB] text-[#B45309] border-[#FADDB6]';
              icon = <AlertTriangle size={11.5} className="text-[#D97706]" />;
              label = 'Cần xét lại';
            } else if (progress === 'needs_supplement') {
              badgeClasses = 'bg-[#FEF6EB] text-[#B45309] border-[#FADDB6]';
              icon = <AlertTriangle size={11.5} className="text-[#D97706]" />;
              label = 'Chờ bổ sung';
            } else if (progress === 'supplement_returned') {
              badgeClasses = 'bg-[#FEF6EB] text-[#B45309] border-[#FADDB6]';
              icon = <AlertTriangle size={11.5} className="text-[#D97706]" />;
              label = 'Đã nhận BS';
            } else if (humanVerdict === 'pass') {
              badgeClasses = 'bg-[#ECFDF5] text-[#047857] border-[#A7F3D0]';
              icon = <Check size={11.5} className="text-[#10A37F] stroke-[2.5]" />;
              label = 'Đạt';
            } else if (humanVerdict === 'fail') {
              badgeClasses = 'bg-[#FEF2F2] text-[#B91C1C] border-[#FECACA]';
              icon = <X size={11.5} className="text-[#DC2626] stroke-[2.5]" />;
              label = 'Không đạt';
            } else if (progress === 'completed') {
              badgeClasses = 'bg-[#ECFDF5] text-[#047857] border-[#A7F3D0]';
              label = 'Chờ kết luận';
            } else if (progress === 'reviewing') {
              badgeClasses = 'bg-[#EFF6FF] text-[#007EE5] border-[#BFDBFE]';
              label = 'Đang xét';
            }

            return (
              <button
                key={crit.id}
                type="button"
                onClick={() => {
                  setActiveCriterionId(crit.id);
                  const el = document.getElementById(`criterion-section-${crit.id}`);
                  if (el) {
                    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
                  }
                }}
                className="group inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[4px] text-[12px] font-medium bg-[#F8FAFC] hover:bg-[#F1F5F9] border border-[#DFE5EC] hover:border-[#94A3B8] text-[#1E293B] transition-colors cursor-pointer select-none"
              >
                <span className="font-bold text-[#64748B] group-hover:text-[#0F172A]">
                  {idx + 1}.
                </span>
                <span className="font-semibold">{crit.name}</span>
                <span
                  className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-[3px] text-[10.5px] font-bold border ${badgeClasses}`}
                >
                  {icon}
                  <span>{label}</span>
                </span>
              </button>
            );
          })}
        </div>

        {/* Quick Actions: Quiet AI (City Stage Only) & Complete Review */}
        <div className="flex items-center gap-2 ml-auto shrink-0">
          {showAiDemo && (
            <button
              type="button"
              onClick={() => {
                setVirtualAiReportScope({ scope: 'application' });
                setIsVirtualAiReportOpen(true);
              }}
              title="Mở báo cáo AI đối soát hồ sơ (theo yêu cầu)"
              className="h-[32px] px-2.5 rounded-[5px] bg-[#EFF6FF] hover:bg-[#DBEAFE] text-[#0066CC] font-semibold text-[12px] inline-flex items-center gap-1.5 transition-colors border border-[#BFDBFE] cursor-pointer"
            >
              <Sparkles size={13} className="text-[#007EE5]" />
              <span>AI hỗ trợ</span>
            </button>
          )}

          {isApplicationCompleted ? (
            <div className="flex items-center gap-2">
              <span className="h-[32px] px-3 rounded-[5px] bg-[#ECFDF5] text-[#047857] border border-[#A7F3D0] font-bold text-[12px] inline-flex items-center gap-1.5">
                <CheckCircle2 size={13.5} />
                <span>{displayStage === 'SCHOOL' ? 'Đã hoàn tất xét sơ tuyển' : 'Đã hoàn tất thẩm định'}</span>
              </span>
              {canReopen && (
                <button
                  type="button"
                  onClick={isSchoolStage ? handleReopenApplicationReview : () => setRecallOpen(true)}
                  title="Hoàn tác chốt kết quả để mở lại xét duyệt hồ sơ này"
                  className="h-[32px] px-2.5 rounded-[5px] bg-white hover:bg-[#FFFBEB] text-[#B45309] border border-[#FADDB6] hover:border-[#F59E0B] font-bold text-[12px] inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <RotateCcw size={12.5} />
                  <span>Hoàn tác / Xét lại</span>
                </button>
              )}
            </div>
          ) : (
            !effectiveIsReadOnly && (
              <button
                type="button"
                onClick={() => {
                  if (!completionCheck.allowed) {
                    showToast(
                      completionCheck.blockerMessage ||
                        'Vui lòng kết luận đủ 05 tiêu chí trước khi hoàn tất.'
                    );
                    return;
                  }
                  setIsCompleteDialogOpen(true);
                }}
                className={`h-[32px] px-3 rounded-[5px] font-bold text-[12px] inline-flex items-center gap-1.5 transition-colors border cursor-pointer ${
                  completionCheck.allowed
                    ? 'bg-[#10A37F] hover:bg-[#0D8A6B] text-white border-[#10A37F]'
                    : 'bg-[#F1F5F9] hover:bg-[#E2E8F0] text-[#475569] border-[#CBD5E1]'
                }`}
              >
                <CheckCircle2 size={13.5} />
                <span>{isSchoolStage ? 'Hoàn tất xét sơ tuyển' : 'Hoàn tất thẩm định'}</span>
              </button>
            )
          )}
        </div>
      </div>

      {isApplicationCompleted && canReopen && (
        <div className="w-full rounded-[6px] px-4 py-2.5 bg-[#ECFDF5] border border-[#A7F3D0] text-[#065F46] flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-[12.5px]">
            <CheckCircle2 size={16} className="text-[#10A37F] shrink-0" />
            <div>
              <strong className="font-bold">
                {isSchoolStage
                  ? 'Đã hoàn tất xét sơ tuyển 05 tiêu chí cấp Trường.'
                  : 'Đã hoàn tất thẩm định 05 tiêu chí cấp Thành phố Đà Nẵng.'}
              </strong>{' '}
              <span>
                {isSchoolStage
                  ? 'Hồ sơ đã sẵn sàng để ghi nhận Kết luận đề xuất chuyển cấp Thành phố tại danh sách hồ sơ sơ tuyển.'
                  : 'Hồ sơ đã được chuyển sang bước trình Hội đồng xét chọn cấp Thành phố Đà Nẵng.'}
              </span>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            <button
              type="button"
              onClick={isSchoolStage ? handleReopenApplicationReview : () => setRecallOpen(true)}
              className="h-[32px] px-3 rounded-[5px] bg-white hover:bg-[#FFFBEB] text-[#B45309] border border-[#F59E0B] font-bold text-[12px] inline-flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <RotateCcw size={12.5} />
              <span>{isSchoolStage ? 'Hoàn tác chốt & Xét lại' : 'Thu hồi và xét lại'}</span>
            </button>
            <button
              type="button"
              onClick={onBackToQueue}
              className="h-[32px] px-3 rounded-[5px] bg-[#10A37F] hover:bg-[#0D8A6B] text-white font-bold text-[12px] inline-flex items-center gap-1.5 transition-colors cursor-pointer border-0 shrink-0"
            >
              <span>
                {isSchoolStage
                  ? 'Quay lại danh sách xét sơ'
                  : 'Quay lại danh sách hồ sơ'}
              </span>
            </button>
          </div>
        </div>
      )}

      {/* LEAN DOSSIER SUMMARY STRIP (Human-concluded progress vs eligibility) */}
      <div className="w-full bg-white rounded-[6px] px-3.5 py-2.5 border border-[#DFE5EC] flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 text-[12.5px]">
        <div className="flex items-center gap-3 flex-wrap">
          <div className="flex items-center gap-2">
            <span className="text-[#64748B] font-medium">Kết luận của cán bộ:</span>
            <span className="font-bold text-[#0F172A] tabular-nums">
              {dossierReview.concludedCriteriaCount}/5 tiêu chí đã kết luận
            </span>
          </div>
          <span className="text-[#CBD5E1] hidden sm:inline">·</span>
          <div className="flex items-center gap-2">
            <span className="text-[#64748B] font-medium">Kết quả:</span>
            <span className="inline-flex items-center gap-1 font-bold text-[#16A34A]">
              {dossierReview.passedCriteriaCount} Đạt
            </span>
            {dossierReview.failedCriteriaCount > 0 && (
              <>
                <span className="text-[#CBD5E1]">/</span>
                <span className="inline-flex items-center gap-1 font-bold text-[#DC2626]">
                  {dossierReview.failedCriteriaCount} Không đạt
                </span>
              </>
            )}
            {5 - dossierReview.concludedCriteriaCount > 0 && (
              <>
                <span className="text-[#CBD5E1]">/</span>
                <span className="text-[#64748B]">
                  {5 - dossierReview.concludedCriteriaCount} Chưa kết luận
                </span>
              </>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap self-end sm:self-auto">
          {applicationAiVerdict &&
            dossierReview.passedCriteriaCount === 5 &&
            applicationAiVerdict.consistentCriteriaCount < 5 && (
              <span
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[6px] text-[11.5px] font-bold bg-[#FEF6EB] text-[#B45309] border border-[#FADDB6]"
                title="Kết quả AI chỉ để tham khảo và không thay đổi kết luận của cán bộ."
              >
                <AlertTriangle size={12.5} className="shrink-0 text-[#D97706]" />
                <span>
                  AI tham khảo · {applicationAiVerdict.consistentCriteriaCount}/5 tiêu chí khớp sơ bộ
                </span>
              </span>
            )}
          {dossierReview.concludedCriteriaCount === 0 ? (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[6px] text-[12px] font-medium bg-[#F1F5F9] text-[#64748B] border border-[#E2E8F0]">
              <span>{displayStage === 'SCHOOL' ? 'Đang xét sơ tuyển' : 'Đang thẩm định'} (chưa có tiêu chí kết luận)</span>
            </span>
          ) : dossierReview.concludedCriteriaCount === 5 ? (
            dossierReview.passedCriteriaCount === 5 ? (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[6px] text-[12px] font-bold bg-[#EAFBF1] text-[#136F3A] border border-[#B6E6C9]">
                <CheckCircle2 size={13} />
                <span>Đủ điều kiện 5/5 tiêu chí</span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[6px] text-[12px] font-bold bg-[#FEF2F2] text-[#B91C1C] border border-[#FECACA]">
                <X size={13} />
                <span>Không đạt ({dossierReview.failedCriteriaCount} tiêu chí Không đạt)</span>
              </span>
            )
          ) : dossierReview.failedCriteriaCount > 0 ? (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[6px] text-[12px] font-bold bg-[#FEF2F2] text-[#B91C1C] border border-[#FECACA]">
              <X size={13} />
              <span>Chưa đạt ({dossierReview.failedCriteriaCount} tiêu chí Không đạt)</span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[6px] text-[12px] font-medium bg-[#F1F5F9] text-[#64748B] border border-[#E2E8F0]">
              <span>{displayStage === 'SCHOOL' ? 'Đang xét sơ tuyển' : 'Đang thẩm định'} (còn {5 - dossierReview.concludedCriteriaCount} tiêu chí cần kết luận)</span>
            </span>
          )}
        </div>
      </div>

      {/* PRELIMINARY OCR & CRITERIA EVALUATION BAR (City-Level Officers Only) */}
      {applicationAiVerdict && (
        <OfficerReviewAiQuietSection
          verdict={applicationAiVerdict}
          completedCriteriaCount={dossierReview.concludedCriteriaCount}
          onOpenDetailedSummary={() => {
            setVirtualAiReportScope({ scope: 'application' });
            setIsVirtualAiReportOpen(true);
          }}
          onSelectCriterion={(critId) => handleSelectCriterion(critId as any)}
          validUnreviewedDeclarationsCount={
            effectiveCanMutate
              ? (effectiveStudentApp?.criteria || []).reduce((acc, crit) => {
                  for (const req of crit.requirements || []) {
                    const isPledge = req.id === 'ethics-law' || (req as any).code === 'TC1.2';
                    for (const decl of req.declarations || []) {
                      const validFiles = (decl.evidenceFiles || (decl as any).evidence || []).filter(
                        (f: any) => f && typeof f.name === 'string' && f.name.trim().length > 0
                      );
                      if (!isPledge && validFiles.length === 0) {
                        continue;
                      }
                      const st = getDeclarationReviewState(
                        workspaceState,
                        req.id,
                        decl.id
                      );
                      if (st === 'not_reviewed') {
                        const insight = evaluateDeclarationQuickInsight({
                          lookup: cityAi.lookup, declarationId: decl.id,
                          criterionId: crit.id,
                          requirementId: req.id,
                          requirementTitle: req.title,
                          declaredValue: decl.value || req.title,
                          evidenceFiles: validFiles,
                          allRequirementDeclarations: req.declarations,
                        });
                        if (insight.status === 'preliminary_meets') {
                          acc++;
                        }
                      }
                    }
                  }
                  return acc;
                }, 0)
              : 0
          }
          onBatchAcceptValidDeclarations={
            effectiveCanMutate
              ? () => {
                  let count = 0;
                  for (const crit of effectiveStudentApp?.criteria || []) {
                    for (const req of crit.requirements || []) {
                      const isPledge = req.id === 'ethics-law' || (req as any).code === 'TC1.2';
                      for (const decl of req.declarations || []) {
                        const validFiles = (decl.evidenceFiles || (decl as any).evidence || []).filter(
                          (f: any) => f && typeof f.name === 'string' && f.name.trim().length > 0
                        );
                        if (!isPledge && validFiles.length === 0) {
                          continue;
                        }
                        const st = getDeclarationReviewState(
                          workspaceState,
                          req.id,
                          decl.id
                        );
                        if (st === 'not_reviewed') {
                          const insight = evaluateDeclarationQuickInsight({
                            lookup: cityAi.lookup, declarationId: decl.id,
                            criterionId: crit.id,
                            requirementId: req.id,
                            requirementTitle: req.title,
                            declaredValue: decl.value || req.title,
                            evidenceFiles: validFiles,
                            allRequirementDeclarations: req.declarations,
                          });
                          if (insight.status === 'preliminary_meets') {
                            handleUpdateScopeStatus(
                              {
                                criterionId: crit.id as any,
                                requirementId: req.id,
                                declarationId: decl.id,
                              },
                              'suitable'
                            );
                            count++;
                          }
                        }
                      }
                    }
                  }
                  if (count > 0) {
                    showToast(
                      `Đã áp dụng kết quả Đạt cho ${count} mục kê khai có minh chứng hợp lệ theo Hướng dẫn số 14-HD/BTK-HSVTP.`
                    );
                  }
                }
              : undefined
          }
          isReanalyzing={isReanalyzing}
          onReanalyzeAllEvidence={async () => {
            if (isReanalyzing) return;
            setIsReanalyzing(true);
            showToast('Đang quét và đối chiếu lại toàn bộ minh chứng...');
            try {
              const tasks: Promise<any>[] = [];
              for (const crit of effectiveStudentApp?.criteria || []) {
                for (const req of crit.requirements || []) {
                  for (const decl of req.declarations || []) {
                    for (const ev of decl.evidenceFiles || []) {
                      tasks.push(
                        triggerEvidenceOcr(
                          {
                            evidenceId: ev.id,
                            fileName: ev.name,
                            mimeType: ev.fileType,
                            fileUrl: ev.url,
                            studentFullName: applicationRecord?.student?.fullName,
                            studentCode: applicationRecord?.student?.studentCode,
                            schoolName: applicationRecord?.institution?.officialName,
                            criterionId: crit.id,
                            requirementTitle: req.title,
                            declaredValue: decl.value,
                          },
                          true
                        )
                      );
                    }
                  }
                }
              }
              const results = await Promise.allSettled(tasks);
              const usedOpenAi = results.some(
                (r) => r.status === 'fulfilled' && r.value?.aiSource === 'openai'
              );
              showToast(
                usedOpenAi
                  ? 'Đã cập nhật kết quả đọc minh chứng trực tiếp từ OpenAI.'
                  : 'Đã cập nhật kết quả đối chiếu minh chứng (Chế độ Rule Engine — chưa điền OPENAI_API_KEY).'
              );
            } finally {
              setIsReanalyzing(false);
            }
          }}
        />
      )}

      {/* FULL WIDTH CANONICAL DOSSIER (UX-S5.2) */}
      <div className="w-full relative">
        <SharedStudentDossier
          application={effectiveStudentApp}
          presentationMode={isSchoolStage ? 'school_review' : 'city_review'}
          activeCriterionId={activeCriterionId}
          onSelectCriterion={(critId) => handleSelectCriterion(critId as any)}
          highlightedRequirementId={selectedScope.requirementId}
          onInspectEvidence={openEvidence}
          onOpenRegulation={(critId, reqId) => {
            if (reqId) {
              setSelectedScope((prev) => ({
                ...prev,
                criterionId: critId as any,
                requirementId: reqId,
              }));
            }
            setInspectorMode('regulation');
            setIsCompactInspectorOpen(true);
          }}
          criteriaStatusOverrides={criteriaStatusOverrides}
          reviewWorkspaceState={workspaceState}
          renderRowReviewerSlot={(req, criterionId) => {
            const critDef = CRITERIA_DEFINITIONS[criterionId];
            const grp = critDef?.groups.find((g) =>
              g.requirements.some((r) => r.id === req.id)
            );
            const isAlt =
              grp?.groupType === 'AT_LEAST_N' || grp?.groupType === 'OPTIONAL';
            return (
              <InlineRowReviewControls
                criterionId={criterionId as CriterionDefinition['id']}
                requirement={req}
                workspaceState={workspaceState}
                canMutate={effectiveCanMutate}
                onUpdateScopeStatus={handleUpdateScopeStatus}
                onSaveInternalNote={handleSaveInternalNote}
                onOpenSupplementModal={(scope, initialDraft) => {
                  setSelectedScope(scope);
                  setSupplementModalState({ isOpen: true, scope, initialDraft });
                }}
                onSendSupplementRequest={handleConfirmSendSupplement}
                allowSupplementRequest={!legacySupplementsLocked}
                isSchoolStage={isSchoolStage}
                isAlternativeOption={isAlt}
                groupType={grp?.groupType}
              />
            );
          }}
          renderDeclarationReviewerSlot={(req, decl, criterionId) => (
            <InlineRowReviewControls
              criterionId={criterionId as CriterionDefinition['id']}
              requirement={req}
              declaration={decl}
              workspaceState={workspaceState}
              canMutate={effectiveCanMutate}
              onUpdateScopeStatus={handleUpdateScopeStatus}
              onSaveInternalNote={handleSaveInternalNote}
              onOpenSupplementModal={(scope, initialDraft) => {
                setSelectedScope(scope);
                setSupplementModalState({ isOpen: true, scope, initialDraft });
              }}
              onSendSupplementRequest={handleConfirmSendSupplement}
              allowSupplementRequest={!legacySupplementsLocked}
              isSchoolStage={isSchoolStage}
            />
          )}
          renderCriterionConclusionSlot={(critId) => {
            const critDef = CRITERIA[critId as keyof typeof CRITERIA];
            const assessment = dossierReview.criteriaAssessments[critId];
            if (!assessment) return null;
            return (
              <ManualCriterionConclusionBar
                criterionId={critId as any}
                criterionName={critDef?.name || critId}
                criterionNumber={critDef?.number || 1}
                assessment={assessment}
                aiPreliminaryAssessment={applicationAiVerdict?.criteriaAssessments[critId as CriterionDefinition['id']]}
                workspaceState={workspaceState}
                canMutate={effectiveCanMutate}
                stage={displayStage}
                isSchoolStage={displayStage === 'SCHOOL'}
                schoolReviewSummary={
                  applicationRecord?.schoolReviewSummary
                    ? {
                        isEligible:
                          applicationRecord.schoolReviewSummary.recommendation ===
                          'recommended',
                        concludedAt:
                          applicationRecord.schoolReviewSummary.forwardedAt ||
                          applicationRecord.schoolReviewSummary.recommendationDate,
                        concludedByName:
                          applicationRecord.schoolReviewSummary.recommendingOfficerName ||
                          applicationRecord.schoolReviewSummary.forwardedByName,
                      }
                    : undefined
                }
                onRecordConclusion={handleRecordCriterionConclusion}
                onRevokeConclusion={handleRevokeCriterionConclusion}
              />
            );
          }}
        />
      </div>

      {/* Right Review Inspector Host (Open on demand when user clicks "Khung xét duyệt" or regulation) */}
      {isCompactInspectorOpen && (
        <OfficerReviewInspectorHost
          isOpen={isCompactInspectorOpen}
          onCloseCompactOverlay={() => setIsCompactInspectorOpen(false)}
          currentUser={currentUser}
          applicationRecord={applicationRecord}
          workspaceState={workspaceState}
          selectedScope={selectedScope}
          selectedRequirementDef={selectedRequirementDef}
          selectedDeclaration={selectedDeclaration}
          currentScopeStatus={currentScopeStatus}
          canMutate={effectiveCanMutate}
          inspectorMode={inspectorMode}
          onChangeInspectorMode={setInspectorMode}
          onUpdateStatus={handleUpdateScopeStatus}
          onSaveInternalNote={handleSaveInternalNote}
          onSaveConsiderationReason={handleSaveConsiderationReason}
          onOpenSupplementModal={legacySupplementsLocked ? undefined : (scope) => {
            setSupplementModalState({ isOpen: true, scope });
          }}
          onContinueAfterSupplement={handleContinueReviewAfterSupplement}
          onOpenFullHistory={() => setIsHistoryDrawerOpen(true)}
          onOpenEvidenceViewer={(ev) => openEvidence(ev)}
          hasStartedReview={workspaceState.hasStartedReview}
          onStartReview={effectiveCanMutate ? handleStartReview : undefined}
          reviewStage={effectiveStage}
        />
      )}

      {/* MODALS */}
      {evidenceViewerState && (
        <EvidenceReviewViewer
          key={JSON.stringify([currentUser.id, applicationRecord.applicationId, revision, evidenceViewerState.scope])}
          isOpen
          evidence={evidenceViewerState.evidence}
          evidenceList={evidenceViewerState.evidenceList}
          scope={evidenceViewerState.scope}
          requirementTitle={evidenceViewerState.requirementTitle}
          declaration={evidenceViewerState.declaration}
          explanationPanel={legacySupplementsLocked && <EvidenceExplanationPanel
            detail={explanations}
            evidenceId={evidenceViewerState.evidence.id}
            criterionCode={evidenceViewerState.scope.criterionId.toUpperCase()}
            requirementId={evidenceViewerState.scope.requirementId}
            declarationId={evidenceViewerState.scope.declarationId}
          />}
          currentEvidenceStatus={
            workspaceState.evidenceRecords?.[evidenceViewerState.evidence.id]
              ?.status || 'not_reviewed'
          }
          evidenceRecord={
            workspaceState.evidenceRecords?.[evidenceViewerState.evidence.id]
          }
          evidenceRecordsMap={workspaceState.evidenceRecords}
          canMutate={effectiveCanMutate && !(explanationWrites.busy && mutationInProgress.current)}
          viewOnly={awaitingCityTransfer}
          onClose={() => setEvidenceViewerState(undefined)}
          onSelectEvidence={(ev) => openEvidence(ev, evidenceViewerState.requirement)}
          onTransitionToSupplementRequest={legacySupplementsLocked ? undefined : (sc, draft) =>
            setSupplementModalState({ isOpen: true, scope: sc, initialDraft: draft })
          }
          onUpdateEvidenceStatus={handleUpdateEvidenceStatus}
          onSaveEvidenceNote={handleSaveEvidenceNote}
          reviewStage={effectiveStage}
          currentUser={currentUser}
        />
      )}

      {effectiveCanMutate && !legacySupplementsLocked && supplementModalState.isOpen && (() => {
        const modalCritDef = CRITERIA_DEFINITIONS[supplementModalState.scope.criterionId];
        let modalReqTitle = selectedRequirementDef.title;
        if (modalCritDef) {
          for (const g of modalCritDef.groups) {
            const reqMatch = g.requirements.find(
              (r) => r.id === supplementModalState.scope.requirementId
            );
            if (reqMatch) {
              modalReqTitle = reqMatch.title;
              break;
            }
          }
        }
        const modalDecls = getDeclarationsForRequirement(
          effectiveStudentApp,
          supplementModalState.scope.criterionId,
          supplementModalState.scope.requirementId
        );
        const modalDeclMatch = modalDecls.find(
          (d) => d.id === supplementModalState.scope.declarationId
        );
        const modalDeclTitle = modalDeclMatch?.value || selectedDeclaration?.value;

        return (
          <SupplementRequestFormModal
            isOpen={supplementModalState.isOpen}
            isSchoolStage={isSchoolStage}
            studentName={
              applicationRecord?.applicantProfileSnapshot?.fullName ||
              applicationRecord?.student?.fullName ||
              studentApp?.applicantProfileSnapshot?.fullName ||
              studentApp?.student?.fullName ||
              'Sinh viên'
            }
            studentCode={
              (applicationRecord?.applicantProfileSnapshot as any)?.studentCode ||
              applicationRecord?.student?.studentCode ||
              studentApp?.student?.studentId ||
              ''
            }
            scope={supplementModalState.scope}
            requirementTitle={modalReqTitle}
            declarationTitle={modalDeclTitle}
            isCityWindowClosed={false}
            existingActiveRequest={getActiveSupplementForScope(
              workspaceState,
              supplementModalState.scope
            )}
            initialDraftMessage={supplementModalState.initialDraft}
            onClose={() => setSupplementModalState({ isOpen: false, scope: selectedScope })}
            onConfirmSend={handleConfirmSendSupplement}
            onRevokeSupplement={() => {
              handleUpdateScopeStatus(supplementModalState.scope, 'not_reviewed');
              setSupplementModalState({ isOpen: false, scope: selectedScope });
              showToast('Đã thu hồi yêu cầu bổ sung cho mục này.');
            }}
          />
        );
      })()}

      <OfficerReviewAuxiliaryModals
        isAppInfoModalOpen={isAppInfoModalOpen}
        onCloseAppInfoModal={() => setIsAppInfoModalOpen(false)}
        isHistoryDrawerOpen={isHistoryDrawerOpen}
        onCloseHistoryDrawer={() => setIsHistoryDrawerOpen(false)}
        isCompleteDialogOpen={effectiveCanMutate && isCompleteDialogOpen}
        onCloseCompleteDialog={() => setIsCompleteDialogOpen(false)}
        isAiSummaryOpen={showAiDemo && isAiSummaryOpen}
        onCloseAiSummary={() => setIsAiSummaryOpen(false)}
        isAgentRailOpen={showAiDemo && isAgentRailOpen}
        onCloseAgentRail={() => setIsAgentRailOpen(false)}
        isDemoTourOpen={false}
        onCloseDemoTour={() => {}}
        onStartGuidedReviewFromDemoTour={() => {}}
        simulateCompleteError={false}
        effectiveStage={effectiveStage}
        isSchoolStage={isSchoolStage}
        applicationRecord={applicationRecord}
        workspaceState={workspaceState}
        onConfirmCompleteApplicationReview={handleConfirmCompleteApplicationReview}
        onSelectCriterionFromAiSummary={handleSelectCriterion}
      />

      {applicationAiVerdict && (
        <VirtualAiReviewReport
          isOpen={isVirtualAiReportOpen}
          onClose={() => setIsVirtualAiReportOpen(false)}
          options={{
            applicationId: applicationRecord.applicationId,
            studentName: applicationRecord.student.fullName,
            studentCode: applicationRecord.student.studentCode,
            scope: virtualAiReportScope.scope,
            scopeTargetId: virtualAiReportScope.targetId,
            mode: 'detailed',
            preliminaryVerdictState: applicationAiVerdict,
            studentApp,
          }}
          onNavigateToCriterion={(critId) => handleSelectCriterion(critId as any)}
        />
      )}

      <CommitteeSchoolDecisionPreviewModal
        isOpen={isSchoolHistoryOpen}
        onClose={() => setIsSchoolHistoryOpen(false)}
        decisionNumber={
          applicationRecord.schoolReviewSummary?.decisionDocumentMetadata?.decisionNumber ||
          applicationRecord.schoolReviewSummary?.decisionDocumentMetadata?.fileName ||
          'Văn bản đề nghị (.PDF)'
        }
        unitName={
          applicationRecord.schoolReviewSummary?.schoolReviewUnitName ||
          applicationRecord.institution.officialName
        }
        fileId={applicationRecord.schoolReviewSummary?.decisionDocumentMetadata?.fileId}
        fileUrl={applicationRecord.schoolReviewSummary?.decisionDocumentMetadata?.fileUrl}
        fileName={applicationRecord.schoolReviewSummary?.decisionDocumentMetadata?.fileName}
      />

      {toastFeedback && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-6 right-6 z-50 px-4 py-2.5 rounded-[10px] bg-[#0F2335] text-white text-[13px] font-bold shadow-xl border border-[#233A50] animate-in fade-in slide-in-from-bottom-2 duration-150"
        >
          {toastFeedback}
        </div>
      )}
    </div>
    </CityAiContext.Provider>
  );
};
