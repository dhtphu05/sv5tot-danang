/**
 * 5TOT Đà Nẵng — Staff Portal Page (FSD Pages Layer)
 * Composes StaffAppShell, CommitteeApplicationWorkspace, OfficerReviewWorkspace,
 * SchoolBackofficeViews, StaffBackofficeViews, and PrototypeDemoToolbar.
 */

import React from 'react';
import {
  StaffApplicationRecord,
  StaffNotificationItem,
  StaffRole,
  StaffRouteId,
  StaffUser,
} from '../../staff/types';
import { STAFF_DEMO_USERS } from '../../staff/fixtures/staffDataset';
import {
  ApplicationReviewWorkspaceState,
  OfficerDemoScenarioId,
} from '../../staff/reviewTypes';
import { buildFallbackBundleForStaffRecord } from '../../staff/fixtures/officerReviewFixtures';
import { SchoolDemoScenarioId } from '../../staff/fixtures/schoolReviewFixtures';
import {
  CommitteeCaseDetail,
  CommitteeDecisionOutcome,
  CommitteeDemoScenarioId,
} from '../../staff/committeeTypes';
import {
  buildStudentApplicationForCommitteeRecord,
  buildDefaultCommitteeCase,
} from '../../staff/fixtures/committeeFixtures';
import {
  getApplicationsAwaitingDecision,
  getCommitteeOperationalSummary,
  isApplicationForwardedToCityScope,
} from '../../staff/committeeSelectors';
import { getCurrentSeason } from '../../staff/adminSelectors';
import {
  canCityOfficerListIndividual,
  isIndividualAtCityForReview,
} from '../../staff/individualCityEligibility';
import {
  Institution,
  StaffAccount,
  Season,
  CriteriaVersion,
  DeadlineConfigItem,
  AuditEvent,
  InstitutionStatus,
  StaffAccountStatus,
  CriterionDefinitionData,
} from '../../staff/adminTypes';
import { SchoolForwardingRecommendation } from '../../staff/schoolReviewTypes';
import { getAllCollectiveApplications } from '../../staff/collectiveStore';
import { isCollectiveCityEligible } from '../../staff/programCityEligibility';
import { StaffAppShell } from '../../staff/components/shell/StaffAppShell';
import { StaffBackofficeViews } from '../../staff/components/views/StaffBackofficeViews';
import { OfficerReviewWorkspace } from '../../staff/components/review/OfficerReviewWorkspace';
import { explanationNotifications } from '../../staff/components/school/explanationInbox';
import { SchoolCityExplanationQueue } from '../../staff/components/school/SchoolCityExplanationQueue';
import { useSchoolCityExplanationQueue } from '../../staff/components/school/useSchoolCityExplanations';
import { SchoolBackofficeViews } from '../../staff/components/school/SchoolBackofficeViews';
import { CommitteeApplicationWorkspace } from '../../staff/components/committee/CommitteeApplicationWorkspace';
import { PrototypeDemoToolbar } from '../../components/demo/PrototypeDemoToolbar';
import {
  IS_DEMO_MODE_ENABLED,
  PrototypeScenarioId,
  savePersistedDemoSession,
} from '../../demo/prototypeDemoMode';
import { StudentApplicationData } from '../../demo/fixtures/studentApplication';
import { getPathForStaffRoute } from '../../staff/permissions';
import { Button } from '../../components/buttons/Button';
import { isBackendMode } from '../../shared/config/executionMode';

const HERO_STAFF_APP_ID = 'APP-2026-DN-102220123';

