import { useEffect, useRef, useState } from 'react';
import { FileText, Send } from 'lucide-react';
import { formatVietnamTimestampVi, parseVietnamTimestampToIso } from '@5tot/contracts';
import { Button } from '../../../components/buttons/Button';
import { Dialog } from '../../../components/feedback/Dialog';
import { BackendApiError } from '../../../shared/api/httpClient';
import type { Season } from '../../adminTypes';
import type { SchoolForwardingBatchDto } from '../../schoolReviewTypes';
import {
  confirmProgramBatch,
  getProgramBatch,
  getProgramError,
  loadProgramReviews,
  openProgramDocument,
  resolveProgramDecisionFile,
  saveProgramBatchDraft,
  uploadProgramDecisionFile,
  type SchoolProgramScope,
} from './programReviewApi';
import { eligibleProgramSelection, SCHOOL_PROGRAM_LABELS, type ProgramReviewApplication } from './programReviewData';

interface ProgramSchoolForwardingPanelProps {
  scope: SchoolProgramScope;
  unitName: string;
  season?: Season;
}

export function ProgramSchoolForwardingPanel({ scope, unitName, season }: ProgramSchoolForwardingPanelProps) {
  const [records, setRecords] = useState<ProgramReviewApplication[]>([]);
  const [batch, setBatch] = useState<SchoolForwardingBatchDto | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [note, setNote] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [fileInputVersion, setFileInputVersion] = useState(0);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState<'save' | 'upload' | 'confirm' | ''>('');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const attempt = useRef<{ version: number; key: string } | null>(null);

  function applyBatch(next: SchoolForwardingBatchDto | null, list: ProgramReviewApplication[]) {
    setBatch(next);
    const saved = next?.selectedApplicationIds || [];
    setSelectedIds(next?.status === 'FORWARDED' ? saved : eligibleProgramSelection(list, saved));
    setNote(next?.forwardingNote || '');
  }

  useEffect(() => {
    let disposed = false;
    setLoading(true);
    setLoadFailed(false);
    void Promise.all([loadProgramReviews(scope), getProgramBatch(scope)]).then(([list, next]) => {
      if (!disposed) {
        setRecords(list);
        applyBatch(next, list);
      }
    }).catch((cause: unknown) => {
      if (!disposed) {
        setError(getProgramError(cause));
        setLoadFailed(true);
      }
    }).finally(() => { if (!disposed) setLoading(false); });
    return () => { disposed = true; };
  }, [scope, revision]);

  const forwarded = batch?.status === 'FORWARDED';
  const eligibleIds = new Set(eligibleProgramSelection(records, records.map(({ id }) => id)));
  const visibleRecords = records.filter(({ id }) => forwarded ? selectedIds.includes(id) : eligibleIds.has(id));
  const savedIds = new Set(batch?.selectedApplicationIds || []);
  const hasUnsavedChanges = batch == null || selectedIds.length !== savedIds.size || !selectedIds.every((id) => savedIds.has(id)) || note.trim() !== (batch.forwardingNote || '');
  const canConfirm = Boolean(!forwarded && !hasUnsavedChanges && selectedIds.length && batch?.decisionFileId && !file);
  const t04 = parseVietnamTimestampToIso(season?.collectiveSubmissionCloseAt || season?.collectiveSubmissionDeadline, { isEndOfDay: true });
  const t03 = parseVietnamTimestampToIso(season?.schoolForwardingCloseAt || season?.schoolForwardingDeadline, { isEndOfDay: true });

  async function run(action: 'save' | 'upload' | 'confirm', operation: () => Promise<void>) {
    setBusy(action);
    setError('');
    setNotice('');
    try {
      await operation();
    } catch (cause) {
      setError(getProgramError(cause));
      if (cause instanceof BackendApiError && cause.status === 409) {
        setConfirmOpen(false);
        setRevision((current) => current + 1);
      }
    } finally {
      setBusy('');
    }
  }

  function saveDraft() {
    return run('save', async () => {
      const saved = await saveProgramBatchDraft(scope, selectedIds, note.trim());
      applyBatch(saved, records);
      setNotice('Đã lưu danh sách đề nghị.');
    });
  }

  function attachDocument() {
    if (!file || !batch) return;
    return run('upload', async () => {
      const saved = await uploadProgramDecisionFile(scope, file, batch);
      setBatch(saved);
      setFile(null);
      setFileInputVersion((value) => value + 1);
      setNotice('Đã đính kèm công văn của đợt chuyển.');
    });
  }

  function confirmBatch() {
    if (!canConfirm || !batch) return;
    return run('confirm', async () => {
      if (attempt.current?.version !== batch.version) attempt.current = { key: crypto.randomUUID(), version: batch.version };
      await confirmProgramBatch(scope, batch, attempt.current.key);
      const [list, next] = await Promise.all([loadProgramReviews(scope), getProgramBatch(scope)]);
      setRecords(list);
      applyBatch(next, list);
      setConfirmOpen(false);
      setNotice('Đã chốt danh sách và chuyển hồ sơ đến Thành phố.');
    });
  }

  return (
    <section className="mx-auto w-full max-w-[1280px] space-y-5 p-6 pb-24">
      <div className="border-b border-[#DCE7EE] pb-4">
        <p className="text-xs font-semibold text-[#526B7C]">{unitName}</p>
        <h1 className="mt-0.5 text-[20px] font-extrabold text-[#0F2335]">Danh sách đề nghị · {SCHOOL_PROGRAM_LABELS[scope.track]}</h1>
        <p className="mt-1 text-[13px] text-[#526B7C]">
          Chốt một đợt cho loại hồ sơ này sau khi T04 đóng{t04 ? ` (${formatVietnamTimestampVi(t04)})` : ''} và trước hạn T03{t03 ? ` (${formatVietnamTimestampVi(t03)})` : ''}.
        </p>
      </div>
      {error && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-red-50 p-3 text-sm text-red-800">
          <span>{error}</span>
          {loadFailed && <Button size="sm" onClick={() => { setError(''); setRevision((current) => current + 1); }}>Tải lại</Button>}
        </div>
      )}
      {notice && <p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</p>}
      {loading ? <p role="status" className="text-sm text-[#526B7C]">Đang tải danh sách đề nghị…</p> : !loadFailed && (
        <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1.4fr)_minmax(18rem,1fr)]">
          <section className="overflow-hidden rounded-[14px] border border-[#DCE7EE] bg-white">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#DCE7EE] p-4">
              <div>
                <h2 className="text-[15px] font-bold text-[#172A3A]">{forwarded ? 'Hồ sơ đã chuyển' : 'Hồ sơ được đơn vị đề xuất'}</h2>
                <p className="mt-0.5 text-xs text-[#526B7C]">{selectedIds.length} hồ sơ {forwarded ? 'đã chuyển' : 'được chọn'}</p>
              </div>
              {!forwarded && visibleRecords.length > 0 && (
                <Button size="sm" disabled={Boolean(busy)} onClick={() => setSelectedIds(selectedIds.length === eligibleIds.size ? [] : [...eligibleIds])}>
                  {selectedIds.length === eligibleIds.size ? 'Bỏ chọn tất cả' : 'Chọn tất cả'}
                </Button>
              )}
            </div>
            {visibleRecords.length ? (
              <ul className="divide-y divide-[#DCE7EE]">
                {visibleRecords.map((record) => (
                  <li key={`${record.source}:${record.id}`}>
                    <label className="flex gap-3 px-4 py-3">
                      {!forwarded && <input type="checkbox" className="mt-0.5" checked={selectedIds.includes(record.id)} disabled={Boolean(busy)} onChange={(event) => setSelectedIds((current) => event.target.checked ? [...current, record.id] : current.filter((id) => id !== record.id))} />}
                      <span className="min-w-0">
                        <span className="block text-sm font-semibold text-[#172A3A]">{record.title}</span>
                        <span className="block text-xs text-[#526B7C]">{[record.code, record.institutionName, record.categoryName].filter(Boolean).join(' · ')}</span>
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            ) : <p className="p-5 text-sm text-[#526B7C]">Chưa có hồ sơ đủ điều kiện chuyển.</p>}
          </section>
          <section className="space-y-4 rounded-[14px] border border-[#DCE7EE] bg-white p-4">
            <div>
              <h2 className="text-[15px] font-bold text-[#172A3A]">Công văn của đợt chuyển</h2>
              {scope.track === 'WHITE_BIRD' && <p className="mt-1 text-xs text-[#526B7C]">Đính kèm công văn chung của đơn vị dành cho danh sách 9/1. Minh chứng WB01 nằm trong từng hồ sơ.</p>}
            </div>
            {batch?.decisionFileName && (
              <Button size="sm" iconLeading={<FileText size={15} />} onClick={() => void openProgramDocument(() => resolveProgramDecisionFile(batch)).catch((cause: unknown) => setError(getProgramError(cause)))}>{batch.decisionFileName}</Button>
            )}
            {forwarded ? (
              <div className="space-y-1 text-sm text-[#526B7C]">
                <p className="font-bold text-emerald-700">Đã chốt và chuyển Thành phố</p>
                {batch.submittedAt && <p>{formatVietnamTimestampVi(batch.submittedAt)}</p>}
                {note && <p className="whitespace-pre-wrap">{note}</p>}
              </div>
            ) : (
              <>
                <label className="block space-y-1 text-xs font-semibold text-[#526B7C]">
                  <span>{batch?.decisionFileId ? 'Thay tệp PDF' : 'Tệp PDF công văn'}</span>
                  <input type="file" key={fileInputVersion} className="block w-full rounded-lg border border-[#DCE7EE] bg-[#F8FBFD] p-2 text-[13px]" accept="application/pdf,.pdf" disabled={Boolean(busy)} onChange={(event) => setFile(event.target.files?.[0] || null)} />
                </label>
                <Button size="sm" disabled={!file || !batch || Boolean(busy)} isLoading={busy === 'upload'} onClick={() => void attachDocument()}>Tải PDF lên</Button>
                {!batch && <p className="text-xs text-[#526B7C]">Lưu bản nháp danh sách trước khi tải công văn lên.</p>}
                <label className="block space-y-1 text-xs font-semibold text-[#526B7C]">
                  <span>Ghi chú gửi Thành phố</span>
                  <textarea className="block w-full rounded-lg border border-[#DCE7EE] bg-[#F8FBFD] px-3 py-2 text-[13px]" rows={3} value={note} disabled={Boolean(busy)} onChange={(event) => setNote(event.target.value)} />
                </label>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" disabled={!hasUnsavedChanges || Boolean(busy)} isLoading={busy === 'save'} onClick={() => void saveDraft()}>Lưu bản nháp</Button>
                  <Button size="sm" variant="primary" iconLeading={<Send size={14} />} disabled={!canConfirm || Boolean(busy)} onClick={() => { setError(''); setConfirmOpen(true); }}>Chốt và chuyển Thành phố</Button>
                </div>
              </>
            )}
          </section>
        </div>
      )}
      <Dialog
        isOpen={confirmOpen}
        onClose={() => { if (!busy) setConfirmOpen(false); }}
        title="Chốt đợt chuyển Thành phố"
        description={`Chuyển ${selectedIds.length} hồ sơ ${SCHOOL_PROGRAM_LABELS[scope.track]} đã chọn cùng công văn đã tải lên. Danh sách sẽ được khóa sau khi chuyển.`}
        primaryAction={{ label: 'Xác nhận chuyển', onClick: () => void confirmBatch(), isLoading: busy === 'confirm' }}
        secondaryAction={{ label: 'Quay lại', onClick: () => { if (!busy) setConfirmOpen(false); } }}
      >
        {error && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      </Dialog>
    </section>
  );
}
