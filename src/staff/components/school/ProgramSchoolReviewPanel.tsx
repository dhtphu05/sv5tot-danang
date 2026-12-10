import { useEffect, useState } from 'react';
import { ArrowLeft, Eye, Search } from 'lucide-react';
import { Button } from '../../../components/buttons/Button';
import { BackendApiError } from '../../../shared/api/httpClient';
import { getProgramError, loadProgramReviews, openProgramDocument, resolveProgramEvidence, saveProgramReview, type ProgramReviewAction, type SchoolProgramScope } from './programReviewApi';
import { SCHOOL_PROGRAM_LABELS, SCHOOL_PROGRAM_STATUS_LABELS, type ProgramReviewApplication, type ProgramReviewCriterion } from './programReviewData';
import { UnitAmendmentEditor } from './UnitAmendmentEditor';
import { UnitAmendmentHistory } from './UnitAmendmentHistory';

const fieldClass = 'w-full rounded-[8px] border border-[#DCE7EE] bg-[#F8FBFD] px-3 py-2 text-[13px] text-[#172A3A] focus-visible:outline-2 focus-visible:outline-[#0D78AE]';

interface ProgramSchoolReviewPanelProps {
  scope: SchoolProgramScope;
  unitName: string;
}

export function ProgramSchoolReviewPanel({ scope, unitName }: ProgramSchoolReviewPanelProps) {
  const [records, setRecords] = useState<ProgramReviewApplication[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState('');
  const [amendedId, setAmendedId] = useState('');

  useEffect(() => {
    let disposed = false;
    setLoading(true);
    setError('');
    void loadProgramReviews(scope).then(
      (list) => { if (!disposed) setRecords(list); },
      (cause: unknown) => { if (!disposed) setError(getProgramError(cause)); },
    ).finally(() => { if (!disposed) setLoading(false); });
    return () => { disposed = true; };
  }, [scope, revision]);

  const selected = records.find((record) => record.id === selectedId);
  const normalizedQuery = query.trim().toLocaleLowerCase('vi');
  const filtered = records.filter((record) => (
    (!statusFilter || record.schoolReview.status === statusFilter) &&
    [record.code, record.title, record.institutionName, record.preparerName].some((value) => value.toLocaleLowerCase('vi').includes(normalizedQuery))
  ));

  return (
    <section className="mx-auto w-full max-w-[1280px] space-y-5 p-6 pb-24">
      <div className="border-b border-[#DCE7EE] pb-4">
        <div className="text-[12px] font-semibold text-[#526B7C]">{unitName}</div>
        <h1 className="mt-0.5 text-[20px] font-extrabold text-[#0F2335]">Hồ sơ sơ tuyển · {SCHOOL_PROGRAM_LABELS[scope.track]}</h1>
      </div>
      {error && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-red-50 p-3 text-sm text-red-800">
          <span>{error}</span>
          <Button size="sm" onClick={() => setRevision((value) => value + 1)}>Tải lại</Button>
        </div>
      )}
      {loading ? <p role="status" className="text-sm text-[#526B7C]">Đang tải hồ sơ sơ tuyển…</p> : selected ? (
        <ProgramReviewWorkspace
          key={`${selected.source}:${selected.id}`}
          app={selected}
          scope={scope}
          onBack={() => setSelectedId('')}
          onUpdated={(schoolReview) => setRecords((current) => current.map((record) => record.id === selected.id ? { ...record, schoolReview } : record))}
          onConflict={() => setRevision((value) => value + 1)}
          onAmended={() => {
            setAmendedId(selected.id);
            setRevision((value) => value + 1);
          }}
          didAmend={amendedId === selected.id}
        />
      ) : !error && (
        <div className="overflow-hidden rounded-[14px] border border-[#DCE7EE] bg-white">
          <div className="flex flex-wrap gap-3 border-b border-[#DCE7EE] p-4">
            <label className="relative min-w-48 flex-1">
              <span className="sr-only">Tìm theo tên, mã hồ sơ hoặc trường</span>
              <Search aria-hidden="true" size={16} className="absolute left-3 top-2.5 text-[#728391]" />
              <input className={`${fieldClass} pl-9`} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Tìm theo tên, mã hồ sơ hoặc trường" />
            </label>
            <label>
              <span className="sr-only">Trạng thái sơ tuyển</span>
              <select className={fieldClass} value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
                <option value="">Tất cả trạng thái</option>
                {Object.entries(SCHOOL_PROGRAM_STATUS_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
          </div>
          {filtered.length ? (
            <ul className="divide-y divide-[#DCE7EE]">
              {filtered.map((record) => (
                <li key={`${record.source}:${record.id}`} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-[13.5px] font-bold text-[#172A3A]">{record.title}</p>
                    <p className="mt-0.5 text-xs text-[#526B7C]">{[record.code, record.institutionName, record.preparerName].filter(Boolean).join(' · ')}</p>
                  </div>
                  <span className="rounded-md bg-[#EAF6FC] px-2 py-1 text-xs font-semibold text-[#096892]">{SCHOOL_PROGRAM_STATUS_LABELS[record.schoolReview.status]}</span>
                  <Button size="sm" onClick={() => setSelectedId(record.id)}>{record.schoolReview.status === 'forwarded' ? 'Xem hồ sơ' : 'Mở sơ tuyển'}</Button>
                </li>
              ))}
            </ul>
          ) : <p className="p-6 text-sm text-[#526B7C]">{records.length ? 'Không có hồ sơ khớp bộ lọc.' : 'Chưa có hồ sơ sơ tuyển trong mùa này.'}</p>}
        </div>
      )}
    </section>
  );
}

interface ProgramReviewWorkspaceProps {
  app: ProgramReviewApplication;
  scope: SchoolProgramScope;
  onBack: () => void;
  onUpdated: (review: ProgramReviewApplication['schoolReview']) => void;
  onConflict: () => void;
  onAmended: () => void;
  didAmend: boolean;
}

function ProgramReviewWorkspace({ app, scope, onBack, onUpdated, onConflict, onAmended, didAmend }: ProgramReviewWorkspaceProps) {
  const review = app.schoolReview;
  const [summaryNote, setSummaryNote] = useState(review.summaryNote || '');
  const [supplementNote, setSupplementNote] = useState('');
  const [supplementCriteria, setSupplementCriteria] = useState<string[]>([]);
  const [pendingAction, setPendingAction] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [hasConflict, setHasConflict] = useState(false);
  const readonly = review.status === 'forwarded' || review.status === 'supplement_requested';
  const required = app.criteria.filter((criterion) => !criterion.optional);
  const canComplete = !review.recheckCriteria?.length && required.every((criterion) => review.criteria?.[criterion.id]);
  const amendmentTrack = scope.track === 'COLLECTIVE' ? 'collective' : 'white-bird';

  async function apply(action: ProgramReviewAction, success: string) {
    setPendingAction(action.action);
    setError('');
    setNotice('');
    try {
      onUpdated(await saveProgramReview(scope, app, action));
      setNotice(success);
      if (action.action === 'request_supplement') {
        setSupplementCriteria([]);
        setSupplementNote('');
      }
    } catch (cause) {
      setError(getProgramError(cause));
      if (cause instanceof BackendApiError && cause.status === 409) setHasConflict(true);
    } finally {
      setPendingAction('');
    }
  }

  return (
    <div className="space-y-4">
      <Button size="sm" variant="quiet" iconLeading={<ArrowLeft size={15} />} onClick={onBack}>Danh sách hồ sơ</Button>
      <div className="rounded-[14px] border border-[#DCE7EE] bg-white p-4">
        <h2 className="text-lg font-bold text-[#172A3A]">{app.title}</h2>
        <div className="mt-1 text-sm text-[#526B7C]">{[app.code, app.institutionName, app.categoryName, app.preparerName].filter(Boolean).join(' · ')}</div>
        <p className="mt-2 text-sm font-semibold text-[#096892]">{SCHOOL_PROGRAM_STATUS_LABELS[review.status]}</p>
        {review.summaryNote && <p className="mt-2 whitespace-pre-wrap text-sm text-[#526B7C]">{review.summaryNote}</p>}
      </div>
      {review.supplement && (
        <section className="space-y-1 rounded-[12px] border border-amber-200 bg-amber-50 p-4 text-[13px] text-amber-900">
          <h3 className="font-bold">Yêu cầu bổ sung · {review.supplement.criteria.join(', ')}</h3>
          <p className="whitespace-pre-wrap">{review.supplement.note}</p>
          {review.supplement.resolvedAt ? (
            <p className="font-semibold">
              Đơn vị đã xử lý{review.supplement.resolvedByName ? ` · ${review.supplement.resolvedByName}` : ''}
            </p>
          ) : review.supplement.respondedAt && <p>{review.supplement.responseNote || 'Người lập đã gửi hồ sơ bổ sung.'}</p>}
        </section>
      )}
      {error && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-red-50 p-3 text-sm text-red-800">
          <span>{error}</span>
          {hasConflict && <Button size="sm" onClick={onConflict}>Tải lại hồ sơ</Button>}
        </div>
      )}
      {notice && <p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</p>}
      {didAmend && <p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800">Đã lưu bổ sung hồ sơ.</p>}
      <UnitAmendmentEditor track={amendmentTrack} applicationId={app.id} source={app.source}
        busy={Boolean(pendingAction)} onSaved={onAmended} />
      <UnitAmendmentHistory track={amendmentTrack} applicationId={app.id} hasHistory={Boolean(review.lastUnitAmendment)} />
      {app.criteria.map((criterion) => (
        <CriterionReview
          key={`${criterion.id}:${review.version}`}
          criterion={criterion}
          judgment={review.criteria?.[criterion.id]}
          needsRecheck={review.recheckCriteria?.includes(criterion.id)}
          readonly={readonly}
          busy={hasConflict || Boolean(pendingAction)}
          onSave={(judgment, note) => void apply({ action: 'criterion', criterion: criterion.id, judgment, note }, `Đã lưu đánh giá ${criterion.id}.`)}
          onOpenEvidence={(id) => void openProgramDocument(() => resolveProgramEvidence(app, id)).catch((cause: unknown) => setError(getProgramError(cause)))}
        />
      ))}
      {!readonly && (
        <div className="grid gap-4 xl:grid-cols-2">
          <section className="space-y-3 rounded-[12px] border border-[#DCE7EE] bg-white p-4">
            <h3 className="font-bold text-[#172A3A]">Yêu cầu bổ sung</h3>
            <fieldset className="flex flex-wrap gap-3">
              <legend className="mb-1 text-xs text-[#526B7C]">Tiêu chuẩn hoặc thành phần cần bổ sung</legend>
              {app.criteria.map(({ id }) => (
                <label key={id} className="flex items-center gap-1.5 text-sm">
                  <input type="checkbox" checked={supplementCriteria.includes(id)} onChange={(event) => setSupplementCriteria((current) => event.target.checked ? [...current, id] : current.filter((value) => value !== id))} />
                  {id}
                </label>
              ))}
            </fieldset>
            <label className="block text-xs font-semibold text-[#526B7C]">
              Nội dung cần bổ sung
              <textarea className={`${fieldClass} mt-1`} rows={2} maxLength={5000} value={supplementNote} onChange={(event) => setSupplementNote(event.target.value)} />
            </label>
            <Button size="sm" disabled={!supplementNote.trim() || !supplementCriteria.length || hasConflict || Boolean(pendingAction)} onClick={() => void apply({ action: 'request_supplement', criteria: supplementCriteria, note: supplementNote.trim() }, 'Đã gửi yêu cầu bổ sung.')}>Gửi yêu cầu</Button>
          </section>
          <section className="space-y-3 rounded-[12px] border border-[#DCE7EE] bg-white p-4">
            <h3 className="font-bold text-[#172A3A]">Kết luận sơ tuyển</h3>
            {!canComplete && (
              <p className="text-xs text-[#526B7C]">
                {review.recheckCriteria?.length
                  ? 'Xét lại các thành phần vừa bổ sung trước khi ghi kết luận.'
                  : 'Đánh giá tất cả thành phần bắt buộc trước khi ghi kết luận.'}
              </p>
            )}
            <label className="block text-xs font-semibold text-[#526B7C]">
              Nhận xét sơ tuyển
              <textarea className={`${fieldClass} mt-1`} rows={2} maxLength={5000} value={summaryNote} onChange={(event) => setSummaryNote(event.target.value)} />
            </label>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="primary" disabled={!canComplete || hasConflict || Boolean(pendingAction)} onClick={() => void apply({ action: 'complete', recommendation: 'recommended', note: summaryNote.trim() }, 'Đã ghi kết luận đề xuất.')}>Đề xuất</Button>
              <Button size="sm" disabled={!canComplete || !summaryNote.trim() || hasConflict || Boolean(pendingAction)} onClick={() => void apply({ action: 'complete', recommendation: 'not_recommended', note: summaryNote.trim() }, 'Đã ghi kết luận không đề xuất.')}>Không đề xuất</Button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}

interface CriterionReviewProps {
  criterion: ProgramReviewCriterion;
  judgment?: { status: 'met' | 'not_met'; note?: string };
  needsRecheck?: boolean;
  readonly: boolean;
  busy: boolean;
  onSave: (status: 'met' | 'not_met', note: string) => void;
  onOpenEvidence: (id: string) => void;
}

function CriterionReview({ criterion, judgment, needsRecheck, readonly, busy, onSave, onOpenEvidence }: CriterionReviewProps) {
  const [note, setNote] = useState(judgment?.note || '');
  return (
    <section className="space-y-3 rounded-[12px] border border-[#DCE7EE] bg-white p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h3 className="flex-1 text-[14px] font-bold text-[#172A3A]">{criterion.id} · {criterion.title} {criterion.optional && <span className="font-medium text-[#526B7C]">(không bắt buộc)</span>}</h3>
        <span className={`text-xs font-semibold ${needsRecheck ? 'text-[#A55510]' : 'text-[#096892]'}`}>
          {needsRecheck ? 'Cần xét lại' : judgment?.status === 'met' ? 'Đạt' : judgment?.status === 'not_met' ? 'Chưa đạt' : 'Chưa đánh giá'}
        </span>
      </div>
      {Boolean(criterion.details?.length) && (
        <dl className="grid gap-3 rounded-lg bg-[#F8FBFD] p-3 text-[13px] sm:grid-cols-2">
          {criterion.details?.map(({ label, value }) => <div key={label}><dt className="text-xs text-[#526B7C]">{label}</dt><dd className="whitespace-pre-wrap break-words text-[#172A3A]">{value}</dd></div>)}
        </dl>
      )}
      {criterion.evidence.length ? (
        <ul className="flex flex-wrap gap-2">
          {criterion.evidence.map((file) => (
            <li key={file.id}>
              <Button size="sm" iconLeading={<Eye size={14} />} onClick={() => onOpenEvidence(file.id)}>{file.name}</Button>
            </li>
          ))}
        </ul>
      ) : <p className="text-xs text-[#526B7C]">Chưa có tệp minh chứng.</p>}
      {readonly ? judgment?.note && <p className="whitespace-pre-wrap text-[13px] text-[#526B7C]">{judgment.note}</p> : (
        <div className="flex flex-wrap items-end gap-2">
          <label className="min-w-48 flex-1 text-xs font-semibold text-[#526B7C]">
            Nhận xét {criterion.id}
            <input className={`${fieldClass} mt-1`} maxLength={5000} value={note} onChange={(event) => setNote(event.target.value)} />
          </label>
          <Button size="sm" disabled={busy} onClick={() => onSave('met', note.trim())}>Đạt</Button>
          <Button size="sm" disabled={busy} onClick={() => onSave('not_met', note.trim())}>Chưa đạt</Button>
        </div>
      )}
    </section>
  );
}