export interface StaffPortalPageProps {
  staffUser: StaffUser;
  setStaffUser: React.Dispatch<React.SetStateAction<StaffUser>>;
  staffRouteId: StaffRouteId;
  setStaffRouteId: React.Dispatch<React.SetStateAction<StaffRouteId>>;
  selectedStaffAppId: string;
  programReviewLoad?: 'loading' | 'error' | null;
  scenarioResetKey: number;
  prototypeScenarioId: PrototypeScenarioId;
  activeOfficerScenarioId: OfficerDemoScenarioId;
  activeCommitteeScenarioId: CommitteeDemoScenarioId;
  activeSchoolScenarioId: SchoolDemoScenarioId;
  isToolbarHidden: boolean;
  setIsToolbarHidden: React.Dispatch<React.SetStateAction<boolean>>;
  staffApplications: StaffApplicationRecord[];
  staffNotifications: StaffNotificationItem[];
  setStaffNotifications: React.Dispatch<
    React.SetStateAction<StaffNotificationItem[]>
  >;
  committeeCasesMap: Record<string, CommitteeCaseDetail>;
  officerStudentAppMap: Record<string, StudentApplicationData>;
  officerWorkspaceMap: Record<string, ApplicationReviewWorkspaceState>;
  initialHeroOfficerBundle: {
    studentApp: StudentApplicationData;
    workspaceState: ApplicationReviewWorkspaceState;
  };
  updateBrowserUrl: (path: string) => void;
  applyPrototypeScenario: (
    nextScenarioId: PrototypeScenarioId,
    options?: { navigateToDefaultScreen?: boolean; preserveUrl?: boolean }
  ) => void;
  handleApplyOfficerScenario: (
    officerScenarioId: OfficerDemoScenarioId,
    options?: { openRoute?: StaffRouteId; preserveUrl?: boolean }
  ) => void;
  handleApplyCommitteeScenario: (
    committeeScenarioId: CommitteeDemoScenarioId,
    options?: { openRoute?: StaffRouteId; preserveUrl?: boolean }
  ) => void;
  handleApplySchoolScenario: (
    schoolScenarioId: SchoolDemoScenarioId,
    options?: { openRoute?: StaffRouteId }
  ) => void;
  handleSelectManagerRoute: (routeId: StaffRouteId) => void;
  handleSelectAdminRoute: (routeId: StaffRouteId) => void;
  handleOpenOfficerQueue: () => void;
  handleOpenSchoolQueue: () => void;
  handleResetActiveModeScenario: () => void;
  handleOpenDemoLauncher: () => void;
  handleOpenPublicFromDemo: () => void;
  handleEnterStudentAppFromDemo: () => void;
  handleOpenStaffApplicationReview: (applicationId: string) => void;
  handleReloadOfficerWorkspace?: (applicationId: string, signal?: AbortSignal) => Promise<void>;
  handleMutateOfficerWorkspace: React.ComponentProps<
    typeof OfficerReviewWorkspace
  >['onMutateWorkspaceState'];
  handleAssignOfficerInStaff: (
    applicationId: string,
    officerId: string
  ) => void;
  handleResolveCommitteeFlag: (
    applicationId: string,
    flagId: string,
    resolutionNote: string
  ) => void;
  handleAddCommitteeNote: (applicationId: string, noteContent: string) => void;
  handleRecordCommitteeDecision: (
    applicationId: string,
    outcome: CommitteeDecisionOutcome,
    internalNote: string
  ) => void;
  handleFinalizeResultSet: () => void;
  handlePublishResults: () => void;
  handleRecordRecommendation: (
    applicationId: string,
    recommendation: SchoolForwardingRecommendation,
    notes?: string,
    reason?: string
  ) => void;
  handleForwardToCity: (
    applicationIds: string[],
    forwardingNote?: string
  ) => void;
  adminInstitutions: Institution[];
  adminSchoolReviewUnits?: import('../../staff/adminTypes').SchoolReviewUnitConfig[];
  adminStaffAccounts: StaffAccount[];
  adminSeasons: Season[];
  adminCriteriaVersions: CriteriaVersion[];
  adminDeadlines: DeadlineConfigItem[];
  adminNotificationTemplates?: import('../../staff/adminTypes').NotificationTemplateConfig[];
  adminWorkflowPolicy?: import('../../staff/adminTypes').WorkflowOperationalPolicy;
  adminSystemHealth?: import('../../staff/adminTypes').SystemIntegrationHealthItem[];
  adminBootstrapState?: import('../../staff/adminTypes').AdminBootstrapState;
  adminAuditLogs: AuditEvent[];
  handleCreateInstitution: (
    newInst: Omit<
      Institution,
      'id' | 'applicationCount' | 'createdAt' | 'updatedAt'
    >
  ) => void;
  handleUpdateInstitution: (id: string, updates: Partial<Institution>) => void;
  handleToggleInstitutionStatus: (
    id: string,
    nextStatus: InstitutionStatus,
    reason?: string
  ) => void;
  handleUpdateSchoolReviewUnit?: (
    unitId: string,
    updates: Partial<import('../../staff/adminTypes').SchoolReviewUnitConfig>,
    reason?: string
  ) => void;
  handleCreateStaff: (
    newAccount: Omit<
      StaffAccount,
      'id' | 'assignedApplicationCount' | 'lastActiveAt' | 'createdAt'
    >
  ) => void;
  handleActivateStaff: (id: string) => void;
  handleResendStaffInvite?: (id: string) => void;
  handleResetStaffPassword?: (id: string, reason?: string) => void;
  handleInitializeFirstAdmin?: (payload: {
    bootstrapToken: string;
    fullName: string;
    email: string;
    password: string;
    phone?: string;
  }) => { success: boolean; error?: string };
  handleChangeStaffRole: (
    id: string,
    newRole: StaffRole,
    reason?: string,
    schoolReviewUnitId?: string
  ) => void;
  handleToggleStaffStatus: (
    id: string,
    nextStatus: StaffAccountStatus,
    reason?: string
  ) => void;
  handleCreateSeason: (
    newSeason: Omit<
      Season,
      | 'id'
      | 'participatingInstitutionCount'
      | 'applicationCount'
      | 'createdAt'
      | 'updatedAt'
    > & { copyFromSeasonId?: string }
  ) => void;
  handleUpdateSeason: (
    id: string,
    updates: Partial<Season>,
    reason?: string
  ) => void;
  handleActivateSeason: (id: string, reason?: string) => void;
  handleCheckSeasonReadiness?: (
    seasonId: string
  ) => import('../../staff/adminTypes').SeasonReadinessReport | null;
  handleCloseOrArchiveSeason?: (
    id: string,
    targetStatus: 'closed' | 'archived',
    reason?: string
  ) => void;
  handleDeleteDraftSeason?: (id: string) => { success: boolean; error?: string };
  handleCreateCriteriaVersionFromCurrent: (
    sourceId: string,
    newVersionCode: string,
    newTitle: string
  ) => void;
  handleSaveCriteriaDraft: (
    versionId: string,
    updatedCriteria: Record<string, CriterionDefinitionData>,
    reason?: string,
    updatedCollectiveCriteria?: import('../../staff/adminTypes').CollectiveCriterionConfigItem[]
  ) => void;
  handleApplyCriteriaVersion: (versionId: string, reason?: string) => void;
  handleUpdateDeadline: (
    deadlineId: string,
    newDateTime: string,
    reason: string
  ) => void;
  handleCreateDeadline?: (payload: {
    title: string;
    description: string;
    dateTime: string;
    type: 'hard_gate' | 'operational_reminder';
    targetScope: string;
    reason: string;
  }) => void;
  handleDeleteDeadline?: (deadlineId: string, reason: string) => void;
  handleUpdateNotificationTemplate?: (
    id: string,
    updates: Partial<import('../../staff/adminTypes').NotificationTemplateConfig>,
    reason?: string
  ) => void;
  handleUpdateWorkflowPolicy?: (
    updates: Partial<import('../../staff/adminTypes').WorkflowOperationalPolicy>,
    reason?: string
  ) => void;
  handleCreateOperationalApplication?: (payload: {
    fullName: string;
    studentCode: string;
    email: string;
    institutionId: string;
    schoolYear: string;
    reason: string;
  }) => void;
  handleHotfixOperationalApplication?: (
    applicationId: string,
    updates: {
      fullName?: string;
      studentCode?: string;
      email?: string;
      institutionId?: string;
      schoolYear?: string;
      workflowStatus?: import('../../staff/types').StaffApplicationStatus;
      internalDeadline?: string;
      latestOperationalNote?: string;
      reason: string;
    }
  ) => void;
  handleDeleteOperationalApplication?: (
    applicationId: string,
    reason: string
  ) => void;
}

