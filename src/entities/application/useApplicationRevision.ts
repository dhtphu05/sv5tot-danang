import { useCallback, useEffect, useRef, useState } from 'react';
import { apiRequest, BackendApiError, getApiActorContext } from '../../shared/api/httpClient';
import { isBackendMode } from '../../shared/config/executionMode';

type RevisionTrack = 'individual' | 'collective' | 'white-bird';
type Draft<T> = { application: T; version: number };
type View<T> = {
  enabled: boolean;
  eligible: boolean;
  reason: string | null;
  draft: T | null;
  official: T | null;
  draftVersion: number;
  pending: boolean;
  submitting: boolean;
  error: string | null;
};
type Envelope<T> = { success: boolean; data: T };
type DraftChange<T> = T | ((current: T | null) => T | null);

const emptyView = {
  enabled: false, eligible: false, reason: null, draft: null, official: null,
  draftVersion: 0, pending: false, submitting: false, error: null,
};
const lockErrors = new Set([
  'REVIEW_ALREADY_STARTED', 'INACTIVE_SEASON', 'INDIVIDUAL_SUBMISSION_WINDOW_CLOSED',
  'COLLECTIVE_SUBMISSION_WINDOW_CLOSED', 'APPLICATION_REVISION_CONFLICT',
  'APPLICATION_REVISION_DISABLED',
]);

type Session<T> = {
  path: string;
  actorId: string;
  view: View<T>;
  submittedRevision: number;
  changed: boolean;
  writing?: Promise<void>;
  sending?: Promise<T>;
  request?: { draftVersion: number; id: string };
  notify(): void;
};

function assertSession<T>(session: Session<T>): void {
  if (getApiActorContext()?.userId !== session.actorId) {
    throw new Error('Phiên đăng nhập đã thay đổi. Vui lòng mở lại hồ sơ.');
  }
}

function showFailure<T>(session: Session<T>, error: unknown): void {
  const message = error instanceof Error ? error.message : 'Không thể cập nhật hồ sơ.';
  const locked = error instanceof BackendApiError && lockErrors.has(error.code);
  session.view = {
    ...session.view, error: message,
    ...(locked ? { eligible: false, reason: message } : {}),
  };
  session.notify();
}

function drain<T extends object>(session: Session<T>): Promise<void> {
  if (session.writing) return session.writing;
  if (!session.changed) return Promise.resolve();

  session.view = { ...session.view, pending: true, error: null };
  const writing = Promise.resolve().then(async () => {
    while (session.changed && session.view.draft) {
      assertSession(session);
      const application = session.view.draft;
      const response = await apiRequest<Envelope<Draft<T>>>(session.path, {
        method: 'PUT',
        body: {
          application, expectedDraftVersion: session.view.draftVersion,
          expectedSubmittedRevision: session.submittedRevision,
        },
      });
      assertSession(session);
      if (!response?.success || !response.data?.application || !Number.isSafeInteger(response.data.version)) {
        throw new Error('Máy chủ chưa xác nhận lưu phần chỉnh sửa.');
      }
      session.changed = session.view.draft !== application;
      session.view = {
        ...session.view, draftVersion: response.data.version,
        draft: session.changed ? session.view.draft : response.data.application,
      };
      session.notify();
    }
  }).catch((error) => {
    showFailure(session, error);
    throw error;
  }).finally(() => {
    session.writing = undefined;
    session.view = { ...session.view, pending: false };
    session.notify();
  });
  session.writing = writing;
  session.notify();
  return writing;
}

export function useApplicationRevision<T extends object>(
  track: RevisionTrack,
  applicationId?: string | null,
  refreshKey?: string | number,
) {
  const actorId = isBackendMode() ? getApiActorContext()?.userId : undefined;
  const path = actorId && applicationId
    ? `/api/v2/portal/application-revisions/${track}/${encodeURIComponent(applicationId)}` : null;
  const key = path && actorId ? JSON.stringify([path, actorId]) : null;
  const [snapshot, setSnapshot] = useState<{ key: string; view: View<T> }>();
  const current = useRef<Session<T> | null>(null);

  useEffect(() => {
    if (!path || !actorId || !key) return;
    let mounted = true;
    const session: Session<T> = {
      path, actorId, view: emptyView, changed: false, submittedRevision: 1,
      notify() {
        if (mounted && getApiActorContext()?.userId === actorId) setSnapshot({ key, view: session.view });
      },
    };
    current.current = session;
    session.notify();
    void apiRequest<Envelope<{
      enabled: boolean; eligible: boolean; reason: string | null;
      draft: Draft<T> | null; application: T | null; submittedRevision: number | null;
    }>>(path).then((response) => {
      if (!response?.success || !response.data) return;
      const { enabled, eligible, reason, draft, application, submittedRevision } = response.data;
      session.submittedRevision = submittedRevision ?? 1;
      session.view = {
        ...emptyView, enabled, eligible, reason, official: application,
        draft: draft?.application ?? null, draftVersion: draft?.version ?? 0,
      };
      session.notify();
    }).catch((error) => showFailure(session, error));
    return () => {
      mounted = false;
      if (current.current === session) current.current = null;
    };
  }, [actorId, key, path, refreshKey]);

  const save = useCallback((change: DraftChange<T>) => {
    const session = current.current;
    if (!session?.view.eligible || session.path !== path || session.actorId !== actorId || session.sending) return;
    const draft = typeof change === 'function'
      ? (change as (current: T | null) => T | null)(session.view.draft) : change;
    if (!draft || draft === session.view.draft) return;
    session.view = { ...session.view, draft };
    session.changed = true;
    void drain(session).catch(() => {});
  }, [actorId, path]);

  const submit = useCallback((): Promise<T> => {
    const session = current.current;
    if (!session?.view.eligible || session.path !== path || session.actorId !== actorId || !session.view.draft) {
      return Promise.reject(new Error('Hồ sơ hiện chưa thể cập nhật.'));
    }
    if (session.sending) return session.sending;
    session.view = { ...session.view, submitting: true, error: null };
    session.sending = Promise.resolve().then(async () => {
      await drain(session);
      assertSession(session);
      const draftVersion = session.view.draftVersion;
      if (session.request?.draftVersion !== draftVersion) {
        session.request = { draftVersion, id: crypto.randomUUID() };
      }
      const response = await apiRequest<Envelope<{ application: T; submittedRevision: number }>>(`${session.path}/submit`, {
        method: 'POST',
        body: {
          requestId: session.request.id, expectedDraftVersion: draftVersion,
          expectedSubmittedRevision: session.submittedRevision,
        },
      });
      assertSession(session);
      if (!response?.success || !response.data?.application ||
          response.data.submittedRevision !== session.submittedRevision + 1) {
        throw new Error('Máy chủ chưa xác nhận cập nhật hồ sơ.');
      }
      session.submittedRevision = response.data.submittedRevision;
      session.request = undefined;
      session.view = { ...session.view, official: response.data.application, draft: null, draftVersion: 0 };
      return response.data.application;
    }).catch((error) => {
      showFailure(session, error);
      throw error;
    }).finally(() => {
      session.sending = undefined;
      session.view = { ...session.view, submitting: false };
      session.notify();
    });
    session.notify();
    return session.sending;
  }, [actorId, path]);

  const view = snapshot && snapshot.key === key ? snapshot.view : emptyView;
  return { ...view, save, submit };
}
