import { useEffect, useRef, useState } from 'react';
import { Button } from '../../../components/buttons/Button';
import type { ApplicationEvidence } from '../../../entities/application/studentApplicationTypes';
import { uploadUnitAmendmentEvidence } from '../../../entities/application/unitAmendmentEvidence';
import { apiRequest, BackendApiError, getApiActorContext } from '../../../shared/api/httpClient';
import { isBackendMode } from '../../../shared/config/executionMode';
import { COLLECTIVE_REQUIREMENTS_META } from '../../collectiveTypes';
import { UnitAmendmentFields, unitAmendmentFieldClass } from './UnitAmendmentFields';
import {
  asUnitRecord, getAmendmentCriterionLabel, rebaseUnitAmendment, unitAmendmentValuesEqual, whiteBirdCriterionList,
  type UnitAmendmentContext, type UnitAmendmentRequest, type UnitAmendmentTrack, type UnitApplication,
} from './unitAmendmentEditorModel';

interface UnitAmendmentEditorProps {
  track: UnitAmendmentTrack;
  applicationId: string;
  source?: 'portal' | 'relational';
  busy?: boolean;
  onSaved: () => void | Promise<void>;
}

interface UnitAmendmentConfirmationProps {
  track: UnitAmendmentTrack;
  category?: unknown;
  reason: string;
  onReasonChange: (value: string) => void;
  openRequests: UnitAmendmentRequest[];
  closedRequestIds: string[];
  onChangeClosedRequests: (ids: string[]) => void;
  canSave: boolean;
  busy: boolean;
}

export function UnitAmendmentConfirmation({
  track, category, reason, onReasonChange, openRequests, closedRequestIds, onChangeClosedRequests, canSave, busy,
}: UnitAmendmentConfirmationProps) {
  return (
    <>
      {openRequests.length > 0 && (
        <div className="space-y-2" aria-label="Yêu cầu bổ sung đang mở">
          {openRequests.map((request) => (
            <div key={request.id} className="space-y-2 rounded-lg border border-[#E8D4B1] bg-[#FFFBF2] p-3 text-[13px]">
              {request.note && <p className="whitespace-pre-wrap text-[#4A5963]">{request.note}</p>}
              <ul className="list-disc space-y-1 pl-5">
                {request.criteria.map((id) => <li key={id}>{getAmendmentCriterionLabel(id, track, category)}</li>)}
              </ul>
              <label className="flex items-start gap-2 font-semibold text-[#594226]">
                <input type="checkbox" className="mt-0.5" checked={closedRequestIds.includes(request.id)}
                  onChange={(event) => onChangeClosedRequests(event.target.checked
                    ? [...closedRequestIds, request.id] : closedRequestIds.filter((id) => id !== request.id))} />
                <span>Đóng yêu cầu này <span className="font-normal">· Tôi xác nhận đã xử lý đủ các mục trên.</span></span>
              </label>
            </div>
          ))}
        </div>
      )}
      <label className="block space-y-1 text-xs font-semibold text-[#3B5769]">
        <span>Lý do bổ sung</span>
        <textarea required maxLength={1500} rows={3} className={unitAmendmentFieldClass}
          value={reason} onChange={(event) => onReasonChange(event.target.value)} />
      </label>
      <div className="flex justify-end">
        <Button type="submit" variant="primary" disabled={!canSave || !reason.trim() || busy}>
          {busy ? 'Đang xử lý…' : 'Lưu bổ sung'}
        </Button>
      </div>
    </>
  );
}

interface SaveResult {
  application: UnitApplication;
  submittedRevision: number;
  reviewVersion: string;
}

function contextCriteria(track: UnitAmendmentTrack, application: UnitApplication): string[] {
  if (track === 'collective') return Object.values(COLLECTIVE_REQUIREMENTS_META).map(({ id }) => id);
  if (track === 'white-bird') return whiteBirdCriterionList(application.category).map(({ code }) => code);
  const criteria = Array.isArray(application.criteria) ? application.criteria : [];
  return [...criteria.map(asUnitRecord).flatMap(({ id }) => typeof id === 'string' ? [id] : []), 'other-achievements'];
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Chưa thể xử lý bổ sung hồ sơ.';
}

export function UnitAmendmentEditor(props: UnitAmendmentEditorProps) {
  const actor = getApiActorContext();
  if (!isBackendMode() || actor?.role !== 'SCHOOL_OFFICER' || !actor.userId || !props.applicationId) return null;
  return <UnitAmendmentDossierEditor key={JSON.stringify([actor.userId, props.track, props.applicationId])} {...props} actorId={actor.userId} />;
}

