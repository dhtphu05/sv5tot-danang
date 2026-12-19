import { useEffect, useRef, useState, type RefObject } from 'react';
import { ArrowLeft, ExternalLink, FileText, RefreshCw, Search } from 'lucide-react';
import { formatVietnamTimestampVi } from '@5tot/contracts';
import { Button } from '../../../components/buttons/Button';
import { CRITERIA_LIST } from '../../../tokens';
import { ExplanationResponse } from './EvidenceExplanationPanel';
import { buildExplanationInbox, cityTabs, explanationReviewUrl, nextExplanationId, schoolTabs } from './explanationInbox';
import { getProgramError, openProgramDocument, resolveExplanationEvidence } from './programReviewApi';
import { SCHOOL_PROGRAM_LABELS } from './programReviewData';
import { EXPLANATION_TRACKS, type ExplanationTrack, type SchoolCityExplanation } from './schoolCityExplanationApi';
import { useSchoolCityExplanationDetail, type useSchoolCityExplanationQueue } from './useSchoolCityExplanations';

type Inbox = ReturnType<typeof useSchoolCityExplanationQueue>;
type Status = SchoolCityExplanation['status'];
type QueueProps = { actorId: string; queue: Inbox; school: boolean };

function context(item: SchoolCityExplanation) {
  const criterion = item.criterionCode === 'OTHER_ACHIEVEMENTS' ? 'Thành tích khác' :
    CRITERIA_LIST.find(c => c.id.toUpperCase() === item.criterionCode)?.name ?? item.criterionCode;
  return [criterion, item.contextLabel].filter(Boolean).join(' · ');
}

