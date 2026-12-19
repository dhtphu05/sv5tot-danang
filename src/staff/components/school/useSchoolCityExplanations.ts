import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  EXPLANATION_TRACKS,
  getExplanationError,
  loadSchoolCityExplanations,
  type ExplanationAttempt,
  type ExplanationList,
  type ExplanationTrack,
  type SchoolCityExplanation,
} from './schoolCityExplanationApi';

export type ExplanationDrafts = Map<string, { text: string; attempt?: ExplanationAttempt }>;
export type ExplanationDetail = ReturnType<typeof useSchoolCityExplanationDetail>;
const changedEvent = '5tot:explanation-changed';

export function explanationBlocksCommittee({ capabilities, items }: ExplanationList) {
  return Boolean(capabilities?.enabled && (capabilities.canAdvance === false ||
    items.some((item) => item.status !== 'RESOLVED')));
}

export const EXPLANATION_COMMITTEE_BLOCK = 'Cần xử lý các yêu cầu giải trình của hồ sơ trước khi trình Hội đồng.';

function useInboxRefresh(reload: () => void, enabled: boolean, deadline?: string | null) {
  useEffect(() => {
    if (!enabled) return;
    const refresh = () => reload();
    window.addEventListener('focus', refresh);
    const remaining = deadline ? Date.parse(deadline) - Date.now() : 0;
    const timer = remaining > 0 && remaining < 2_147_483_000 ? window.setTimeout(refresh, remaining + 250) : undefined;
    return () => {
      window.removeEventListener('focus', refresh);
      window.clearTimeout(timer);
    };
  }, [enabled, deadline, reload]);
}

export function useSchoolCityExplanationDetail(
  track: ExplanationTrack, actorId: string, applicationId?: string, displayedRevision?: number,
) {
  const key = applicationId && actorId ? JSON.stringify([actorId, track, applicationId, displayedRevision]) : '';
  const [result, setResult] = useState<ExplanationList & { key: string; error?: string }>();
  const [revision, setRevision] = useState(0);
  const drafts: ExplanationDrafts = useMemo(() => new Map(), [key]);
  const reload = useCallback((updated?: SchoolCityExplanation) => {
    if (updated) {
      setResult(prev => prev?.key === key ? {
        ...prev, items: [updated, ...prev.items.filter(i => i.id !== updated.id)],
      } : prev);
      window.dispatchEvent(new Event(changedEvent));
    }
    setRevision(value => value + 1);
  }, [key]);

  useEffect(() => {
    if (!key) return;
    let disposed = false;
    void loadSchoolCityExplanations(track, { applicationId }).then(
      data => { if (!disposed) setResult({ ...data, key }); },
      cause => {
        if (!disposed) setResult(prev => ({
          ...(prev?.key === key ? prev : { items: [] }), key, error: getExplanationError(cause),
        }));
      },
    );
    return () => { disposed = true; };
  }, [applicationId, key, revision, track]);

  const data = result?.key === key ? result : undefined;
  const caps = data?.capabilities;
  const stale = caps?.enabled && displayedRevision !== undefined && caps.submittedRevision !== displayedRevision;
  const visible = stale ? [] : data?.items ?? [];
  const focusId = typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get('explanationId');
  const opensSoon = caps?.opensAt && Date.parse(caps.opensAt) > Date.now();
  useInboxRefresh(reload, Boolean(caps?.enabled), opensSoon ? caps.opensAt : caps?.closesAt);
  return {
    actorId, track, applicationId, drafts, writes: useCityExplanationWrites(),
    items: visible, capabilities: stale ? { ...caps, canRequest: false, canAdvance: false } : caps,
    focusItem: visible.find(item => item.id === focusId),
    loading: Boolean(key && !data),
    error: stale ? 'Hồ sơ đã có phiên bản khác. Vui lòng tải lại hồ sơ.' : data?.error, reload,
  };
}

export function useSchoolCityExplanationQueue(actorId: string, seasonId: string, active: boolean) {
  const key = JSON.stringify([actorId, seasonId]);
  const [result, setResult] = useState<{ key: string; items: SchoolCityExplanation[]; enabled: boolean; error?: string }>();
  const drafts: ExplanationDrafts = useMemo(() => new Map(), [key]);
  const [revision, setRevision] = useState(0);
  const reload = useCallback((updated?: SchoolCityExplanation) => {
    if (updated) setResult(prev => prev?.key === key ? {
      ...prev, items: prev.items.map(item => item.id === updated.id ? updated : item),
    } : prev);
    setRevision(value => value + 1);
  }, [key]);

  useEffect(() => {
    if (!actorId) return;
    let disposed = false;
    void Promise.allSettled(EXPLANATION_TRACKS.map(track => loadSchoolCityExplanations(track, { seasonId }))).then(results => {
      if (disposed) return;
      const lists = results.flatMap(r => r.status === 'fulfilled' ? [r.value] : []);
      const failure = results.find(r => r.status === 'rejected');
      setResult({
        key, items: lists.flatMap(list => list.items), enabled: lists.some(list => list.capabilities?.enabled),
        error: failure ? getExplanationError(failure.reason) : undefined,
      });
    });
    const refresh = () => reload();
    window.addEventListener(changedEvent, refresh);
    return () => { disposed = true; window.removeEventListener(changedEvent, refresh); };
  }, [active, actorId, key, revision, seasonId, reload]);

  const state = result?.key === key ? result : undefined;
  const items = state?.items ?? [];
  const visible = Boolean(items.length || state?.enabled);
  const deadline = items.filter(i => i.status === 'REQUESTED').map(i => i.closesAt).sort()[0];
  useInboxRefresh(reload, visible, deadline);
  return { items, visible, loading: Boolean(actorId && !state), error: state?.error, drafts, reload };
}

export function useCityExplanationWrites() {
  const inProgress = useRef(false);
  const [busy, setBusy] = useState(false);
  const run = useCallback(async <Result,>(operation: () => Promise<Result>) => {
    if (inProgress.current) throw new Error('Đang lưu thao tác trước. Vui lòng thử lại sau khi lưu xong.');
    inProgress.current = true;
    setBusy(true);
    try {
      return await operation();
    } finally {
      inProgress.current = false;
      setBusy(false);
    }
  }, []);
  return { busy, run };
}
