/**
 * 5TOT Đà Nẵng — Staff, Officer, School & Committee Workflow Coordination Hook (FSD Features Layer)
 * Manages cross-role state and actions for City Officer, School Officer, City Manager, and City Committee.
 */

import React, { useState, useMemo, useCallback, useEffect } from 'react';
import { getApiActorContext, setApiActorContext } from '../../shared/api/httpClient';
import {
  StaffApplicationRecord,
  StaffNotificationItem,
  StaffRole,
  StaffRouteId,
  StaffUser,
} from '../../staff/types';
import { getPathForStaffRoute, parseStaffUrlPath } from '../../staff/permissions';
import {
  CITY_REVIEW_OFFICERS,
  INITIAL_STAFF_APPLICATIONS,
  INITIAL_STAFF_NOTIFICATIONS,
  STAFF_DEMO_USERS,
} from '../../staff/fixtures/staffDataset';
import {
  ApplicationReviewWorkspaceState,
  OfficerDemoScenarioId,
} from '../../staff/reviewTypes';
import {
  buildFallbackBundleForStaffRecord,
  buildOfficerScenarioBundle,
} from '../../staff/fixtures/officerReviewFixtures';
import {
  SCHOOL_DEMO_SCENARIOS,
  SchoolDemoScenarioId,
  buildWorkspaceForSchoolScenario,
  buildStudentApplicationForSchoolScenario,
} from '../../staff/fixtures/schoolReviewFixtures';
import {
  CommitteeCaseDetail,
  CommitteeDecisionOutcome,
  CommitteeDemoScenarioId,
} from '../../staff/committeeTypes';
import {
  COMMITTEE_DEMO_SCENARIO_MAP,
  DEFAULT_COMMITTEE_SCENARIO_ID,
  buildCommitteeScenarioBundle,
  buildDefaultCommitteeCase,
} from '../../staff/fixtures/committeeFixtures';
import { isInCommitteeScope } from '../../staff/committeeSelectors';
import { isIndividualAtCityForReview } from '../../staff/individualCityEligibility';
import { SchoolForwardingRecommendation } from '../../staff/schoolReviewTypes';
import {
  getAllCollectiveApplications,
  publishCollectiveResult,
  assignCityOfficer,
  hydrateCollectiveStore,
  cacheCollectiveApplication,
} from '../../staff/collectiveStore';
import { isCollectiveCityEligible, isWhiteBirdCityEligible } from '../../staff/programCityEligibility';
import { isRelationalCityCollective } from '../../staff/components/review/relationalCollectiveCity';
import {
  PrototypeScenarioId,
  savePersistedDemoSession,
  loadPersistedOfficerWorkspaces,
  savePersistedOfficerWorkspaces,
  loadPersistedOfficerStudentApps,
  savePersistedOfficerStudentApps,
  loadPersistedStaffApplications,
  savePersistedStaffApplications,
} from '../../demo/prototypeDemoMode';
import {
  StudentApplicationData,
  buildCriteriaFromDefinitions,
} from '../../demo/fixtures/studentApplication';
import { HomeDevScenarioId } from '../../demo/fixtures/homeScenarios';
import { ApplicationSubmissionState } from '../../components/submission/submissionTypes';
import type { OfficerReviewWorkspace } from '../../staff/components/review/OfficerReviewWorkspace';
import {
  applyResolveCommitteeFlag,
  applyAddCommitteeNote,
  applyRecordCommitteeDecision,
  applyFinalizeCommitteeResultSet,
  applyPublishCommitteeResults,
  applyRecordSchoolRecommendation,
  applyForwardSchoolApplicationsToCity,
} from '../../entities/committee/committeeWorkflowMutators';
import { isBackendMode } from '../../shared/config/executionMode';
import { resolveDomainServices } from '../../entities/services/modeResolver';
import { apiRequest } from '../../shared/api/httpClient';
import { loadCityProgramReview, loadCollectiveReviewQueue } from './loadCityProgramReview';
import { cacheWhiteBirdApplication, hydrateWhiteBirdStore } from '../../components/white-bird/whiteBirdStore';

const HERO_STAFF_APP_ID = 'APP-2026-DN-102220123';

export function mergeStaffApplicantSnapshot(
  current: StudentApplicationData | undefined,
  incoming: StudentApplicationData
): StudentApplicationData {
  if (current && (current.submittedRevision ?? 1) > (incoming.submittedRevision ?? 1)) return current;
  return {
    ...incoming,
    criteria: buildCriteriaFromDefinitions(incoming.criteria),
    otherAchievements: incoming.otherAchievements ?? [],
  };
}

const CANONICAL_CRITERIA_META: Array<{
  criterionId: 'ethics' | 'academic' | 'physical' | 'volunteer' | 'integration';
  criterionNumber: string;
  criterionName: string;
}> = [
  { criterionId: 'ethics', criterionNumber: '01', criterionName: 'Đạo đức tốt' },
  { criterionId: 'academic', criterionNumber: '02', criterionName: 'Học tập tốt' },
  { criterionId: 'physical', criterionNumber: '03', criterionName: 'Thể lực tốt' },
  { criterionId: 'volunteer', criterionNumber: '04', criterionName: 'Tình nguyện tốt' },
  { criterionId: 'integration', criterionNumber: '05', criterionName: 'Hội nhập tốt' },
];

function normalizeCriteriaReviewArray(
  raw: unknown
): StaffApplicationRecord['criteriaReview'] {
  const arr = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object'
    ? Object.values(raw as Record<string, any>).filter(
        (item) => item && typeof item === 'object' && item.criterionId
      )
    : [];
  const defaultCount = isBackendMode() ? 0 : 1;
  return CANONICAL_CRITERIA_META.map((meta) => {
    const existing = arr.find((c: any) => c?.criterionId === meta.criterionId);
    const rawStatus = existing?.status;
    const conclusion = existing?.conclusion ?? rawStatus;
    const validStatus =
      rawStatus === 'reviewed' ||
      rawStatus === 'needs_supplement' ||
      rawStatus === 'supplement_returned' ||
      rawStatus === 'needs_discussion'
        ? rawStatus
        : rawStatus === 'pass' || rawStatus === 'fail'
        ? 'reviewed'
        : rawStatus === 'supplement_requested'
        ? 'needs_supplement'
        : 'not_reviewed';
    return {
      criterionId: meta.criterionId,
      criterionNumber: existing?.criterionNumber || meta.criterionNumber,
      criterionName: existing?.criterionName || meta.criterionName,
      status: validStatus,
      conclusion: conclusion === 'pass' || conclusion === 'fail' ? conclusion : undefined,
      noteSummary: existing?.noteSummary,
      declaredCount:
        typeof existing?.declaredCount === 'number'
          ? existing.declaredCount
          : defaultCount,
      evidenceCount:
        typeof existing?.evidenceCount === 'number'
          ? existing.evidenceCount
          : defaultCount,
    };
  });
}

function sanitizeBackendWorkspace(
  appId: string,
  ws: ApplicationReviewWorkspaceState,
  currentReviewStage?: string,
  cityReviewCycle?: number
): ApplicationReviewWorkspaceState {
  if (!ws || (!isBackendMode() && appId === HERO_STAFF_APP_ID)) return ws;

  const isNowCityStage =
    currentReviewStage === 'CITY' || currentReviewStage === 'COMPLETED';
  if (isNowCityStage && ws.reviewStage === 'SCHOOL') {
    const cleanHistory = (ws.historyEvents || []).filter(
      (ev) =>
        ev.id !== 'ev-1' &&
        ev.id !== 'ev-2' &&
        ev.id !== 'ev-3' &&
        ev.actorName !== 'Nguyễn Thu Hà' &&
        ev.actorName !== 'Trần Hoàng Nam'
    );
    return {
      ...ws,
      reviewStage: 'CITY',
      completedAt: undefined,
      criterionCompletedMap: {},
      criterionConclusions: {},
      scopeRecords: {},
      historyEvents: cleanHistory,
    };
  }

  // A recalled workspace can have legacy completion flags without separate conclusions.
  if (cityReviewCycle && ws.reviewStage === 'CITY') return ws;

  const conclusions = { ...(ws.criterionConclusions || {}) };
  const completedMap = { ...(ws.criterionCompletedMap || {}) };
  const humanConclusionCount = Object.keys(conclusions).length;

  (['ethics', 'academic', 'physical', 'volunteer', 'integration'] as const).forEach(
    (cid) => {
      if (completedMap[cid] && !conclusions[cid]) {
        if (humanConclusionCount >= 3 || Boolean(ws.completedAt)) {
          conclusions[cid] = {
            criterionId: cid,
            stage: ws.reviewStage || 'SCHOOL',
            conclusion: 'pass',
            actorId: 'officer',
            actorName: 'Cán bộ xét duyệt',
            actorRole: 'Cán bộ xét duyệt',
            concludedAt: ws.completedAt || ws.lastReviewedAt || 'Hôm nay',
          };
        } else {
          delete completedMap[cid];
        }
      }
    }
  );

  const cleanHistory = (ws.historyEvents || []).filter(
    (ev) =>
      ev.id !== 'ev-1' &&
      ev.id !== 'ev-2' &&
      ev.id !== 'ev-3' &&
      ev.actorName !== 'Nguyễn Thu Hà' &&
      ev.actorName !== 'Trần Hoàng Nam'
  );

  return {
    ...ws,
    criterionConclusions: conclusions,
    criterionCompletedMap: completedMap,
    historyEvents: cleanHistory,
  };
}

