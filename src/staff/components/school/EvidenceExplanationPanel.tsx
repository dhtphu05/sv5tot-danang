import { useId, useRef, useState } from 'react';
import { MessageSquareText, Send } from 'lucide-react';
import { formatVietnamTimestampVi } from '@5tot/contracts';
import { BackendApiError } from '../../../shared/api/httpClient';
import {
  createExplanationRequest, EXPLANATION_STATUS_LABELS, getExplanationError, loadSchoolCityExplanations,
  respondToExplanationRequest, resolveExplanationRequest, sameExplanationAttempt,
  type ExplanationEvidence, type SchoolCityExplanation,
} from './schoolCityExplanationApi';
import type { ExplanationDetail, ExplanationDrafts } from './useSchoolCityExplanations';

type Saved = (updated: SchoolCityExplanation) => void;
type TextAction = 'request' | 'response' | 'resolve';

const actions = {
  request: ['Yêu cầu giải trình', 'Nêu điểm cần đơn vị làm rõ trong minh chứng này…', 'Gửi yêu cầu'],
  response: ['Nội dung giải trình', 'Giải thích dựa trên quy chế và minh chứng đã chuyển…', 'Gửi giải trình'],
  resolve: ['Ghi nhận xử lý', 'Ghi kết quả đối chiếu với hồ sơ đã chuyển…', 'Đánh dấu đã xử lý'],
} as const;

interface FormProps {
  action: TextAction;
  draftKey: string;
  drafts?: ExplanationDrafts;
  disabled?: boolean;
  submit: (text: string, requestId: string) => Promise<SchoolCityExplanation>;
  onSaved: Saved;
  onConflict?: () => Promise<void>;
}

