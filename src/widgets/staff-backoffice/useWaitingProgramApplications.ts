import { useEffect, useState } from 'react';
import { apiRequest } from '../../shared/api/httpClient';
import { isBackendMode } from '../../shared/config/executionMode';
import type { WhiteBirdApplication } from '../../components/white-bird/whiteBirdTypes';
import type { CollectiveApplication } from '../../staff/collectiveTypes';
import { isRelationalCityCollective, loadRelationalCityCollectives } from '../../staff/components/review/relationalCollectiveCity';
import { isCollectiveWaitingForSchoolTransfer, isWhiteBirdWaitingForSchoolTransfer } from '../../staff/programCityEligibility';
import { hydrateCollectiveStore } from '../../staff/collectiveStore';
import { hydrateWhiteBirdStore } from '../../components/white-bird/whiteBirdStore';
import { parseStaffUrlPath } from '../../staff/permissions';
import { loadCollectiveReviewQueue } from '../../features/staff-workflow/loadCityProgramReview';
import type { StaffUser } from '../../staff/types';

type PortalCollectiveApplication = CollectiveApplication & {
  requirements?: Partial<Pick<CollectiveApplication, 'tt01' | 'tt02' | 'tt03' | 'tt04'>>;
};

export function useWaitingProgramApplications<T>(user: StaffUser, load: () => Promise<T[]>, enabled = true): T[] {
  const officerId = enabled && user.primaryRole === 'CITY_OFFICER' && isBackendMode() ? user.id : null;
  const [loaded, setLoaded] = useState<{ officerId: string; applications: T[] } | null>(null);

  useEffect(() => {
    setLoaded(null);
    if (officerId === null) return;
    let active = true;
    void load().then((applications) => {
      if (active) setLoaded({ officerId, applications });
    }).catch(() => {});
    return () => { active = false; };
  }, [officerId, load]);

  return loaded && loaded.officerId === officerId ? loaded.applications : [];
}

// A deep link already has a freshly authorized record. Fetch the queue only on return or quick switch.
export function useDeferredProgramQueue(user: StaffUser, workspaceOpen: boolean, track: 'collective' | 'white-bird') {
  const [deferred, setDeferred] = useState(() => {
    if (!workspaceOpen || user.primaryRole !== 'CITY_OFFICER' || !isBackendMode() || typeof window === 'undefined') return false;
    const target = parseStaffUrlPath(window.location.pathname);
    const route = track === 'collective' ? 'collective_review' : 'white_bird_review';
    return target.routeId === route && Boolean(target.applicationId);
  });
  const [requested, setRequested] = useState(false);

  useEffect(() => {
    if (!deferred || (workspaceOpen && !requested)) return;
    let active = true;
    const load = async () => {
      if (track === 'white-bird') {
        await hydrateWhiteBirdStore();
      } else {
        const records = await loadCollectiveReviewQueue(true);
        if (active && records) hydrateCollectiveStore(records);
      }
      if (active) setDeferred(false);
    };
    void load();
    return () => { active = false; };
  }, [deferred, requested, workspaceOpen, track, user.id]);

  return { deferred, requested, requestQueue: () => setRequested(true) };
}

export async function loadWaitingWhiteBirdApplications(): Promise<WhiteBirdApplication[]> {
  const { data } = await apiRequest<{ data: WhiteBirdApplication[] }>(
    '/api/v2/portal/white-bird/applications?includeWaiting=true'
  );
  return data.filter(isWhiteBirdWaitingForSchoolTransfer);
}

export async function loadWaitingCollectiveApplications(): Promise<CollectiveApplication[]> {
  const [portal, relational] = await Promise.allSettled([
    apiRequest<{ data: PortalCollectiveApplication[] }>('/api/v2/portal/collective/applications?includeWaiting=true'),
    loadRelationalCityCollectives(undefined, { includeWaiting: true }),
  ]);
  const portalRows = portal.status === 'fulfilled' ? portal.value.data : [];
  const relationalRows = relational.status === 'fulfilled' ? relational.value : [];
  return mergeCollectiveCityRows(
    relationalRows.filter(isCollectiveWaitingForSchoolTransfer),
    portalRows.filter(isCollectiveWaitingForSchoolTransfer).map(({ requirements, ...app }) => ({
      ...app,
      tt01: { ...requirements?.tt01, ...app.tt01 },
      tt02: { ...requirements?.tt02, ...app.tt02 },
      tt03: { ...requirements?.tt03, ...app.tt03 },
      tt04: { ...requirements?.tt04, ...app.tt04 },
    })),
  );
}

export function mergeCollectiveCityRows(first: CollectiveApplication[], second: CollectiveApplication[]): CollectiveApplication[] {
  const seen = new Set<string>();
  return [...first, ...second].filter((application) => {
    const keys = [application.id];
    if (isRelationalCityCollective(application)) keys.push(application.relationalCityRecord.applicationCode);
    if (keys.some((key) => seen.has(key))) return false;
    keys.forEach((key) => seen.add(key));
    return true;
  });
}