export interface StaffWorkflowCoordinationOptions {
  initialStaffRole?: StaffRole;
  initialStaffUser?: StaffUser | null;
  initialStaffRouteId: StaffRouteId;
  initialOfficerScenarioId: OfficerDemoScenarioId;
  initialCommitteeScenarioId?: CommitteeDemoScenarioId;
  initialSchoolScenarioId?: SchoolDemoScenarioId;
  updateBrowserUrl: (path: string) => void;
  setViewMode: (
    mode:
      | 'public'
      | 'demo_launcher'
      | 'student_app'
      | 'staff_app'
      | 'collective_portal'
      | 'collective_login'
  ) => void;
  setIsDemoActive: (active: boolean) => void;
  incrementScenarioResetKey: () => void;
  applyPrototypeScenario: (
    nextScenarioId: PrototypeScenarioId,
    options?: { navigateToDefaultScreen?: boolean; preserveUrl?: boolean }
  ) => void;
  setPrototypeScenarioId: (id: PrototypeScenarioId) => void;
  setHomeScenario: (id: HomeDevScenarioId) => void;
  setAppSubmissionState: (state: ApplicationSubmissionState) => void;
  setSharedApplication?: React.Dispatch<React.SetStateAction<StudentApplicationData>>;
  isActive?: boolean;
}