export const StaffPortalPage: React.FC<StaffPortalPageProps> = ({
  staffUser,
  setStaffUser,
  staffRouteId,
  setStaffRouteId,
  selectedStaffAppId,
  programReviewLoad,
  scenarioResetKey,
  prototypeScenarioId,
  activeOfficerScenarioId,
  activeCommitteeScenarioId,
  activeSchoolScenarioId,
  isToolbarHidden,
  setIsToolbarHidden,
  staffApplications,
  staffNotifications,
  setStaffNotifications,
  committeeCasesMap,
  officerStudentAppMap,
  officerWorkspaceMap,
  initialHeroOfficerBundle,
  updateBrowserUrl,
  applyPrototypeScenario,
  handleApplyOfficerScenario,
  handleApplyCommitteeScenario,
  handleApplySchoolScenario,
  handleSelectManagerRoute,
  handleSelectAdminRoute,
  handleOpenOfficerQueue,
  handleOpenSchoolQueue,
  handleResetActiveModeScenario,
  handleOpenDemoLauncher,
  handleOpenPublicFromDemo,
  handleEnterStudentAppFromDemo,
  handleOpenStaffApplicationReview,
  handleReloadOfficerWorkspace,
  handleMutateOfficerWorkspace,
  handleAssignOfficerInStaff,
  handleResolveCommitteeFlag,
  handleAddCommitteeNote,
  handleRecordCommitteeDecision,
  handleFinalizeResultSet,
  handlePublishResults,
  handleRecordRecommendation,
  handleForwardToCity,
  adminInstitutions,
  adminSchoolReviewUnits,
  adminStaffAccounts,
  adminSeasons,
  adminCriteriaVersions,
  adminDeadlines,
  adminNotificationTemplates,
  adminWorkflowPolicy,
  adminSystemHealth,
  adminBootstrapState,
  adminAuditLogs,
  handleCreateInstitution,
  handleUpdateInstitution,
  handleToggleInstitutionStatus,
  handleUpdateSchoolReviewUnit,
  handleCreateStaff,
  handleActivateStaff,
  handleResendStaffInvite,
  handleResetStaffPassword,
  handleInitializeFirstAdmin,
  handleChangeStaffRole,
  handleToggleStaffStatus,
  handleCreateSeason,
  handleUpdateSeason,
  handleActivateSeason,
  handleCheckSeasonReadiness,
  handleCloseOrArchiveSeason,
  handleDeleteDraftSeason,
  handleCreateCriteriaVersionFromCurrent,
  handleSaveCriteriaDraft,
  handleApplyCriteriaVersion,
  handleUpdateDeadline,
  handleCreateDeadline,
  handleDeleteDeadline,
  handleUpdateNotificationTemplate,
  handleUpdateWorkflowPolicy,
  handleCreateOperationalApplication,
  handleHotfixOperationalApplication,
  handleDeleteOperationalApplication,
}) => {
  const isCityOfficer = staffUser.primaryRole === 'CITY_OFFICER';
  const isSchoolOfficer = staffUser.primaryRole === 'SCHOOL_OFFICER';
  const currentSeason = getCurrentSeason(adminSeasons);
  const explanationActorId = isBackendMode() && (isSchoolOfficer || isCityOfficer)
    ? [staffUser.primaryRole, staffUser.id, staffUser.schoolReviewUnitId].join(':')
    : '';
  const inExplanationQueue = (isSchoolOfficer && staffRouteId === 'school_city_explanations') ||
    (isCityOfficer && staffRouteId === 'city_explanations');
  // Staff season data is bootstrapped from fixtures. Ask the API for its active season.
  const explanationQueue = useSchoolCityExplanationQueue(explanationActorId, '', inExplanationQueue);
  const visibleNotifications = explanationQueue.visible &&
    (staffRouteId === 'school_notifications' || staffRouteId === 'notifications')
    ? [...explanationNotifications(explanationQueue.items, staffUser.primaryRole), ...staffNotifications]
    : staffNotifications;
  const explanationCount = explanationQueue.visible
    ? explanationQueue.items.filter(item => isSchoolOfficer ? item.canRespond : item.canResolve).length
    : undefined;
  const cityReviewId = isBackendMode() && isCityOfficer && handleReloadOfficerWorkspace &&
    staffRouteId === 'application_review'
    ? selectedStaffAppId
    : '';
  const [cityReviewLoad, setCityReviewLoad] = React.useState<{
    applicationId: string;
    status: 'loading' | 'ready' | 'error';
  } | null>(null);
  const [cityReviewRetry, setCityReviewRetry] = React.useState(0);

  React.useEffect(() => {
    if (!cityReviewId || !handleReloadOfficerWorkspace) {
      setCityReviewLoad(null);
      return;
    }
    const controller = new AbortController();
    setCityReviewLoad({ applicationId: cityReviewId, status: 'loading' });
    void handleReloadOfficerWorkspace(cityReviewId, controller.signal).then(
      () => {
        if (!controller.signal.aborted) setCityReviewLoad({ applicationId: cityReviewId, status: 'ready' });
      },
      () => {
        if (!controller.signal.aborted) setCityReviewLoad({ applicationId: cityReviewId, status: 'error' });
      },
    );
    return () => controller.abort();
  }, [cityReviewId, cityReviewRetry, handleReloadOfficerWorkspace, staffUser.id]);

  const cityReviewLoadStatus = cityReviewLoad?.applicationId === cityReviewId
    ? cityReviewLoad.status
    : 'loading';
  const isCityScopedRole =
    isCityOfficer ||
    staffUser.primaryRole === 'CITY_MANAGER' ||
    staffUser.primaryRole === 'CITY_COMMITTEE';
  const cityScopedApplications = React.useMemo(
    () => staffApplications.filter(
      isCityOfficer ? isIndividualAtCityForReview : isApplicationForwardedToCityScope
    ),
    [staffApplications, isCityOfficer]
  );
  const effectiveStaffApplications = isCityScopedRole
    ? cityScopedApplications
    : staffApplications;
  const officerListApplications = React.useMemo(
    () => isCityOfficer ? staffApplications.filter(canCityOfficerListIndividual) : [],
    [isCityOfficer, staffApplications]
  );
  const selectableApplications = isCityOfficer ? officerListApplications : effectiveStaffApplications;

  const selectedStaffRecord =
    selectableApplications.find(
      (a) => a.applicationId === selectedStaffAppId
    ) ||
    (!isCityOfficer && staffApplications.find((a) => a.applicationId === selectedStaffAppId)) ||
    (!cityReviewId && selectableApplications[0]) ||
    null;
  const effectiveStaffAppId =
    selectedStaffRecord?.applicationId || selectedStaffAppId;
  const reviewLoad = programReviewLoad ?? (cityReviewId && cityReviewLoadStatus !== 'ready'
    ? cityReviewLoadStatus
    : cityReviewId && !selectedStaffRecord ? 'error' : null);
  const rawOfficerStudentApp =
    officerStudentAppMap[effectiveStaffAppId] ||
    (selectedStaffRecord as any)?.studentApplication ||
    (selectedStaffRecord
      ? buildStudentApplicationForCommitteeRecord(selectedStaffRecord)
      : initialHeroOfficerBundle.studentApp);
  const embeddedOtherAchievements = (selectedStaffRecord as any)
    ?.studentApplication?.otherAchievements;
  const activeOfficerStudentApp =
    rawOfficerStudentApp &&
    (!Array.isArray(rawOfficerStudentApp.otherAchievements) ||
      rawOfficerStudentApp.otherAchievements.length === 0) &&
    Array.isArray(embeddedOtherAchievements) &&
    embeddedOtherAchievements.length > 0
      ? {
          ...rawOfficerStudentApp,
          otherAchievements: embeddedOtherAchievements,
        }
      : rawOfficerStudentApp;
  const activeOfficerWorkspace =
    officerWorkspaceMap[effectiveStaffAppId] ||
    (selectedStaffRecord
      ? buildFallbackBundleForStaffRecord(selectedStaffRecord).workspaceState
      : initialHeroOfficerBundle.workspaceState);
  const activeCommitteeCase =
    committeeCasesMap[effectiveStaffAppId] ||
    (selectedStaffRecord
      ? buildDefaultCommitteeCase(selectedStaffRecord)
      : committeeCasesMap[HERO_STAFF_APP_ID]);

  // Simplified for SRW-4 Business Correction: City reviewers share the City review queue without requiring individual assignment
  const assignedCount = cityScopedApplications.length;
  const attentionCount = cityScopedApplications.filter(
    (a) =>
      a.workflowStatus === 'unassigned' ||
      a.workflowStatus === 'assigned_not_started' ||
      (a.workflowStatus as string) === 'assigned' ||
      (a.workflowStatus === 'under_review' && (a.reviewedCriteriaCount || 0) < 5) ||
      a.workflowStatus === 'supplement_returned' ||
      a.workflowStatus === 'needs_recheck' ||
      a.isAging
  ).length;
  const supplementCount = cityScopedApplications.filter(
    (a) =>
      a.workflowStatus === 'supplement_requested' ||
      a.workflowStatus === 'supplement_returned'
  ).length;
  const unassignedCount = 0;

  const committeeSummary = getCommitteeOperationalSummary(
    cityScopedApplications,
    committeeCasesMap
  );
  const committeeWaitingList = getApplicationsAwaitingDecision(
    cityScopedApplications,
    committeeCasesMap
  );

  const unreadStaffNotifs = staffNotifications.filter((n) => n.isUnread).length;

  return (
    <>
      <StaffAppShell
        currentUser={staffUser}
        activeRouteId={staffRouteId}
        onSelectRoute={(nextRoute) => {
          if (programReviewLoad) {
            window.location.assign(getPathForStaffRoute(nextRoute));
            return;
          }
          setStaffRouteId(nextRoute);
          savePersistedDemoSession({ staffRouteId: nextRoute });
          updateBrowserUrl(getPathForStaffRoute(nextRoute));
        }}
        onLogout={handleOpenPublicFromDemo}
        assignedCount={assignedCount}
        attentionCount={attentionCount}
        supplementCount={supplementCount}
        explanationCount={explanationCount}
        unassignedCount={unassignedCount}
        committeeCount={committeeSummary.totalInCommitteeScope}
        committeeWaitingDecisionCount={committeeWaitingList.length}
        unreadNotificationCount={unreadStaffNotifs}
        currentSeason={currentSeason}
        seasons={staffUser.primaryRole === 'ADMIN' ? adminSeasons : undefined}
        onSwitchSeason={
          staffUser.primaryRole === 'ADMIN'
            ? (seasonId) =>
                handleActivateSeason(
                  seasonId,
                  'Chuyển đổi năm học / mùa xét đang làm việc từ thanh ngữ cảnh'
                )
            : undefined
        }
        collectivePendingCount={
          getAllCollectiveApplications().filter(isCollectiveCityEligible).filter(
            (a) =>
              a.status === 'city_unassigned' ||
              a.status === 'city_assigned' ||
              a.status === 'city_in_review' ||
              a.status === 'city_supplement_returned'
          ).length
        }
      >
        {inExplanationQueue && explanationActorId ? (
          <SchoolCityExplanationQueue
            key={explanationActorId + ':' + currentSeason?.id}
            actorId={explanationActorId}
            school={isSchoolOfficer}
            queue={explanationQueue}
          />
        ) : staffRouteId === 'application_review' &&
        staffUser.primaryRole === 'CITY_COMMITTEE' &&
        selectedStaffRecord &&
        activeCommitteeCase ? (
          <CommitteeApplicationWorkspace
            key={`com-ws-${selectedStaffAppId}-${activeCommitteeScenarioId}-${scenarioResetKey}`}
            currentUser={staffUser}
            application={selectedStaffRecord}
            studentApplication={activeOfficerStudentApp}
            caseDetail={activeCommitteeCase}
            onBackToQueue={() => {
              setStaffRouteId('committee');
              savePersistedDemoSession({ staffRouteId: 'committee' });
              updateBrowserUrl('/staff/committee');
            }}
            onResolveFlaggedItem={handleResolveCommitteeFlag}
            onAddCommitteeNote={handleAddCommitteeNote}
            onRecordDecision={handleRecordCommitteeDecision}
            onOpenResultsPage={() => {
              setStaffRouteId('results');
              savePersistedDemoSession({ staffRouteId: 'results' });
              updateBrowserUrl('/staff/results');
            }}
          />
        ) : reviewLoad ? (
          <div className="m-6 rounded-lg border border-slate-200 bg-white p-6">
            {reviewLoad === 'error' ? (
              <>
                <p role="alert">Chưa tải được hồ sơ. Vui lòng thử lại.</p>
                <Button className="mt-3" onClick={() => {
                  if (programReviewLoad) window.location.reload();
                  else setCityReviewRetry((value) => value + 1);
                }}>
                  Thử lại
                </Button>
              </>
            ) : (
              <p role="status">Đang tải hồ sơ…</p>
            )}
          </div>
        ) : staffRouteId === 'application_review' ? (
          <OfficerReviewWorkspace
            key={`${selectedStaffAppId}-${activeOfficerScenarioId}-${scenarioResetKey}`}
            currentUser={staffUser}
            applicationRecord={selectedStaffRecord}
            studentApp={activeOfficerStudentApp}
            workspaceState={activeOfficerWorkspace}
            activeOfficerScenarioId={activeOfficerScenarioId}
            onSelectOfficerScenario={(scId) =>
              handleApplyOfficerScenario(scId, {
                openRoute: 'application_review',
              })
            }
            onBackToQueue={() => {
              if (staffUser.primaryRole === 'SCHOOL_OFFICER') {
                setStaffRouteId('school_applications');
                savePersistedDemoSession({ staffRouteId: 'school_applications' });
                updateBrowserUrl('/staff/school/applications');
              } else {
                setStaffRouteId('applications');
                savePersistedDemoSession({ staffRouteId: 'applications' });
                updateBrowserUrl('/staff/applications');
              }
            }}
            reviewStage={
              staffUser.primaryRole === 'SCHOOL_OFFICER' ? 'SCHOOL' : 'CITY'
            }
            schoolReviewUnitName={staffUser.unitLabel || 'Đại học Đà Nẵng'}
            onMutateWorkspaceState={handleMutateOfficerWorkspace}
            onReloadSubmittedVersion={handleReloadOfficerWorkspace
              ? () => handleReloadOfficerWorkspace(selectedStaffAppId)
              : undefined}
          />
        ) : staffUser.primaryRole === 'SCHOOL_OFFICER' ? (
          <SchoolBackofficeViews
            currentUser={staffUser}
            activeRouteId={staffRouteId}
            currentSeason={currentSeason}
            applications={staffApplications}
            notifications={visibleNotifications}
            schoolWorkspaces={officerWorkspaceMap}
            onOpenApplicationReview={handleOpenStaffApplicationReview}
            onSelectRoute={(nextRoute) => {
              setStaffRouteId(nextRoute);
              savePersistedDemoSession({ staffRouteId: nextRoute });
              updateBrowserUrl(getPathForStaffRoute(nextRoute));
            }}
            onMarkNotificationRead={(notifId) =>
              setStaffNotifications((prev) =>
                prev.map((n) =>
                  n.id === notifId ? { ...n, isUnread: false } : n
                )
              )
            }
            onRecordRecommendation={handleRecordRecommendation}
            onForwardToCity={handleForwardToCity}
          />
        ) : (
          <StaffBackofficeViews
            currentUser={staffUser}
            activeRouteId={staffRouteId}
            applications={isCityOfficer && staffRouteId === 'applications'
              ? officerListApplications
              : effectiveStaffApplications}
            notifications={visibleNotifications}
            committeeCases={committeeCasesMap}
            activeCommitteeScenarioId={activeCommitteeScenarioId}
            onSelectCommitteeScenario={(scId) =>
              handleApplyCommitteeScenario(scId)
            }
            onOpenApplicationReview={handleOpenStaffApplicationReview}
            onSelectRoute={(nextRoute) => {
              setStaffRouteId(nextRoute);
              savePersistedDemoSession({ staffRouteId: nextRoute });
              updateBrowserUrl(getPathForStaffRoute(nextRoute));
            }}
            onAssignOfficer={handleAssignOfficerInStaff}
            onMarkNotificationRead={(notifId) =>
              setStaffNotifications((prev) =>
                prev.map((n) =>
                  n.id === notifId ? { ...n, isUnread: false } : n
                )
              )
            }
            onRecordCommitteeDecision={handleRecordCommitteeDecision}
            onFinalizeResultSet={handleFinalizeResultSet}
            onPublishResults={handlePublishResults}
            adminInstitutions={adminInstitutions}
            adminSchoolReviewUnits={adminSchoolReviewUnits}
            adminStaffAccounts={adminStaffAccounts}
            adminSeasons={adminSeasons}
            adminCriteriaVersions={adminCriteriaVersions}
            adminDeadlines={adminDeadlines}
            adminNotificationTemplates={adminNotificationTemplates}
            adminWorkflowPolicy={adminWorkflowPolicy}
            adminSystemHealth={adminSystemHealth}
            adminBootstrapState={adminBootstrapState}
            adminAuditLogs={adminAuditLogs}
            onCreateInstitution={handleCreateInstitution}
            onUpdateInstitution={handleUpdateInstitution}
            onToggleInstitutionStatus={handleToggleInstitutionStatus}
            onUpdateSchoolReviewUnit={handleUpdateSchoolReviewUnit}
            onCreateStaff={handleCreateStaff}
            onActivateStaff={handleActivateStaff}
            onResendStaffInvite={handleResendStaffInvite}
            onResetStaffPassword={handleResetStaffPassword}
            onInitializeFirstAdmin={handleInitializeFirstAdmin}
            onChangeStaffRole={handleChangeStaffRole}
            onToggleStaffStatus={handleToggleStaffStatus}
            onCreateSeason={handleCreateSeason}
            onUpdateSeason={handleUpdateSeason}
            onActivateSeason={handleActivateSeason}
            onCheckSeasonReadiness={handleCheckSeasonReadiness}
            onCloseOrArchiveSeason={handleCloseOrArchiveSeason}
            onDeleteDraftSeason={handleDeleteDraftSeason}
            onCreateCriteriaVersionFromCurrent={
              handleCreateCriteriaVersionFromCurrent
            }
            onSaveCriteriaDraft={handleSaveCriteriaDraft}
            onApplyCriteriaVersion={handleApplyCriteriaVersion}
            onUpdateDeadline={handleUpdateDeadline}
            onCreateDeadline={handleCreateDeadline}
            onDeleteDeadline={handleDeleteDeadline}
            onUpdateNotificationTemplate={handleUpdateNotificationTemplate}
            onUpdateWorkflowPolicy={handleUpdateWorkflowPolicy}
            onCreateOperationalApplication={handleCreateOperationalApplication}
            onHotfixOperationalApplication={handleHotfixOperationalApplication}
            onDeleteOperationalApplication={handleDeleteOperationalApplication}
          />
        )}
      </StaffAppShell>

      <PrototypeDemoToolbar
        isVisible={IS_DEMO_MODE_ENABLED}
        isHiddenByUser={isToolbarHidden}
        activeScenarioId={prototypeScenarioId}
        activeOfficerScenarioId={activeOfficerScenarioId}
        activeCommitteeScenarioId={activeCommitteeScenarioId}
        activeSchoolScenarioId={activeSchoolScenarioId}
        activeStaffRole={staffUser.primaryRole}
        isStaffMode
        isOnPublicPage={false}
        onSelectScenario={(scenarioId) =>
          applyPrototypeScenario(scenarioId, { navigateToDefaultScreen: true })
        }
        onSelectOfficerScenario={(officerScenarioId) =>
          handleApplyOfficerScenario(officerScenarioId, {
            openRoute: 'application_review',
          })
        }
        onSelectCommitteeScenario={(committeeScenarioId) =>
          handleApplyCommitteeScenario(committeeScenarioId)
        }
        onSelectSchoolScenario={(schoolScenarioId) =>
          handleApplySchoolScenario(schoolScenarioId, {
            openRoute: 'application_review',
          })
        }
        onSelectManagerScenario={handleSelectManagerRoute}
        onSelectAdminRoute={handleSelectAdminRoute}
        onOpenOfficerQueue={handleOpenOfficerQueue}
        onOpenSchoolQueue={handleOpenSchoolQueue}
        onResetScenario={handleResetActiveModeScenario}
        onOpenDemoLauncher={handleOpenDemoLauncher}
        onOpenPublicEntry={handleOpenPublicFromDemo}
        onEnterStudentApp={handleEnterStudentAppFromDemo}
        onHideToolbar={() => {
          setIsToolbarHidden(true);
          savePersistedDemoSession({ isToolbarHidden: true });
        }}
        onRestoreToolbar={() => {
          setIsToolbarHidden(false);
          savePersistedDemoSession({ isToolbarHidden: false });
        }}
      />
    </>
  );
};