function UnitAmendmentDossierEditor({
  track, applicationId, source = 'portal', busy, onSaved, actorId,
}: UnitAmendmentEditorProps & { actorId: string }) {
  const path = `/api/v2/portal/unit-amendments/${track}/${encodeURIComponent(applicationId)}`;
  const [context, setContext] = useState<UnitAmendmentContext>();
  const [draft, setDraft] = useState<UnitApplication | null>(null);
  const [open, setOpen] = useState(false);
  const [criterion, setCriterion] = useState('');
  const [reason, setReason] = useState('');
  const [closedRequestIds, setClosedRequestIds] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [publicationRefreshError, setPublicationRefreshError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [conflicted, setConflicted] = useState(false);
  const [latestConflict, setLatestConflict] = useState<UnitAmendmentContext>();
  const requestId = useRef<string | null>(null);
  const isSaving = useRef(false);
  const uploadInProgress = useRef(false);
  const publishingActorIsCurrent = () => {
    const actor = getApiActorContext();
    return actor?.userId === actorId && actor.role === 'SCHOOL_OFFICER';
  };

  useEffect(() => {
    let disposed = false;
    void apiRequest<{ success: boolean; data: UnitAmendmentContext }>(path).then(({ success, data }) => {
      if (success && !disposed && getApiActorContext()?.userId === actorId) setContext(data);
    }).catch(() => {}); // Older releases and disabled deployments keep the existing review screen.
    return () => { disposed = true; };
  }, [path, actorId]);

  if (!context?.enabled && !open && !notice) return null;

  function changeDraft(update: (previous: UnitApplication) => UnitApplication) {
    requestId.current = null;
    setDraft((previous) => previous && update(previous));
  }

  async function upload(criterionId: string, files: File[]): Promise<ApplicationEvidence[]> {
    if (busy || uploadInProgress.current || isSaving.current || !files.length || !publishingActorIsCurrent()) return [];
    uploadInProgress.current = true;
    setError('');
    setUploading(true);
    const uploaded: ApplicationEvidence[] = [];
    for (const file of files) {
      if (!publishingActorIsCurrent()) break;
      try {
        const receipt = await uploadUnitAmendmentEvidence(track, applicationId, criterionId, file);
        if (!publishingActorIsCurrent()) break;
        uploaded.push(receipt);
      } catch (cause) {
        setError(errorMessage(cause));
      }
    }
    uploadInProgress.current = false;
    setUploading(false);
    return uploaded;
  }

  function applyLatest(latest: UnitAmendmentContext, rebased: UnitApplication | null) {
    const openIds = new Set(latest.openRequests.map(({ id }) => id));
    setClosedRequestIds((previous) => previous.filter((id) => openIds.has(id)));
    setContext(latest);
    setDraft(rebased);
    setLatestConflict(undefined);
    setConflicted(!latest.eligible);
    setError(latest.reason || '');
    requestId.current = null;
  }

  async function reload() {
    if (reloading || !publishingActorIsCurrent()) return;
    setReloading(true);
    try {
      const { success, data: latest } = await apiRequest<{ success: boolean; data: UnitAmendmentContext }>(path);
      if (!success || !latest || !publishingActorIsCurrent()) throw new Error('Không thể tải lại hồ sơ.');
      const rebased = draft && context?.application && latest.application
        ? rebaseUnitAmendment(context.application, draft, latest.application) : null;
      if (!rebased || !latest.eligible) {
        setLatestConflict(latest);
        setError(latest.reason || 'Một số mục đang sửa cũng đã thay đổi. Phần đang sửa vẫn được giữ để đối chiếu.');
        return;
      }
      applyLatest(latest, rebased);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setReloading(false);
    }
  }

  async function refreshPublishedContext() {
    if (!publishingActorIsCurrent()) return;
    setReloading(true);
    setPublicationRefreshError('');
    try {
      const { success, data } = await apiRequest<{ success: boolean; data: UnitAmendmentContext }>(path);
      if (!success || !data) throw new Error('Không thể tải hồ sơ.');
      if (publishingActorIsCurrent()) setContext(data);
    } catch {
      if (publishingActorIsCurrent()) {
        setPublicationRefreshError('Chưa tải được bản chính thức mới nhất.');
      }
    } finally {
      setReloading(false);
    }
  }

  const hasEdits = Boolean(draft && context?.application && !unitAmendmentValuesEqual(context.application, draft));
  const canSave = Boolean(context?.eligible && !conflicted && (hasEdits || closedRequestIds.length));
  async function submit() {
    if (!canSave || !context || !draft || isSaving.current || uploadInProgress.current || busy ||
        !reason.trim() || !publishingActorIsCurrent() || context.submittedRevision == null || context.reviewVersion == null) return;
    requestId.current ??= crypto.randomUUID();
    isSaving.current = true;
    setSubmitting(true);
    setError('');
    setNotice('');
    try {
      const result = await apiRequest<{ success: boolean; data: SaveResult }>(path, {
        method: 'POST',
        body: {
          application: draft,
          expectedSubmittedRevision: context.submittedRevision,
          expectedReviewVersion: context.reviewVersion,
          reason: reason.trim(), closeRequestIds: closedRequestIds, requestId: requestId.current,
        },
      });
      if (!result.success || !result.data?.application || result.data.submittedRevision !== context.submittedRevision + 1) {
        throw new Error('Máy chủ chưa xác nhận bản bổ sung.');
      }
      if (!publishingActorIsCurrent()) return;
      setContext(undefined);
      setNotice('Đã lưu bổ sung hồ sơ.');
      setDraft(null);
      setOpen(false);
      setReason('');
      setClosedRequestIds([]);
      requestId.current = null;
      await Promise.all([
        refreshPublishedContext(),
        Promise.resolve().then(onSaved).catch(() => {
          if (publishingActorIsCurrent()) {
            setError('Bản bổ sung đã lưu. Vui lòng tải lại màn hình sơ tuyển để tiếp tục.');
          }
        }),
      ]);
    } catch (cause) {
      if (cause instanceof BackendApiError && cause.status === 409) setConflicted(true);
      setError(errorMessage(cause));
    } finally {
      isSaving.current = false;
      setSubmitting(false);
    }
  }

  const criteria = draft ? contextCriteria(track, draft) : [];
  const activeCriterion = criteria.includes(criterion) ? criterion : criteria[0];

  return (
    <section className="space-y-3 rounded-[12px] border border-[#DCE7EE] bg-white p-4" aria-label="Bổ sung hồ sơ">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-[14px] font-bold text-[#172A3A]">{open ? 'Chỉnh sửa hồ sơ đã nộp' : 'Bổ sung trực tiếp'}</h3>
        {open ? (
          <Button type="button" size="sm" disabled={submitting || uploading || reloading} onClick={() => setOpen(false)}>
            Ẩn phần chỉnh sửa
          </Button>
        ) : context?.eligible && (
          <Button type="button" size="sm" disabled={busy || submitting || reloading} onClick={() => {
            setDraft((previous) => previous ?? context.application);
            setOpen(true);
          }}>Bổ sung hồ sơ</Button>
        )}
      </div>
      {context?.reason && !open && <p className="text-[13px] text-[#526B7C]">{context.reason}</p>}
      {notice && <p role="status" className="text-sm text-[#08744F]">{notice}</p>}
      {publicationRefreshError && (
        <div className="flex flex-wrap items-center gap-2">
          <p role="alert" className="text-[13px] text-[#9B2020]">{publicationRefreshError}</p>
          <Button type="button" size="sm" disabled={reloading} onClick={() => void refreshPublishedContext()}>
            Tải lại bản chính thức
          </Button>
        </div>
      )}
      {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-[13px] text-[#9B2020]">{error}</p>}
      {open && conflicted && (
        <div className="flex flex-wrap items-center gap-2" aria-live="polite">
          <Button type="button" size="sm" disabled={reloading} onClick={() => void reload()}>
            {reloading ? 'Đang tải…' : 'Tải phiên bản mới'}
          </Button>
          {latestConflict?.eligible && latestConflict.application && (
            <Button type="button" size="sm" onClick={() => applyLatest(latestConflict, latestConflict.application)}>
              Bỏ phần đang sửa và dùng bản mới
            </Button>
          )}
        </div>
      )}
      {open && draft && (
        <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
          <fieldset disabled={submitting || uploading || reloading || conflicted || busy} className="space-y-3">
            {activeCriterion && (
              <>
                <label className="block space-y-1 text-xs font-semibold text-[#3B5769]">
                  <span>Tiêu chí cần bổ sung</span>
                  <select className={unitAmendmentFieldClass} value={activeCriterion} onChange={(event) => setCriterion(event.target.value)}>
                    {criteria.map((id) => <option key={id} value={id}>{getAmendmentCriterionLabel(id, track, draft.category)}</option>)}
                  </select>
                </label>
                <UnitAmendmentFields key={activeCriterion} draft={draft} track={track} criterion={activeCriterion}
                  source={source} update={changeDraft} upload={upload} onError={setError} />
              </>
            )}
            <UnitAmendmentConfirmation track={track} category={draft.category} reason={reason}
              onReasonChange={(value) => { requestId.current = null; setReason(value); }}
              openRequests={context?.openRequests ?? []}
              closedRequestIds={closedRequestIds}
              onChangeClosedRequests={(ids) => { requestId.current = null; setClosedRequestIds(ids); }}
              canSave={canSave}
              busy={submitting || uploading} />
          </fieldset>
        </form>
      )}
    </section>
  );
}