function ExplanationForm({ action, draftKey, drafts, disabled, submit, onSaved, onConflict }: FormProps) {
  const id = useId();
  const local = useRef<ExplanationDrafts>(new Map());
  const store = drafts ?? local.current;
  const [value, setValue] = useState(() => store.get(draftKey)?.text ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [label, placeholder, button] = actions[action];
  const max = action === 'response' ? 5000 : 2000;

  async function send() {
    const text = value.trim();
    if (!text || busy || disabled) return;
    const attempt = sameExplanationAttempt(store.get(draftKey)?.attempt ?? null, [draftKey, text]);
    store.set(draftKey, { text: value, attempt });
    setBusy(true);
    setError('');
    try {
      const updated = await submit(text, attempt.requestId);
      store.delete(draftKey);
      setValue('');
      onSaved(updated);
    } catch (cause) {
      setError(getExplanationError(cause));
      if (cause instanceof BackendApiError && cause.status === 409 && onConflict) {
        try { await onConflict(); } catch (refreshError) { setError(getExplanationError(refreshError)); }
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2 text-left">
      <label htmlFor={id} className="block text-sm font-semibold text-[#172B40]">{label}</label>
      <textarea
        id={id} value={value} maxLength={max} rows={action === 'response' ? 5 : 3}
        disabled={busy} placeholder={placeholder} aria-describedby={id + '-help'}
        onChange={event => {
          const text = event.currentTarget.value;
          if (text) store.set(draftKey, { text });
          else store.delete(draftKey);
          setValue(text);
          setError('');
        }}
        className="block w-full resize-y rounded-lg border border-[#CCD9E7] bg-white p-3 text-sm font-normal text-[#172B40] focus:outline-2 focus:outline-[#087BD6]"
      />
      <div id={id + '-help'} className="flex justify-between gap-2 text-xs text-[#526B7C]">
        <span>{action === 'resolve' ? 'Thao tác này giữ nguyên kết quả chấm.' : 'Chỉ nhập văn bản. Không đính kèm minh chứng mới.'}</span>
        <span>{value.length}/{max}</span>
      </div>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      <button type="button" disabled={!value.trim() || busy || disabled} onClick={send}
        className="inline-flex min-h-9 items-center gap-2 rounded-lg bg-[#087E68] px-4 py-2 text-sm font-semibold text-white hover:bg-[#076B59] disabled:opacity-50">
        <Send size={15} />{busy ? 'Đang gửi…' : error ? 'Thử lại' : button}
      </button>
    </div>
  );
}

function Message({ title, name, time, text }: { title: string; name?: string | null; time?: string | null; text?: string | null }) {
  if (!text) return null;
  return (
    <div className="rounded-lg bg-[#F0F6FC] p-3 text-sm text-[#172B40]">
      <strong className="text-[#11639C]">{title}</strong>
      <p className="my-1 whitespace-pre-wrap break-words font-normal">{text}</p>
      <p className="text-xs text-[#526B7C]">{[name, time && formatVietnamTimestampVi(time)].filter(Boolean).join(' · ')}</p>
    </div>
  );
}

interface ResponseProps {
  item: SchoolCityExplanation;
  actorId: string;
  drafts?: ExplanationDrafts;
  onSaved: Saved;
  writes?: ExplanationDetail['writes'];
}

export function ExplanationResponse({ item, actorId, drafts, onSaved, writes }: ResponseProps) {
  const [conflict, setConflict] = useState<SchoolCityExplanation>();
  const current = conflict?.id === item.id && conflict.status !== item.status ? conflict : item;
  const action = current.canRespond ? 'response' : current.canResolve ? 'resolve' : null;
  const key = JSON.stringify([actorId, item.id, action]);
  const previous = drafts?.get(JSON.stringify([actorId, item.id, 'response']))?.text;

  async function checkConflict() {
    const detail = await loadSchoolCityExplanations(item.track, { applicationId: item.applicationId });
    setConflict(detail.items.find(row => row.id === item.id));
  }

  return (
    <section aria-label="Trao đổi về minh chứng" className="space-y-3 text-left">
      <Message title="Thành phố yêu cầu làm rõ" name={current.requestedByName} time={current.requestedAt} text={current.question} />
      <Message title="Giải trình của đơn vị" name={current.respondedByName} time={current.respondedAt} text={current.responseText} />
      <Message title="Thành phố đã xử lý" name={current.resolvedByName} time={current.resolvedAt} text={current.resolutionNote} />
      {current.status === 'EXPIRED' && <p className="text-sm text-amber-800">Đã hết hạn. Đơn vị chưa gửi giải trình.</p>}
      {!current.canRespond && previous && (
        <div role="alert" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
          Yêu cầu đã thay đổi. Nội dung bạn soạn chưa được gửi.
          <p className="mt-1 whitespace-pre-wrap break-words">{previous}</p>
        </div>
      )}
      {action && <ExplanationForm key={key} draftKey={key} drafts={drafts} action={action}
        disabled={writes?.busy} onSaved={onSaved} onConflict={checkConflict}
        submit={(text, requestId) => {
          const save = () => action === 'response' ? respondToExplanationRequest(item.id, text, requestId)
            : resolveExplanationRequest(item.id, text, requestId);
          return writes ? writes.run(save) : save();
        }} />}
    </section>
  );
}

function matchesOccurrence(item: SchoolCityExplanation, file: ExplanationEvidence) {
  return item.criterionCode === file.criterionCode.toUpperCase() &&
    item.evidenceId === file.evidenceId &&
    (item.declarationId ?? null) === (file.declarationId ?? null) &&
    (item.requirementId ?? null) === (file.requirementId ?? null);
}

export function EvidenceExplanationPanel({ detail, ...file }: ExplanationEvidence & { detail: ExplanationDetail }) {
  const { actorId, applicationId, track, items, capabilities, drafts, writes, reload } = detail;
  if (!capabilities?.enabled || !applicationId || !file.evidenceId) return null;
  const { submittedRevision, forwardingBatchId } = capabilities;
  const history = items.filter(item => matchesOccurrence(item, file));
  const active = history.find(item => item.status !== 'RESOLVED');
  const key = JSON.stringify([actorId, track, applicationId, forwardingBatchId, submittedRevision,
    file.criterionCode, file.requirementId, file.declarationId, file.evidenceId]);
  const pending = drafts?.get(key)?.text;
  const canAsk = capabilities.canRequest && !active && submittedRevision && forwardingBatchId;
  if (!canAsk && !history.length) return null;

  return (
    <section className="min-w-0 space-y-3 rounded-xl border border-[#CDE2F5] bg-white p-3 text-left text-[#172B40]">
      <div className="flex flex-wrap items-center gap-2 text-sm font-semibold text-[#086DAE]">
        <MessageSquareText size={16} />{active ? EXPLANATION_STATUS_LABELS[active.status] : 'Giải trình với đơn vị'}
      </div>
      <p className="text-xs text-[#526B7C]">{capabilities.unitName} · Hạn trả lời {formatVietnamTimestampVi(active?.closesAt ?? capabilities.closesAt)}</p>
      {active && <ExplanationResponse key={active.id} item={active} actorId={actorId} drafts={drafts} writes={writes} onSaved={reload} />}
      {active && pending && <p role="alert" className="whitespace-pre-wrap text-sm text-amber-800">Đã có yêu cầu cho tệp này. Câu hỏi chưa gửi của bạn — {pending}</p>}
      {canAsk && <details key={key} open={Boolean(pending || !history.length)}>
        <summary className="mb-2 cursor-pointer text-sm font-semibold text-[#086DAE]">
          {history.length ? 'Hỏi thêm về minh chứng này' : 'Yêu cầu giải trình'}
        </summary>
        <ExplanationForm key={key} draftKey={key} drafts={drafts} action="request" disabled={writes.busy}
          onSaved={reload} onConflict={async () => reload()}
          submit={(question, requestId) => writes.run(() => createExplanationRequest({
            ...file, track, applicationId, submittedRevision, forwardingBatchId, question, requestId,
          }))} />
      </details>}
      {history.filter(item => item.status === 'RESOLVED').map(item => (
        <details key={item.id} open={detail.focusItem?.id === item.id}>
          <summary className="cursor-pointer text-sm text-[#087E68]">Đã xử lý · {formatVietnamTimestampVi(item.resolvedAt)}</summary>
          <ExplanationResponse item={item} actorId={actorId} onSaved={reload} />
        </details>
      ))}
    </section>
  );
}