function OriginalEvidence({ item }: { item: SchoolCityExplanation }) {
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  async function open() {
    setError('');
    setLoading(true);
    try {
      await openProgramDocument(() => resolveExplanationEvidence(item.id));
    } catch (cause) {
      setError(getProgramError(cause));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 p-3">
      <div className="flex min-w-0 items-center gap-2">
        <FileText className="shrink-0 text-[#096892]" aria-hidden size={18} />
        <div className="min-w-0">
          <p className="font-semibold [overflow-wrap:anywhere]">{item.fileName}</p>
          <p className="text-xs text-slate-600">Bản đã chuyển · Chỉ xem</p>
        </div>
      </div>
      <Button size="sm" type="button" iconTrailing={<ExternalLink size={13} aria-hidden />} isLoading={loading} onClick={open}>
        Xem bản gốc<span className="sr-only"> trong tab mới</span>
      </Button>
      {error && <p role="alert" className="w-full text-red-800">{error}</p>}
    </div>
  );
}

function SchoolExplanationDetail({ selected, actorId, queue, onSaved }: {
  selected: SchoolCityExplanation;
  actorId: string;
  queue: Inbox;
  onSaved: (updated: SchoolCityExplanation) => void;
}) {
  const detail = useSchoolCityExplanationDetail(selected.track, actorId, selected.applicationId);
  if (detail.loading) return <p role="status">Đang tải nội dung giải trình…</p>;
  const item = detail.items.find(row => row.id === selected.id);
  if (!item || detail.error) return (
    <div className="space-y-2">
      <p role="alert">{detail.error || 'Yêu cầu đã thay đổi hoặc không còn thuộc đơn vị.'}</p>
      <Button type="button" size="sm" onClick={() => { detail.reload(); queue.reload(); }}>Tải lại</Button>
    </div>
  );
  return (
    <>
      <div>
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-[#426483]">
          <span>{SCHOOL_PROGRAM_LABELS[item.track]} · {item.applicationId}</span>
          <span className="rounded-md bg-slate-100 px-2 py-1">{schoolTabs[item.status]}</span>
        </div>
        <h2 className="text-lg font-bold">{item.applicantLabel || item.applicationId}</h2>
        <p className="text-slate-600">{context(item)}</p>
        <p className="mt-1 text-xs text-[#096892]">Hạn trả lời · {formatVietnamTimestampVi(item.closesAt)} (giờ Việt Nam)</p>
      </div>
      <OriginalEvidence key={'file:' + item.id} item={item} />
      <ExplanationResponse key={item.id} item={item} actorId={actorId} drafts={queue.drafts}
        onSaved={updated => { detail.reload(updated); onSaved(updated); }} />
    </>
  );
}

function ExplanationGroup({ group, selectedId, school, openDetail, activeRef }: {
  group: SchoolCityExplanation[];
  selectedId?: string;
  school: boolean;
  openDetail: (id: string) => void;
  activeRef: RefObject<HTMLButtonElement | null>;
}) {
  const first = group[0];
  return (
    <div className="divide-y divide-slate-200 [overflow-wrap:anywhere]">
      <div className="flex items-center justify-between gap-2 bg-slate-50 px-4 py-3">
        <div>
          <h2 className="text-sm font-bold">{first.applicantLabel || first.applicationId}</h2>
          <p className="text-xs text-slate-600">{first.applicationId} · {SCHOOL_PROGRAM_LABELS[first.track]}{!school && first.unitName && ' · ' + first.unitName}</p>
        </div>
        <span className="shrink-0 text-xs font-medium text-slate-600">{group.length} mục</span>
      </div>
      {group.map(item => {
        const body = (
          <span className="block min-w-0">
            <span className="block font-semibold">{item.fileName}</span>
            <span className="block text-xs text-slate-600">{context(item)}</span>
            <span className="block pt-1 text-xs text-slate-600">Hạn trả lời · {formatVietnamTimestampVi(item.closesAt)}</span>
          </span>
        );
        const style = 'flex w-full cursor-pointer items-center justify-between gap-2 border-l-4 border-l-transparent py-3 pl-3 pr-4 text-left hover:bg-slate-50 focus-visible:outline-offset-[-3px] aria-current:border-l-[#007EE5] aria-current:bg-[#EDF7FF] aria-current:text-[#065DA4]';
        return school ? (
          <button type="button" key={item.id} className={style} aria-current={selectedId === item.id}
            ref={selectedId === item.id ? activeRef : null} onClick={() => openDetail(item.id)}>{body}</button>
        ) : (
          <a key={item.id} className={style} aria-current={selectedId === item.id}
            href={explanationReviewUrl(item)} target="_blank" rel="noopener noreferrer">
            {body}
            <span className="flex shrink-0 items-center gap-1 text-xs font-semibold text-[#096892]">
              Mở hồ sơ <ExternalLink size={14} aria-hidden /><span className="sr-only">trong tab mới</span>
            </span>
          </a>
        );
      })}
    </div>
  );
}

function ExplanationInbox({ actorId, queue, school }: QueueProps) {
  const tabs = school ? schoolTabs : cityTabs;
  const [selectedId, setSelectedId] = useState(() =>
    typeof window === 'undefined' ? undefined : new URLSearchParams(window.location.search).get('explanationId') || undefined
  );
  const target = queue.items.find(item => item.id === selectedId);
  const [tab, setTab] = useState<Status>(school ? 'REQUESTED' : 'RESPONDED');
  const status = target?.status ?? tab;
  const [track, setTrack] = useState<ExplanationTrack | ''>('');
  const [search, setSearch] = useState('');
  const [notice, setNotice] = useState('');
  const detailRef = useRef<HTMLElement>(null);
  const activeRef = useRef<HTMLButtonElement>(null);
  const { groups, rows, counts } = buildExplanationInbox(queue.items, status, track, search);
  const selected = selectedId ? target : rows[0];

  // Keep the draft attached to this request if another officer answers during a refresh.
  useEffect(() => {
    if (school && !selectedId && selected) setSelectedId(selected.id);
  }, [school, selectedId, selected]);

  function select(id?: string, nextTab = status) {
    setTab(nextTab);
    setSelectedId(id);
    setNotice('');
  }

  function openDetail(id: string) {
    select(id);
    if (window.matchMedia('(max-width: 1023px)').matches) {
      detailRef.current?.focus();
      detailRef.current?.scrollIntoView();
    }
  }

  function onSaved(updated: SchoolCityExplanation) {
    queue.reload(updated);
    const next = nextExplanationId(rows, updated.id);
    setSelectedId(current => current && current !== updated.id ? current : next);
    setNotice('Đã gửi giải trình cho ' + updated.fileName + '. ' +
      (next ? 'Đã mở yêu cầu tiếp theo.' : 'Xem lại trong mục Đã gửi.'));
  }

  return (
    <>
      <nav aria-label="Trạng thái giải trình" className="flex flex-wrap gap-x-5 border-b border-[#DCE7EE]">
        {(Object.keys(tabs) as Status[]).map(key => (
          <button type="button" key={key} aria-pressed={status === key}
            onClick={() => select(undefined, key)}
            className="flex min-h-11 cursor-pointer items-center gap-1.5 border-b-2 border-transparent font-semibold text-slate-600 hover:text-[#096892] aria-pressed:border-[#007EE5] aria-pressed:text-[#096892]">
            {tabs[key]} <span className="rounded-full bg-[#E7EFF7] px-2 text-xs leading-5">{counts[key]}</span>
          </button>
        ))}
      </nav>
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex w-full items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 focus-within:outline-2 focus-within:outline-[#0D78AE] sm:w-96">
          <Search size={16} aria-hidden className="text-slate-500" />
          <input type="search" value={search} aria-label="Tìm yêu cầu" placeholder="Tìm tên, MSSV, mã hồ sơ, tệp…"
            className="min-w-0 flex-1 py-2 outline-none" onChange={e => { setSearch(e.target.value); select(); }} />
        </label>
        <select aria-label="Loại hồ sơ" value={track} className="rounded-lg border border-slate-300 bg-white px-3 py-2"
          onChange={e => { setTrack(e.target.value as ExplanationTrack | ''); select(); }}>
          <option value="">Tất cả loại hồ sơ</option>
          {EXPLANATION_TRACKS.map(key => <option key={key} value={key}>{SCHOOL_PROGRAM_LABELS[key]}</option>)}
        </select>
        <span className="ml-auto text-xs text-slate-600">{rows.length} yêu cầu · {groups.length} hồ sơ</span>
      </div>
      {notice && <p role="status" className="rounded-lg bg-emerald-50 p-3 text-emerald-800 [overflow-wrap:anywhere]">{notice}</p>}
      {selectedId && !target ? (
        <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-6">
          <p role="alert">Không tìm thấy yêu cầu trong phạm vi hiện tại.</p>
          <Button type="button" size="sm" onClick={() => select()}>Quay lại danh sách</Button>
        </div>
      ) : !selected ? (
        <p className="rounded-xl border border-slate-200 bg-white p-6 text-center text-slate-600">Không có yêu cầu phù hợp.</p>
      ) : (
        <div className={school ? 'grid items-start gap-4 lg:grid-cols-[minmax(300px,36%)_minmax(0,1fr)]' : ''}>
          <section aria-label="Danh sách yêu cầu" className={`min-w-0 overflow-y-auto rounded-xl border border-slate-200 bg-white ${school ? 'max-h-[45vh] lg:max-h-[72vh]' : ''}`}>
            {groups.map(group => (
              <ExplanationGroup key={group[0].track + ':' + group[0].applicationId}
                group={group} school={school} selectedId={selectedId ?? (school ? selected?.id : undefined)}
                openDetail={openDetail} activeRef={activeRef} />
            ))}
          </section>
          {school && (
            <section ref={detailRef} aria-label="Nội dung giải trình" tabIndex={-1}
              className="min-w-0 scroll-mt-20 space-y-4 rounded-xl border border-slate-200 bg-white p-4 [overflow-wrap:anywhere] lg:p-5">
              <Button type="button" size="sm" variant="quiet" className="lg:hidden" iconLeading={<ArrowLeft size={14} />}
                onClick={() => { activeRef.current?.focus(); activeRef.current?.scrollIntoView({ block: 'center' }); }}>Danh sách yêu cầu</Button>
              <SchoolExplanationDetail key={selected.status} actorId={actorId} selected={selected} queue={queue} onSaved={onSaved} />
            </section>
          )}
        </div>
      )}
    </>
  );
}

export function SchoolCityExplanationQueue(props: QueueProps) {
  const { queue, school } = props;
  return (
    <div className="mx-auto max-w-[1280px] space-y-4 p-4 text-[13px] text-[#172A3A] sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-[22px] font-bold">{school ? 'Giải trình với Thành phố' : 'Giải trình của các đơn vị'}</h1>
          <p className="text-slate-600">{school ? 'Chọn từng minh chứng để xem yêu cầu và trả lời bằng văn bản.' : 'Chọn một yêu cầu để mở đúng minh chứng trong tab mới.'}</p>
        </div>
        <Button size="sm" type="button" iconLeading={<RefreshCw size={14} />} onClick={() => queue.reload()}>Tải lại</Button>
      </div>
      {queue.error && <p role="alert" className="text-red-800">Danh sách có thể chưa đầy đủ. {queue.error}</p>}
      {queue.loading ? <p role="status">Đang tải yêu cầu giải trình…</p> :
        queue.visible ? <ExplanationInbox {...props} /> :
          !queue.error && <p>Chưa mở giải trình cho phạm vi này.</p>}
    </div>
  );
}