export function useStaffWorkflowCoordination({
  initialStaffRole,
  initialStaffUser,
  initialStaffRouteId,
  initialOfficerScenarioId,
  initialCommitteeScenarioId,
  initialSchoolScenarioId,
  updateBrowserUrl,
  setViewMode,
  setIsDemoActive,
  incrementScenarioResetKey,
  applyPrototypeScenario,
  setPrototypeScenarioId,
  setHomeScenario,
  setAppSubmissionState,
  setSharedApplication,
  isActive = true,
}: StaffWorkflowCoordinationOptions) {
  const [staffUser, setStaffUser] = useState<StaffUser>(
    () =>
      initialStaffUser ||
      STAFF_DEMO_USERS[initialStaffRole || 'CITY_OFFICER']
  );

  useEffect(() => {
    if (!isActive || !staffUser) return;
    const current = getApiActorContext();
    const isSchoolRole = staffUser.primaryRole === 'SCHOOL_OFFICER';
    const expectedUnitId = isSchoolRole
      ? staffUser.schoolReviewUnitId || 'unit-udn'
      : undefined;
    const unitMismatch = isSchoolRole
      ? current?.unitId !== expectedUnitId
      : Boolean(current?.unitId && current.unitId !== 'unit-city');
    const hasRealJwtToken = Boolean(
      current?.token && !current.token.startsWith('staff-token-')
    );
    if (
      !current ||
      current.userId !== staffUser.id ||
      current.role !== staffUser.primaryRole ||
      unitMismatch
    ) {
      setApiActorContext({
        userId: staffUser.id || (isSchoolRole ? 'staff-sch-udn' : 'staff-off-nam'),
        userName: staffUser.fullName,
        userEmail:
          staffUser.email || (isSchoolRole ? 'canbo.udn@udn.vn' : 'canbo.thanhpho@hsvdanang.vn'),
        role: staffUser.primaryRole || 'CITY_OFFICER',
        unitId: isSchoolRole ? expectedUnitId : current?.unitId,
        token:
          hasRealJwtToken || (current?.userId === staffUser.id && current?.token)
            ? current!.token
            : `staff-token-${staffUser.id || (isSchoolRole ? 'staff-sch-udn' : 'staff-off-nam')}`,
      });
    }
  }, [staffUser, isActive]);
  const [staffRouteId, setStaffRouteId] =
    useState<StaffRouteId>(initialStaffRouteId);
  const [activeOfficerScenarioId, setActiveOfficerScenarioId] =
    useState<OfficerDemoScenarioId>(initialOfficerScenarioId);
  const [activeCommitteeScenarioId, setActiveCommitteeScenarioId] =
    useState<CommitteeDemoScenarioId>(
      initialCommitteeScenarioId || DEFAULT_COMMITTEE_SCENARIO_ID
    );
  const [activeSchoolScenarioId, setActiveSchoolScenarioId] =
    useState<SchoolDemoScenarioId>(
      initialSchoolScenarioId || 'B_school_under_review'
    );
  const [initialTarget] = useState(() =>
    typeof window === 'undefined' ? null : parseStaffUrlPath(window.location.pathname)
  );
  const [selectedStaffAppId, setSelectedStaffAppId] = useState<string>(() =>
    initialTarget?.routeId === 'application_review' && initialTarget.applicationId
      ? initialTarget.applicationId : isBackendMode() ? '' : HERO_STAFF_APP_ID
  );
  const [programReviewLoad, setProgramReviewLoad] = useState<'loading' | 'error' | null>(() =>
    isActive && isBackendMode() && initialTarget?.applicationId &&
    (initialTarget.routeId === 'collective_review' || initialTarget.routeId === 'white_bird_review')
      ? 'loading' : null
  );

  const initialHeroOfficerBundle = useMemo(
    () => buildOfficerScenarioBundle(initialOfficerScenarioId),
    [initialOfficerScenarioId]
  );

  const initialCommitteeBundle = useMemo(
    () =>
      buildCommitteeScenarioBundle(
        initialCommitteeScenarioId || DEFAULT_COMMITTEE_SCENARIO_ID,
        INITIAL_STAFF_APPLICATIONS
      ),
    [initialCommitteeScenarioId]
  );

  const [staffApplications, setStaffApplications] = useState<
    StaffApplicationRecord[]
  >(() => {
    if (isBackendMode()) {
      const persisted =
        loadPersistedStaffApplications<StaffApplicationRecord[]>() || [];
      return persisted.map((app) => ({
        ...app,
        criteriaReview: normalizeCriteriaReviewArray(app.criteriaReview),
      }));
    }
    if (initialStaffRole === 'CITY_COMMITTEE') {
      return initialCommitteeBundle.updatedApplications;
    }
    const cloned = JSON.parse(
      JSON.stringify(INITIAL_STAFF_APPLICATIONS)
    ) as StaffApplicationRecord[];
    return cloned.map((app) =>
      app.applicationId === HERO_STAFF_APP_ID
        ? {
            ...app,
            workflowStatus: initialHeroOfficerBundle.staffWorkflowStatus,
            assignment: app.assignment
              ? {
                  ...app.assignment,
                  status: initialHeroOfficerBundle.assignmentStatus,
                }
              : app.assignment,
            latestOperationalNote:
              initialHeroOfficerBundle.latestOperationalNote,
          }
        : app
    );
  });

  const [committeeCasesMap, setCommitteeCasesMap] = useState<
    Record<string, CommitteeCaseDetail>
  >(() => (isBackendMode() ? {} : initialCommitteeBundle.committeeCasesMap));

  useEffect(() => {
    if (!isBackendMode()) return;
    setCommitteeCasesMap((prev) => {
      let changed = false;
      const next: Record<string, CommitteeCaseDetail> = { ...prev };
      for (const app of staffApplications) {
        if (!isInCommitteeScope(app)) {
          if (next[app.applicationId]) {
            delete next[app.applicationId];
            changed = true;
          }
          continue;
        }
        if (!next[app.applicationId]) {
          next[app.applicationId] = buildDefaultCommitteeCase(app);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [staffApplications]);

  const [staffNotifications, setStaffNotifications] = useState<
    StaffNotificationItem[]
  >(() =>
    isBackendMode()
      ? []
      : JSON.parse(JSON.stringify(INITIAL_STAFF_NOTIFICATIONS))
  );

  const [officerStudentAppMap, setOfficerStudentAppMap] = useState<
    Record<string, StudentApplicationData>
  >(() => {
    const persisted =
      loadPersistedOfficerStudentApps<Record<string, StudentApplicationData>>();
    if (isBackendMode()) {
      return persisted || {};
    }
    return {
      ...initialCommitteeBundle.studentApplicationsMap,
      [HERO_STAFF_APP_ID]: initialHeroOfficerBundle.studentApp,
      ...(persisted || {}),
    };
  });

  const [officerWorkspaceMap, setOfficerWorkspaceMap] = useState<
    Record<string, ApplicationReviewWorkspaceState>
  >(() => {
    const persisted =
      loadPersistedOfficerWorkspaces<
        Record<string, ApplicationReviewWorkspaceState>
      >();
    if (isBackendMode()) {
      if (!persisted) return {};
      const cleaned: Record<string, ApplicationReviewWorkspaceState> = {};
      Object.entries(persisted).forEach(([appId, ws]) => {
        cleaned[appId] = sanitizeBackendWorkspace(appId, ws);
      });
      return cleaned;
    }
    return {
      [HERO_STAFF_APP_ID]: initialHeroOfficerBundle.workspaceState,
      ...(persisted || {}),
    };
  });

  useEffect(() => {
    if (!isBackendMode() || !isActive) return;
    const cityOfficer = staffUser.primaryRole === 'CITY_OFFICER';
    if (cityOfficer && staffRouteId === 'application_review') return;
    let cancelled = false;
    const opening = programReviewLoad === 'loading' ? initialTarget : null;
    if (cityOfficer && opening?.applicationId && opening.routeId === staffRouteId &&
        (opening.routeId === 'collective_review' || opening.routeId === 'white_bird_review')) {
      const actor = getApiActorContext();
      void loadCityProgramReview(opening.routeId, opening.applicationId).then((review) => {
        if (cancelled) return;
        if (getApiActorContext()?.userId !== actor?.userId) throw new Error('Phiên đăng nhập đã thay đổi.');
        if (review.route === 'collective_review') cacheCollectiveApplication(review.app);
        else cacheWhiteBirdApplication(review.app);
        setProgramReviewLoad(null);
      }).catch(() => { if (!cancelled) setProgramReviewLoad('error'); });
      return () => { cancelled = true; };
    }
    const services = resolveDomainServices();

    services.individual
      .listApplications(cityOfficer ? 'city-queue' : undefined)
      .then(async (rawRecords) => {
        if (cancelled || !Array.isArray(rawRecords)) return;
        const records = rawRecords.map((rec) => ({
          ...rec,
          criteriaReview: normalizeCriteriaReviewArray(rec.criteriaReview),
        }));
        setStaffApplications(records);
        savePersistedStaffApplications(records);

        if (cityOfficer) return;

        const backendWorkspaces: Record<string, ApplicationReviewWorkspaceState> =
          {};
        const inlineStudentApps: Record<string, StudentApplicationData> = {};
        records.forEach((rec) => {
          const remoteWs = (rec as any).workspaceState as
            | ApplicationReviewWorkspaceState
            | undefined;
          if (remoteWs && remoteWs.applicationId) {
            backendWorkspaces[rec.applicationId] = sanitizeBackendWorkspace(
              rec.applicationId,
              remoteWs,
              rec.currentReviewStage,
              rec.cityReviewCycle
            );
          }
          const inlineStuApp = (rec as any).studentApplication as
            | StudentApplicationData
            | undefined;
          if (inlineStuApp && inlineStuApp.applicationId) {
            inlineStudentApps[rec.applicationId] = inlineStuApp;
          }
        });
        const validAppIds = new Set(records.map((r) => r.applicationId));
        if (Object.keys(inlineStudentApps).length > 0) {
          setOfficerStudentAppMap((prev) => {
            const next: Record<string, StudentApplicationData> = {};
            for (const [k, v] of Object.entries(prev)) {
              if (validAppIds.has(k)) next[k] = v;
            }
            for (const [id, app] of Object.entries(inlineStudentApps)) {
              next[id] = mergeStaffApplicantSnapshot(prev[id], app);
            }
            savePersistedOfficerStudentApps(next);
            return next;
          });
        }
        setOfficerWorkspaceMap((prev) => {
          if (records.length === 0) {
            savePersistedOfficerWorkspaces({});
            return {};
          }
          const prunedPrev: Record<string, ApplicationReviewWorkspaceState> = {};
          for (const [k, v] of Object.entries(prev)) {
            if (validAppIds.has(k)) prunedPrev[k] = v;
          }
          const next: Record<string, ApplicationReviewWorkspaceState> = {
            ...prunedPrev,
            ...backendWorkspaces,
          };
          records.forEach((rec) => {
            if (next[rec.applicationId]) {
              next[rec.applicationId] = sanitizeBackendWorkspace(
                rec.applicationId,
                next[rec.applicationId],
                rec.currentReviewStage,
                rec.cityReviewCycle
              );
            }
          });
          savePersistedOfficerWorkspaces(next);
          return next;
        });

        setCommitteeCasesMap((prev) => {
          const nextCases: Record<string, CommitteeCaseDetail> = {};
          for (const rec of records) {
            if (isInCommitteeScope(rec)) {
              const built = buildDefaultCommitteeCase(rec);
              const existing = prev[rec.applicationId];
              nextCases[rec.applicationId] = existing
                ? {
                    ...built,
                    committeeNotes:
                      existing.committeeNotes?.length > 0
                        ? existing.committeeNotes
                        : built.committeeNotes,
                  }
                : built;
            }
          }
          return nextCases;
        });

        if (records.length > 0) {
          setSelectedStaffAppId((prev) =>
            records.some((r) => r.applicationId === prev)
              ? prev
              : records[0].applicationId
          );
        } else {
          setSelectedStaffAppId('');
          setOfficerStudentAppMap({});
          savePersistedOfficerStudentApps({});
        }

        const fetchedStudentMap: Record<string, StudentApplicationData> = {
          ...inlineStudentApps,
        };
        await Promise.all(
          records.map(async (rec) => {
            if (fetchedStudentMap[rec.applicationId]) return;
            try {
              const studentApp = await services.individual.getStudentApplication(
                rec.applicationId
              );
              if (studentApp && studentApp.applicationId) {
                fetchedStudentMap[rec.applicationId] = studentApp;
              }
            } catch {
              // Ignore 404 for records without student-view
            }
          })
        );
        if (!cancelled && Object.keys(fetchedStudentMap).length > 0) {
          setOfficerStudentAppMap((prev) => {
            const next: Record<string, StudentApplicationData> = {};
            for (const [k, v] of Object.entries(prev)) {
              if (validAppIds.has(k)) next[k] = v;
            }
            for (const [id, app] of Object.entries(fetchedStudentMap)) {
              next[id] = mergeStaffApplicantSnapshot(prev[id], app);
            }
            savePersistedOfficerStudentApps(next);
            return next;
          });
        }
      })
      .catch(() => {});

    const cityCanReadCollective = ['CITY_MANAGER', 'CITY_OFFICER', 'CITY_COMMITTEE', 'ADMIN'].includes(staffUser.primaryRole);
    void loadCollectiveReviewQueue(cityCanReadCollective).then((records) => {
      if (cancelled) return;
      if (records) hydrateCollectiveStore(records);
      if (opening?.routeId === 'collective_review') {
        const found = records?.some((app) => app.id === opening.applicationId && isCollectiveCityEligible(app));
        setProgramReviewLoad(found ? null : 'error');
      }
    });

    const openingAward = opening?.routeId === 'white_bird_review';
    void hydrateWhiteBirdStore({ requireRemote: openingAward }).then((records) => {
      if (cancelled || !openingAward) return;
      const found = records.some((app) => app.id === opening.applicationId && isWhiteBirdCityEligible(app));
      setProgramReviewLoad(found ? null : 'error');
    });

    return () => {
      cancelled = true;
    };
  }, [
    isActive,
    staffUser.id,
    staffUser.primaryRole,
    staffUser.schoolReviewUnitId,
    staffRouteId,
  ]);

  const handleApplyOfficerScenario = useCallback(
    (
      officerScenarioId: OfficerDemoScenarioId,
      options?: { openRoute?: StaffRouteId; preserveUrl?: boolean }
    ) => {
      const bundle = buildOfficerScenarioBundle(officerScenarioId);
      setActiveOfficerScenarioId(officerScenarioId);
      setStaffUser(STAFF_DEMO_USERS.CITY_OFFICER);
      setSelectedStaffAppId(HERO_STAFF_APP_ID);

      setOfficerStudentAppMap((prev) => ({
        ...prev,
        [HERO_STAFF_APP_ID]: bundle.studentApp,
      }));
      setOfficerWorkspaceMap((prev) => ({
        ...prev,
        [HERO_STAFF_APP_ID]: bundle.workspaceState,
      }));

      setStaffApplications((prev) =>
        prev.map((app) => {
          if (app.applicationId !== HERO_STAFF_APP_ID) return app;
          const activeSupp = bundle.workspaceState.supplementRequests.find(
            (r) => r.staffStatus === 'waiting_student'
          );
          const returnedSupp = bundle.workspaceState.supplementRequests.find(
            (r) => r.staffStatus === 'student_returned'
          );
          return {
            ...app,
            workflowStatus: bundle.staffWorkflowStatus,
            assignment: {
              applicationId: app.applicationId,
              officerId: 'staff-off-nam',
              officerName: 'Trần Hoàng Nam',
              assignedAt: '13/10/2026 · 08:45',
              assignedBy: 'Nguyễn Thu Hà',
              status: bundle.assignmentStatus,
            },
            latestOperationalNote: bundle.latestOperationalNote,
            reviewedCriteriaCount: Object.values(
              bundle.workspaceState.criterionCompletedMap
            ).filter(Boolean).length,
            supplementSummary: activeSupp
              ? {
                  requestCount:
                    bundle.workspaceState.supplementRequests.length || 1,
                  activeStatus: 'waiting_student',
                  latestRequest: {
                    ...activeSupp,
                    staffStatus: 'waiting_student',
                  },
                }
              : returnedSupp
              ? {
                  requestCount:
                    bundle.workspaceState.supplementRequests.length || 1,
                  activeStatus: 'student_returned',
                  latestRequest: {
                    ...returnedSupp,
                    staffStatus: 'student_returned',
                  },
                }
              : {
                  requestCount: bundle.workspaceState.supplementRequests.length,
                  activeStatus: null,
                },
          };
        })
      );

      const targetRoute = options?.openRoute || 'application_review';
      setStaffRouteId(targetRoute);
      setViewMode('staff_app');
      setIsDemoActive(true);
      incrementScenarioResetKey();

      savePersistedDemoSession({
        viewMode: 'staff_app',
        isDemoActive: true,
      });

      if (!options?.preserveUrl) {
        updateBrowserUrl(
          targetRoute === 'application_review'
            ? `/staff/applications/${HERO_STAFF_APP_ID}`
            : '/staff/applications'
        );
      }

      if (typeof window !== 'undefined') {
        window.scrollTo({ top: 0, behavior: 'instant' });
      }
    },
    [updateBrowserUrl, setViewMode, setIsDemoActive, incrementScenarioResetKey]
  );

  const handleApplySchoolScenario = useCallback(
    (
      schoolScenarioId: SchoolDemoScenarioId,
      options?: { openRoute?: StaffRouteId }
    ) => {
      setActiveSchoolScenarioId(schoolScenarioId);
      setStaffUser(STAFF_DEMO_USERS.SCHOOL_OFFICER);
      setSelectedStaffAppId(HERO_STAFF_APP_ID);

      const scenarioCfg = SCHOOL_DEMO_SCENARIOS.find(
        (s) => s.id === schoolScenarioId
      );
      const schoolStatus = scenarioCfg?.schoolStatus || 'under_review';

      const schoolWorkspace = buildWorkspaceForSchoolScenario(
        schoolScenarioId,
        HERO_STAFF_APP_ID
      );
      const schoolStudentApp =
        buildStudentApplicationForSchoolScenario(schoolScenarioId);

      setOfficerWorkspaceMap((prev) => ({
        ...prev,
        [HERO_STAFF_APP_ID]: schoolWorkspace,
      }));

      setOfficerStudentAppMap((prev) => ({
        ...prev,
        [HERO_STAFF_APP_ID]: schoolStudentApp,
      }));

      setStaffApplications((prev) =>
        prev.map((app) => {
          if (app.applicationId === HERO_STAFF_APP_ID) {
            return {
              ...app,
              currentReviewStage:
                schoolStatus === 'forwarded_to_city' ? 'CITY' : 'SCHOOL',
              schoolPreliminaryStatus: schoolStatus,
              latestOperationalNote:
                scenarioCfg?.description || app.latestOperationalNote,
              schoolReviewSummary: {
                ...(app.schoolReviewSummary || {
                  schoolReviewUnitId: 'unit-udn',
                  schoolReviewUnitName: 'Đại học Đà Nẵng',
                  isForwardedToCity: false,
                  reviewedCriteriaCount: 2,
                  totalCriteriaCount: 5,
                }),
                status: schoolStatus,
                isForwardedToCity: schoolStatus === 'forwarded_to_city',
              },
            };
          }
          return app;
        })
      );

      const targetRoute: StaffRouteId =
        options?.openRoute ||
        (schoolScenarioId === 'A_school_pending_intake' ||
        schoolScenarioId === 'B_school_under_review' ||
        schoolScenarioId === 'C_school_multiple_declarations' ||
        schoolScenarioId === 'D_school_supplement_requested' ||
        schoolScenarioId === 'E_school_supplement_returned' ||
        schoolScenarioId === 'F_school_needs_consideration' ||
        schoolScenarioId === 'G_school_ready_to_complete' ||
        schoolScenarioId === 'H_school_completed' ||
        schoolScenarioId === 'I_school_forwarded_history'
          ? 'application_review'
          : 'school_applications');

      setStaffRouteId(targetRoute);
      setViewMode('staff_app');
      setIsDemoActive(true);
      incrementScenarioResetKey();

      savePersistedDemoSession({
        viewMode: 'staff_app',
        isDemoActive: true,
      });

      updateBrowserUrl(
        targetRoute === 'application_review'
          ? `/staff/applications/${HERO_STAFF_APP_ID}`
          : targetRoute === 'school_overview'
          ? '/staff/school'
          : `/staff/school/${targetRoute.replace('school_', '')}`
      );

      if (typeof window !== 'undefined') {
        window.scrollTo({ top: 0, behavior: 'instant' });
      }
    },
    [updateBrowserUrl, setViewMode, setIsDemoActive, incrementScenarioResetKey]
  );

  const handleOpenSchoolQueue = useCallback(() => {
    setStaffUser(STAFF_DEMO_USERS.SCHOOL_OFFICER);
    setStaffRouteId('school_overview');
    setViewMode('staff_app');
    setIsDemoActive(true);
    savePersistedDemoSession({
      viewMode: 'staff_app',
      isDemoActive: true,
    });
    updateBrowserUrl('/staff/school');
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'instant' });
    }
  }, [updateBrowserUrl, setViewMode, setIsDemoActive]);

  const handleOpenOfficerQueue = useCallback(() => {
    setStaffUser(STAFF_DEMO_USERS.CITY_OFFICER);
    setStaffRouteId('applications');
    setViewMode('staff_app');
    setIsDemoActive(true);
    savePersistedDemoSession({
      viewMode: 'staff_app',
      isDemoActive: true,
    });
    updateBrowserUrl('/staff/applications');
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'instant' });
    }
  }, [updateBrowserUrl, setViewMode, setIsDemoActive]);

  const handleReloadOfficerWorkspace = useCallback(async (applicationId: string, signal?: AbortSignal) => {
    const actor = getApiActorContext();
    const applicationPath = `/api/v2/portal/individual/applications/${encodeURIComponent(applicationId)}`;
    const { data } = await apiRequest<{
      data: {
        record: StaffApplicationRecord | null;
        workspace: ApplicationReviewWorkspaceState | null;
        studentApplication: StudentApplicationData | null;
      };
    }>(`${applicationPath}/review-workspace${actor?.role === 'CITY_OFFICER' ? '?view=compact' : ''}`);
    if (signal?.aborted) return;
    if (getApiActorContext()?.userId !== actor?.userId) {
      throw new Error('Phiên đăng nhập đã thay đổi. Vui lòng mở lại hồ sơ.');
    }
    if (data?.record?.applicationId !== applicationId || !data.studentApplication) {
      throw new Error('Không thể tải phiên bản hồ sơ SV5T hiện tại.');
    }
    const record = { ...data.record, criteriaReview: normalizeCriteriaReviewArray(data.record.criteriaReview) };
    const studentApplication = data.studentApplication;
    const workspace: ApplicationReviewWorkspaceState = data.workspace
      ? sanitizeBackendWorkspace(applicationId, data.workspace, record.currentReviewStage, record.cityReviewCycle)
      : {
          ...buildFallbackBundleForStaffRecord(record).workspaceState,
          reviewStage: isIndividualAtCityForReview(record) ? 'CITY' : 'SCHOOL',
          reviewUnitId: record.schoolReviewUnitId,
        };
    setStaffApplications((prev) => {
      const next = prev.some((item) => item.applicationId === applicationId)
        ? prev.map((item) => item.applicationId === applicationId ? record : item)
        : [...prev, record];
      savePersistedStaffApplications(next);
      return next;
    });
    setOfficerStudentAppMap((prev) => {
      const next = { ...prev, [applicationId]: mergeStaffApplicantSnapshot(prev[applicationId], studentApplication) };
      savePersistedOfficerStudentApps(next);
      return next;
    });
    setOfficerWorkspaceMap((prev) => {
      const next = { ...prev, [applicationId]: workspace };
      savePersistedOfficerWorkspaces(next);
      return next;
    });

    if (actor?.role === 'CITY_OFFICER') {
      void apiRequest<{ data: Pick<StudentApplicationData,
        'applicationId' | 'submittedRevision' | 'updatedAt' | 'reviewStage' | 'student' |
        'applicantProfileSnapshot' | 'trainingInstitutionName' | 'supplementRequests'
      > }>(`${applicationPath}/student-view?view=review-profile`).then(({ data: studentView }) => {
        if (signal?.aborted || getApiActorContext()?.userId !== actor.userId ||
            studentView?.applicationId !== applicationId) return;
        setOfficerStudentAppMap((prev) => {
          const current = prev[applicationId];
          if (!current || current.reviewStage !== studentView.reviewStage ||
              current.submittedRevision !== studentView.submittedRevision ||
              current.updatedAt !== studentView.updatedAt) return prev;
          const next = {
            ...prev,
            [applicationId]: {
              ...current,
              student: studentView.student,
              applicantProfileSnapshot: studentView.applicantProfileSnapshot,
              trainingInstitutionName: studentView.trainingInstitutionName,
              supplementRequests: studentView.supplementRequests,
            },
          };
          savePersistedOfficerStudentApps(next);
          return next;
        });
      }).catch(() => {});
    }
  }, []);

  const handleOpenStaffApplicationReview = useCallback(
    (applicationId: string) => {
      setSelectedStaffAppId(applicationId);
      const cityOfficer = isBackendMode() && staffUser.primaryRole === 'CITY_OFFICER';
      const record = staffApplications.find(
        (a) => a.applicationId === applicationId
      );
      if (record && !cityOfficer) {
        const existingWs = officerWorkspaceMap[applicationId];
        if (!existingWs) {
          const fallback = buildFallbackBundleForStaffRecord(record);
          if (staffUser.primaryRole === 'SCHOOL_OFFICER') {
            fallback.workspaceState.reviewStage = 'SCHOOL';
            fallback.workspaceState.reviewUnitId =
              staffUser.schoolReviewUnitId || 'unit-udn';
          }
          setOfficerStudentAppMap((prev) => {
            const existing = prev[applicationId];
            const inlineApp = (record as StaffApplicationRecord & { studentApplication?: StudentApplicationData }).studentApplication;
            if (isBackendMode() && inlineApp) {
              return { ...prev, [applicationId]: mergeStaffApplicantSnapshot(existing, inlineApp) };
            }
            const baseApp = existing || fallback.studentApp;
            const resolvedOtherAchievements =
              Array.isArray(baseApp?.otherAchievements) &&
              baseApp.otherAchievements.length > 0
                ? baseApp.otherAchievements
                : Array.isArray(fallback.studentApp?.otherAchievements) &&
                  fallback.studentApp.otherAchievements.length > 0
                ? fallback.studentApp.otherAchievements
                : Array.isArray((record as any)?.studentApplication?.otherAchievements)
                ? (record as any).studentApplication.otherAchievements
                : [];
            return {
              ...prev,
              [applicationId]: {
                ...baseApp,
                otherAchievements: resolvedOtherAchievements,
              },
            };
          });
          setOfficerWorkspaceMap((prev) => ({
            ...prev,
            [applicationId]: fallback.workspaceState,
          }));
        } else if (
          (record.currentReviewStage === 'CITY' ||
            record.currentReviewStage === 'COMPLETED' ||
            (staffUser.primaryRole === 'CITY_OFFICER' && isIndividualAtCityForReview(record))) &&
          existingWs.reviewStage === 'SCHOOL'
        ) {
          setOfficerWorkspaceMap((prev) => {
            const next = {
              ...prev,
              [applicationId]: sanitizeBackendWorkspace(
                applicationId,
                existingWs,
                'CITY'
              ),
            };
            savePersistedOfficerWorkspaces(next);
            return next;
          });
        }
      }
      if (isBackendMode() && staffUser.primaryRole === 'SCHOOL_OFFICER') {
        void handleReloadOfficerWorkspace(applicationId).catch(() => {});
      } else if (isBackendMode() && !cityOfficer) {
        resolveDomainServices()
          .individual.getStudentApplication(applicationId)
          .then((studentApp) => {
            if (studentApp && studentApp.applicationId) {
              setOfficerStudentAppMap((prev) => {
                const next = {
                  ...prev,
                  [applicationId]: mergeStaffApplicantSnapshot(prev[applicationId], studentApp),
                };
                savePersistedOfficerStudentApps(next);
                return next;
              });
            }
          })
          .catch(() => {});
      }
      setStaffRouteId('application_review');
      updateBrowserUrl(getPathForStaffRoute('application_review', applicationId));
      if (typeof window !== 'undefined') {
        window.scrollTo({ top: 0, behavior: 'instant' });
      }
    },
    [staffApplications, officerWorkspaceMap, staffUser, updateBrowserUrl, handleReloadOfficerWorkspace]
  );

  const handleMutateOfficerWorkspace = useCallback<
    React.ComponentProps<typeof OfficerReviewWorkspace>['onMutateWorkspaceState']
  >(
    async (updater, options) => {
      const targetRecord =
        staffApplications.find((a) => a.applicationId === selectedStaffAppId) ||
        staffApplications[0];
      const recallReason = options?.recallReason;
      if (recallReason && (staffUser.primaryRole !== 'CITY_OFFICER' || targetRecord?.applicationId !== selectedStaffAppId)) {
        throw new Error('Không thể thu hồi hồ sơ này. Vui lòng tải lại.');
      }
      if (staffUser.primaryRole === 'CITY_OFFICER' &&
          (!targetRecord || !isIndividualAtCityForReview(targetRecord))) {
        throw new Error('Hồ sơ chưa được chuyển lên Thành phố.');
      }
      const appId = targetRecord?.applicationId || selectedStaffAppId;
      const fallbackBundle = targetRecord
        ? buildFallbackBundleForStaffRecord(targetRecord)
        : initialHeroOfficerBundle;
      const currentWorkspace =
        officerWorkspaceMap[appId] || fallbackBundle.workspaceState;
      const rawCurrentStudentApp =
        officerStudentAppMap[appId] || fallbackBundle.studentApp;
      const fallbackOtherAchievements =
        (targetRecord as any)?.studentApplication?.otherAchievements ||
        fallbackBundle.studentApp?.otherAchievements;
      const currentStudentApp =
        rawCurrentStudentApp &&
        !rawCurrentStudentApp.submittedRevision &&
        (!Array.isArray(rawCurrentStudentApp.otherAchievements) ||
          rawCurrentStudentApp.otherAchievements.length === 0) &&
        Array.isArray(fallbackOtherAchievements) &&
        fallbackOtherAchievements.length > 0
          ? {
              ...rawCurrentStudentApp,
              otherAchievements: fallbackOtherAchievements,
            }
          : rawCurrentStudentApp;

      const result = updater(currentWorkspace, currentStudentApp);
      let effectiveNextStudentApp: StudentApplicationData | undefined = result.nextStudentApp
        ? {
            ...result.nextStudentApp,
            otherAchievements:
              Array.isArray(result.nextStudentApp.otherAchievements) &&
              result.nextStudentApp.otherAchievements.length > 0
                ? result.nextStudentApp.otherAchievements
                : currentStudentApp?.otherAchievements || [],
          }
        : undefined;

      const completedCount = Object.values(
        result.nextWorkspace.criterionCompletedMap || {}
      ).filter(Boolean).length;
      const waitingSupp = (result.nextWorkspace.supplementRequests || []).find(
        (r) => r.status === 'active' && r.staffStatus === 'waiting_student'
      );
      const returnedSupp = (result.nextWorkspace.supplementRequests || []).find(
        (r) => r.status === 'active' && r.staffStatus === 'student_returned'
      );

      let confirmedSchoolReview: StaffApplicationRecord | undefined;
      let confirmedCityReview: (StaffApplicationRecord & { workspaceState?: ApplicationReviewWorkspaceState }) | undefined;
      const nextSchoolStatus =
        result.nextSchoolPreliminaryStatus ||
        (staffUser.primaryRole === 'SCHOOL_OFFICER'
          ? result.nextStaffStatus === 'review_completed'
            ? 'preliminary_completed'
            : result.nextStaffStatus === 'supplement_requested'
            ? 'supplement_requested'
            : result.nextStaffStatus === 'under_review' &&
              (!targetRecord?.schoolPreliminaryStatus ||
                targetRecord.schoolPreliminaryStatus === 'pending_intake')
            ? 'under_review'
            : targetRecord?.schoolPreliminaryStatus
          : targetRecord?.schoolPreliminaryStatus);

      if (isBackendMode()) {
        const currentActor = getApiActorContext();
        const targetStaffToken = (staffUser as any).token ||
          currentActor?.token ||
          `staff-token-${staffUser.id || (staffUser.primaryRole === 'SCHOOL_OFFICER' ? 'staff-sch-udn' : 'staff-off-nam')}`;
        const staffActor = {
          userId: staffUser.id || (staffUser.primaryRole === 'SCHOOL_OFFICER' ? 'staff-sch-udn' : 'staff-off-nam'),
          userName: staffUser.fullName,
          userEmail: staffUser.email,
          role: staffUser.primaryRole,
          unitId: staffUser.schoolReviewUnitId,
          token: targetStaffToken,
        };
        const version = {
          expectedSubmittedRevision: currentStudentApp.submittedRevision ?? 1,
          expectedCityReviewCycle: targetRecord.cityReviewCycle ?? 0,
        };
        const saveReview = apiRequest<{
          success: boolean;
          data: StaffApplicationRecord & {
            workspaceState?: ApplicationReviewWorkspaceState;
            studentApplication?: StudentApplicationData;
          };
        }>(
          `/api/v2/portal/individual/applications/${encodeURIComponent(appId)}/${recallReason ? 'recall' : 'review-workspace'}`,
          {
            method: recallReason ? 'POST' : 'PUT',
            body: recallReason ? { ...version, reason: recallReason } : {
              ...version,
              workspaceState: result.nextWorkspace,
              workflowStatus: result.nextStaffStatus,
              schoolPreliminaryStatus: nextSchoolStatus,
              assignmentStatus: result.nextAssignmentStatus,
              latestOperationalNote: result.nextOperationalNote,
              studentSupplementCreated: result.studentSupplementCreated,
              studentApplication: effectiveNextStudentApp,
            },
            actor: staffActor,
          }
        );
        const isSchoolReview = staffUser.primaryRole === 'SCHOOL_OFFICER';
        const explicitlyCompletesCityReview = !isSchoolReview && result.nextStaffStatus === 'review_completed';
        if (recallReason || isSchoolReview || options?.cityWrite === 'confirmed') {
          const saved = await saveReview;
          const latestActor = getApiActorContext();
          if (latestActor?.userId !== currentActor?.userId || latestActor?.role !== currentActor?.role) {
            throw new Error('Phiên đăng nhập đã thay đổi. Vui lòng mở lại hồ sơ.');
          }
          const startsReview = !currentWorkspace.hasStartedReview && result.nextWorkspace.hasStartedReview;
          if (!saved.success || saved.data?.applicationId !== appId ||
              (startsReview && !saved.data.workspaceState?.hasStartedReview) ||
              (explicitlyCompletesCityReview && !['review_completed', 'needs_committee_review'].includes(saved.data.workflowStatus))) {
            throw new Error('Máy chủ chưa xác nhận thao tác xét duyệt.');
          }
          if (recallReason) {
            if (saved.data.workflowStatus !== 'under_review' || !saved.data.workspaceState ||
                saved.data.workspaceState.completedAt || saved.data.committeeSummary !== null ||
                !saved.data.studentApplication || saved.data.cityReviewCycle !== version.expectedCityReviewCycle + 1) {
              throw new Error('Máy chủ chưa xác nhận thu hồi hồ sơ. Vui lòng tải lại.');
            }
            effectiveNextStudentApp = saved.data.studentApplication;
          }
          if (isSchoolReview) confirmedSchoolReview = saved.data;
          else confirmedCityReview = saved.data;
        } else {
          void saveReview.catch(() => {});
        }
      }

      setOfficerWorkspaceMap((prev) => {
        const next = {
          ...prev,
          [appId]: confirmedCityReview?.workspaceState || result.nextWorkspace,
        };
        savePersistedOfficerWorkspaces(next);
        return next;
      });

      if (effectiveNextStudentApp) {
        setOfficerStudentAppMap((prev) => {
          const next = {
            ...prev,
            [appId]: effectiveNextStudentApp,
          };
          savePersistedOfficerStudentApps(next);
          return next;
        });
        setSharedApplication?.(effectiveNextStudentApp);
      }

      setStaffApplications((prev) => {
        const nextApps = prev.map((app): StaffApplicationRecord => {
          if (app.applicationId !== appId) return app;
          if (confirmedCityReview) return { ...app, ...confirmedCityReview };
          const baseCriteriaReview = normalizeCriteriaReviewArray(
            app.criteriaReview
          );
          const nextCriteriaReview = baseCriteriaReview.map(({ conclusion: _previous, ...cr }) => {
            const cid = cr.criterionId;
            const cConc = result.nextWorkspace.criterionConclusions?.[cid];
            const hasWaiting = (
              result.nextWorkspace.supplementRequests || []
            ).some(
              (r) =>
                r.criterionId === cid &&
                r.status === 'active' &&
                r.staffStatus === 'waiting_student'
            );
            const hasReturned = (
              result.nextWorkspace.supplementRequests || []
            ).some(
              (r) =>
                r.criterionId === cid &&
                r.status === 'active' &&
                r.staffStatus === 'student_returned'
            );
            if (hasWaiting) {
              return {
                ...cr,
                status: 'needs_supplement' as const,
                noteSummary: waitingSupp?.message || cr.noteSummary,
              };
            }
            if (hasReturned) {
              return {
                ...cr,
                status: 'supplement_returned' as const,
                noteSummary:
                  (returnedSupp as { studentExplanation?: string } | undefined)
                    ?.studentExplanation ||
                  returnedSupp?.message ||
                  cr.noteSummary,
              };
            }
            if (cConc) {
              return {
                ...cr,
                conclusion: cConc.conclusion,
                status:
                  cConc.conclusion === 'fail'
                    ? ('needs_discussion' as const)
                    : ('reviewed' as const),
                noteSummary:
                  cConc.conclusion === 'fail'
                    ? `Không đạt${cConc.reason ? `: ${cConc.reason}` : ''}`
                    : cConc.reason || (staffUser.primaryRole === 'SCHOOL_OFFICER' ? cr.noteSummary : undefined) ||
                      'Đạt yêu cầu tiêu chí',
              };
            }
            if (result.nextWorkspace.criterionCompletedMap?.[cid]) {
              return {
                ...cr,
                status: 'reviewed' as const,
                noteSummary: cr.noteSummary || 'Đạt yêu cầu tiêu chí',
              };
            }
            return {
              ...cr,
              status: 'not_reviewed' as const,
              noteSummary: undefined,
            };
          });

          const isReopenedSchoolReview =
            staffUser.primaryRole === 'SCHOOL_OFFICER' &&
            nextSchoolStatus === 'under_review';
          const isCityReviewCompleted =
            staffUser.primaryRole !== 'SCHOOL_OFFICER' &&
            options?.cityWrite !== 'autosaveEvidenceNote' &&
            result.nextStaffStatus === 'review_completed';
          const flaggedCrit = nextCriteriaReview.find(
            (cr) =>
              cr.status === 'needs_discussion' ||
              (typeof cr.noteSummary === 'string' &&
                cr.noteSummary.startsWith('Không đạt'))
          );

          return {
            ...app,
            workflowStatus:
              isCityReviewCompleted && flaggedCrit
                ? 'needs_committee_review'
                : result.nextStaffStatus || app.workflowStatus,
            schoolPreliminaryStatus:
              nextSchoolStatus || app.schoolPreliminaryStatus,
            schoolRecommendation: isReopenedSchoolReview
              ? 'pending'
              : app.schoolRecommendation,
            assignment: app.assignment
              ? {
                  ...app.assignment,
                  status:
                    result.nextAssignmentStatus || app.assignment.status,
                }
              : app.assignment,
            latestOperationalNote:
              result.nextOperationalNote || app.latestOperationalNote,
            reviewedCriteriaCount: completedCount,
            criteriaReview: nextCriteriaReview,
            unitAmendmentNeedsRecheck: confirmedSchoolReview
              ? confirmedSchoolReview.unitAmendmentNeedsRecheck
              : app.unitAmendmentNeedsRecheck,
            committeeSummary: isCityReviewCompleted
              ? {
                  queueCategory: flaggedCrit
                    ? 'needs_committee_review'
                    : 'waiting_decision',
                  flaggedCriterionName: flaggedCrit?.criterionName,
                  officerSummaryNote:
                    result.nextOperationalNote ||
                    flaggedCrit?.noteSummary ||
                    'Đã hoàn tất thẩm định 05 tiêu chí · Trình Hội đồng xét chọn.',
                  submittedToCommitteeAt:
                    app.committeeSummary?.submittedToCommitteeAt || 'Vừa xong',
                }
              : recallReason ? null : app.committeeSummary,
            cityReviewCycle: recallReason ? (app.cityReviewCycle ?? 0) + 1 : app.cityReviewCycle,
            schoolReviewSummary:
              staffUser.primaryRole === 'SCHOOL_OFFICER' && app.schoolReviewSummary
                ? {
                    ...app.schoolReviewSummary,
                    status: nextSchoolStatus || app.schoolReviewSummary.status,
                    recommendation: isReopenedSchoolReview
                      ? 'pending'
                      : app.schoolReviewSummary.recommendation,
                    reviewedCriteriaCount: completedCount,
                  }
                : app.schoolReviewSummary,
            supplementSummary: waitingSupp
              ? {
                  requestCount:
                    result.nextWorkspace.supplementRequests.length || 1,
                  activeStatus: 'waiting_student',
                  latestRequest: {
                    ...waitingSupp,
                    staffStatus: 'waiting_student',
                  },
                }
              : returnedSupp
              ? {
                  requestCount:
                    result.nextWorkspace.supplementRequests.length || 1,
                  activeStatus: 'student_returned',
                  latestRequest: {
                    ...returnedSupp,
                    staffStatus: 'student_returned',
                  },
                }
              : app.supplementSummary
              ? {
                  ...app.supplementSummary,
                  activeStatus: null,
                }
              : undefined,
            studentApplication:
              effectiveNextStudentApp ||
              (app as any).studentApplication ||
              currentStudentApp,
          } as StaffApplicationRecord;
        });
        savePersistedStaffApplications(nextApps);
        return nextApps;
      });

      if (!isBackendMode()) {
        const hasWaitingSupp = result.nextWorkspace.supplementRequests.some(
          (r) => r.staffStatus === 'waiting_student'
        );
        if (
          result.nextStaffStatus === 'supplement_requested' ||
          hasWaitingSupp
        ) {
          setPrototypeScenarioId('supplement_required');
          setHomeScenario('state_h_supplement_active');
          setAppSubmissionState('supplement_required');
        } else if (result.nextStaffStatus === 'review_completed') {
          setPrototypeScenarioId('waiting_final');
          setHomeScenario('state_j_waiting_final');
          setAppSubmissionState('all_reviewed');
        }
      }
    },
    [
      selectedStaffAppId,
      staffApplications,
      officerWorkspaceMap,
      officerStudentAppMap,
      initialHeroOfficerBundle,
      staffUser.primaryRole,
      setPrototypeScenarioId,
      setHomeScenario,
      setAppSubmissionState,
    ]
  );

  const handleAssignOfficerInStaff = useCallback(
    (applicationId: string, officerId: string) => {
      const officer = CITY_REVIEW_OFFICERS.find((o) => o.id === officerId);
      if (!officer) return;

      if (applicationId.startsWith('COL-')) {
        const result = assignCityOfficer(
          applicationId,
          officer.id,
          officer.fullName,
          {
            name: staffUser.fullName,
            role: staffUser.roleLabel,
          }
        );

        if (isBackendMode()) {
          resolveDomainServices()
            .cityAssignment.assignCollectiveOfficer({
              applicationId,
              officerId: officer.id,
              assignmentNote: `Phân công thẩm định bởi ${staffUser.fullName}`,
              actor: {
                id: staffUser.id,
                name: staffUser.fullName,
                role: staffUser.primaryRole,
              },
            })
            .catch(() => {});
        }

        if (result.success) {
          setStaffNotifications((prev) => [
            {
              id: `notif-col-asg-${Date.now()}`,
              categoryLabel: 'Phân công hồ sơ tập thể',
              title: result.isReassignment
                ? 'Điều chỉnh phân công hồ sơ Tập thể'
                : 'Được phân công thẩm định hồ sơ Tập thể',
              summary: `${staffUser.fullName} đã phân công hồ sơ ${
                result.application?.collectiveName || applicationId
              } cho đồng chí.`,
              timestamp: 'Vừa xong',
              isUnread: true,
              tone: 'brand',
              targetRoute: 'applications',
              targetApplicationId: applicationId,
              targetRoles: ['CITY_OFFICER'],
            },
            ...prev,
          ]);
        }
        return;
      }

      if (isBackendMode()) {
        resolveDomainServices()
          .cityAssignment.assignIndividualOfficer({
            applicationId,
            officerId: officer.id,
            reason: `Phân công bởi ${staffUser.fullName}`,
            actor: {
              id: staffUser.id,
              name: staffUser.fullName,
              role: staffUser.primaryRole,
            },
          })
          .catch(() => {});
      }

      setStaffApplications((prev) => {
        const nextApps = prev.map((app) =>
          app.applicationId === applicationId
            ? {
                ...app,
                workflowStatus:
                  app.workflowStatus === 'unassigned'
                    ? 'assigned_not_started'
                    : app.workflowStatus,
                assignment: {
                  applicationId: app.applicationId,
                  officerId: officer.id,
                  officerName: officer.fullName,
                  assignedAt: 'Vừa xong',
                  assignedBy: staffUser.fullName,
                  status: 'not_started' as const,
                },
                latestOperationalNote: `Đã phân công cho ${officer.fullName}`,
              }
            : app
        );
        savePersistedStaffApplications(nextApps);
        return nextApps;
      });
    },
    [staffUser.id, staffUser.fullName, staffUser.roleLabel, staffUser.primaryRole]
  );

  const handleApplyCommitteeScenario = useCallback(
    (
      committeeScenarioId: CommitteeDemoScenarioId,
      options?: { openRoute?: StaffRouteId; preserveUrl?: boolean }
    ) => {
      const bundle = buildCommitteeScenarioBundle(
        committeeScenarioId,
        INITIAL_STAFF_APPLICATIONS
      );
      setActiveCommitteeScenarioId(committeeScenarioId);
      setStaffUser(STAFF_DEMO_USERS.CITY_COMMITTEE);
      setSelectedStaffAppId(HERO_STAFF_APP_ID);
      setStaffApplications(bundle.updatedApplications);
      setCommitteeCasesMap(bundle.committeeCasesMap);
      setOfficerStudentAppMap((prev) => ({
        ...prev,
        ...bundle.studentApplicationsMap,
      }));

      if (committeeScenarioId === 'committee_published') {
        applyPrototypeScenario('final_recognized', {
          navigateToDefaultScreen: false,
          preserveUrl: true,
        });
      } else {
        applyPrototypeScenario('waiting_final', {
          navigateToDefaultScreen: false,
          preserveUrl: true,
        });
      }

      const config =
        COMMITTEE_DEMO_SCENARIO_MAP[committeeScenarioId] ||
        COMMITTEE_DEMO_SCENARIO_MAP[DEFAULT_COMMITTEE_SCENARIO_ID];
      const targetRoute = options?.openRoute || config.defaultRoute;

      setStaffRouteId(targetRoute);
      setViewMode('staff_app');
      setIsDemoActive(true);
      incrementScenarioResetKey();

      savePersistedDemoSession({
        viewMode: 'staff_app',
        isDemoActive: true,
      });

      if (!options?.preserveUrl) {
        updateBrowserUrl(
          targetRoute === 'overview' ? '/staff' : `/staff/${targetRoute}`
        );
      }

      if (typeof window !== 'undefined') {
        window.scrollTo({ top: 0, behavior: 'instant' });
      }
    },
    [
      applyPrototypeScenario,
      updateBrowserUrl,
      setViewMode,
      setIsDemoActive,
      incrementScenarioResetKey,
    ]
  );

  const handleResolveCommitteeFlag = useCallback(
    (applicationId: string, flagId: string, resolutionNote: string) => {
      const { nextCases, nextApps } = applyResolveCommitteeFlag(
        committeeCasesMap,
        staffApplications,
        applicationId,
        flagId,
        resolutionNote,
        staffUser
      );
      setCommitteeCasesMap(nextCases);
      setStaffApplications(nextApps);
      savePersistedStaffApplications(nextApps);
    },
    [committeeCasesMap, staffApplications, staffUser]
  );

  const handleAddCommitteeNote = useCallback(
    (applicationId: string, noteContent: string) => {
      setCommitteeCasesMap((prev) =>
        applyAddCommitteeNote(prev, applicationId, noteContent, staffUser)
      );
    },
    [staffUser]
  );

  const handleRecordCommitteeDecision = useCallback(
    async (
      applicationId: string,
      outcome: CommitteeDecisionOutcome,
      internalNote: string,
      expectedCityReviewCycle: number
    ) => {
      if (isBackendMode()) {
        const actor = getApiActorContext();
        await resolveDomainServices().committeeDecision.recordIndividualDecision({
          applicationId,
          expectedCityReviewCycle,
          outcome,
          internalNote,
          actor: {
            id: staffUser.id,
            name: staffUser.fullName,
            role: 'CITY_COMMITTEE',
          },
        });
        const latestActor = getApiActorContext();
        if (latestActor?.userId !== actor?.userId || latestActor?.role !== actor?.role) {
          throw new Error('Phiên đăng nhập đã thay đổi. Vui lòng mở lại hồ sơ.');
        }
      }

      const { nextCases, nextApps } = applyRecordCommitteeDecision(
        committeeCasesMap,
        staffApplications,
        applicationId,
        outcome,
        internalNote,
        staffUser
      );
      setCommitteeCasesMap(prev => ({ ...prev, [applicationId]: nextCases[applicationId] }));
      const updated = nextApps.find(app => app.applicationId === applicationId);
      if (updated) setStaffApplications(prev => {
        const next = prev.map(app => app.applicationId === applicationId ? updated : app);
        savePersistedStaffApplications(next);
        return next;
      });

      if (!isBackendMode() && applicationId === HERO_STAFF_APP_ID) {
        applyPrototypeScenario('waiting_final', {
          navigateToDefaultScreen: false,
          preserveUrl: true,
        });
      }
    },
    [committeeCasesMap, staffApplications, staffUser, applyPrototypeScenario]
  );

  const handleFinalizeResultSet = useCallback(() => {
    setCommitteeCasesMap((prev) =>
      applyFinalizeCommitteeResultSet(prev, staffUser)
    );
  }, [staffUser]);

  const handlePublishResults = useCallback(() => {
    if (isBackendMode()) {
      resolveDomainServices()
        .committeeDecision.publishIndividualResults({
          decisionNumber: '108/QĐ-HSVTP',
          actor: {
            id: staffUser.id,
            name: staffUser.fullName,
            role: 'CITY_COMMITTEE',
          },
        })
        .catch(() => {});
    }

    const heroOutcome =
      committeeCasesMap[HERO_STAFF_APP_ID]?.decision?.outcome || 'recognized';
    const { nextCases, nextApps } = applyPublishCommitteeResults(
      committeeCasesMap,
      staffApplications,
      staffUser
    );
    setCommitteeCasesMap(nextCases);
    setStaffApplications(nextApps);
    savePersistedStaffApplications(nextApps);

    const allCol = getAllCollectiveApplications().filter((app) =>
      isCollectiveCityEligible(app) && !isRelationalCityCollective(app)
    );
    allCol.forEach((app) => {
      if (app.status === 'finalized' || Boolean(app.committeeOutcome)) {
        publishCollectiveResult(app.id, '86/QĐ-HSVTP', {
          name: staffUser.fullName,
          role: staffUser.roleLabel,
        });
        // The full record PUT above carries the recall marker. A legacy POST cannot identify this round.
        if (isBackendMode() && !('cityRecallId' in app && app.cityRecallId)) {
          resolveDomainServices()
            .committeeDecision.publishCollectiveResult({
              applicationId: app.id,
              decisionNumber: '86/QĐ-HSVTP',
              actor: {
                id: staffUser.id,
                name: staffUser.fullName,
                role: 'CITY_COMMITTEE',
              },
            })
            .catch(() => {});
        }
      }
    });

    if (!isBackendMode()) {
      applyPrototypeScenario(
        heroOutcome === 'recognized'
          ? 'final_recognized'
          : 'final_not_recognized',
        {
          navigateToDefaultScreen: false,
          preserveUrl: true,
        }
      );
    }
  }, [
    committeeCasesMap,
    staffApplications,
    staffUser,
    applyPrototypeScenario,
  ]);

  const handleRecordRecommendation = useCallback(
    (
      applicationId: string,
      recommendation: SchoolForwardingRecommendation,
      notes?: string,
      reason?: string
    ) => {
      if (isBackendMode()) {
        resolveDomainServices()
          .schoolReview.completeSchoolPreliminaryReview({
            applicationId,
            expectedSubmittedRevision: staffApplications.find((app) => app.applicationId === applicationId)?.submittedRevision ?? 1,
            recommendation:
              recommendation === 'not_recommended'
                ? 'not_recommended'
                : recommendation === 'pending'
                ? 'pending'
                : 'recommended',
            summaryNote: notes || reason || '',
            actor: {
              id: staffUser.id,
              name: staffUser.fullName,
              role: 'SCHOOL_OFFICER',
              unitId: staffUser.schoolReviewUnitId,
            },
          })
          .catch(() => {});
      }

      setStaffApplications((prev) => {
        const nextApps = applyRecordSchoolRecommendation(
          prev,
          applicationId,
          recommendation,
          staffUser,
          notes,
          reason
        );
        savePersistedStaffApplications(nextApps);
        return nextApps;
      });
    },
    [staffUser, staffApplications]
  );

  const handleForwardToCity = useCallback(
    (applicationIds: string[], forwardingNote?: string) => {
      if (isBackendMode()) {
        const services = resolveDomainServices();
        applicationIds.forEach((appId) => {
          services.schoolReview
            .forwardSchoolApplicationToCity({
              applicationId: appId,
              expectedSubmittedRevision: staffApplications.find((app) => app.applicationId === appId)?.submittedRevision ?? 1,
              actor: {
                id: staffUser.id,
                name: staffUser.fullName,
                role: 'SCHOOL_OFFICER',
                unitId: staffUser.schoolReviewUnitId,
              },
            })
            .catch(() => {});
        });
      }

      setStaffApplications((prev) => {
        const { nextApps, createdNotification } =
          applyForwardSchoolApplicationsToCity(
            prev,
            applicationIds,
            staffUser,
            forwardingNote
          );
        setStaffNotifications((prevNotifs) => [
          createdNotification,
          ...prevNotifs,
        ]);
        savePersistedStaffApplications(nextApps);
        return nextApps;
      });

      setOfficerWorkspaceMap((prev) => {
        const next = { ...prev };
        applicationIds.forEach((appId) => {
          if (next[appId]) {
            next[appId] = sanitizeBackendWorkspace(appId, next[appId], 'CITY');
          }
        });
        savePersistedOfficerWorkspaces(next);
        return next;
      });

      if (applicationIds.includes(HERO_STAFF_APP_ID)) {
        setAppSubmissionState('under_review');
      }
    },
    [staffUser, setAppSubmissionState, staffApplications]
  );

  return {
    staffUser,
    setStaffUser,
    staffRouteId,
    setStaffRouteId,
    activeOfficerScenarioId,
    activeCommitteeScenarioId,
    activeSchoolScenarioId,
    selectedStaffAppId,
    programReviewLoad,
    initialHeroOfficerBundle,
    staffApplications,
    setStaffApplications,
    committeeCasesMap,
    staffNotifications,
    setStaffNotifications,
    officerStudentAppMap,
    setOfficerStudentAppMap,
    officerWorkspaceMap,
    setOfficerWorkspaceMap,
    handleApplyOfficerScenario,
    handleApplySchoolScenario,
    handleOpenSchoolQueue,
    handleOpenOfficerQueue,
    handleOpenStaffApplicationReview,
    handleReloadOfficerWorkspace,
    handleMutateOfficerWorkspace,
    handleAssignOfficerInStaff,
    handleApplyCommitteeScenario,
    handleResolveCommitteeFlag,
    handleAddCommitteeNote,
    handleRecordCommitteeDecision,
    handleFinalizeResultSet,
    handlePublishResults,
    handleRecordRecommendation,
    handleForwardToCity,
  };
}
