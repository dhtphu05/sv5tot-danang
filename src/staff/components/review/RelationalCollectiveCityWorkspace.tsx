import { useEffect, useState } from 'react';
import { Eye } from 'lucide-react';
import { formatVietnamTimestampVi } from '@5tot/contracts';
import { Button } from '../../../components/buttons/Button';
import { CollectiveDocumentPreviewModal } from '../../../components/collective/forms/CollectiveDocumentPreviewModal';
import { Dialog } from '../../../components/feedback/Dialog';
import { COLLECTIVE_STATUS_LABELS, type CollectiveRequirementId } from '../../collectiveTypes';
import { isCollectiveCityEligible, isCollectiveWaitingForSchoolTransfer, WAITING_FOR_SCHOOL_TRANSFER_LABEL } from '../../programCityEligibility';
import type { StaffUser } from '../../types';
import { getProgramError, openProgramDocument, resolveProgramEvidence } from '../school/programReviewApi';
import { getRelationalCollectiveCriteria, type ProgramReviewCriterion } from '../school/programReviewData';
import { ProgramForwardingDocumentButton } from './ProgramForwardingDocumentButton';
import { EXPLANATION_COMMITTEE_BLOCK, explanationBlocksCommittee, type ExplanationDetail } from '../school/useSchoolCityExplanations';
import { RecallReviewDialog } from './RecallReviewDialog';
import { ReviewExplanationNotice } from './ReviewExplanationNotice';
import { locateProgramEvidence } from './reviewEvidenceLocation';
import { CityAiFile } from './CityAiPanel';
import { EvidenceExplanationPanel } from '../school/EvidenceExplanationPanel';
import {
  completeRelationalCityReview, loadRelationalCityDetail, projectRelationalCityCollective, publishRelationalCommitteeDecision,
  recordRelationalCommitteeDecision, RELATIONAL_JUDGMENT_LABELS, reopenRelationalCityReview,
  reopenRelationalCommitteeDecision, saveRelationalCityJudgment, type RelationalCityCollective,
  type RelationalCityDetail, type RelationalCityJudgment, type RelationalCityJudgmentStatus, type RelationalPublication,
} from './relationalCollectiveCity';

const fieldClass = 'w-full rounded-[8px] border border-[#DCE7EE] bg-[#F8FBFD] px-3 py-2 text-[13px] text-[#172A3A] focus-visible:outline-2 focus-visible:outline-[#0D78AE]';
const cardClass = 'space-y-3 rounded-[12px] border border-[#DCE7EE] bg-white p-4';

interface RelationalCollectiveCityWorkspaceProps {
  application: RelationalCityCollective;
  currentUser: StaffUser;
  onApplicationUpdated?: (application: RelationalCityCollective) => void;
  explanations?: ExplanationDetail;
}

export function RelationalCollectiveCityWorkspace({ application, currentUser, onApplicationUpdated, explanations }: RelationalCollectiveCityWorkspaceProps) {
  const explanationCommitteeBlocked = explanations && explanationBlocksCommittee(explanations);
  const explanationWrites = explanations?.capabilities?.enabled ? explanations.writes : undefined;
  const [detail, setDetail] = useState<RelationalCityDetail | null>(null);
  const [preview, setPreview] = useState<RelationalPreview>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [recallOpen, setRecallOpen] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [note, setNote] = useState('');
  const id = application.id;

  useEffect(() => {
    let disposed = false;
    setLoading(true);
    setError('');
    setDetail(null);
    void loadRelationalCityDetail(id, refresh === 0 ? application : undefined).then(
      (loaded) => { if (!disposed) { setDetail(loaded); setNote(loaded.application.officerSummaryNote || ''); } },
      (cause: unknown) => { if (!disposed) setError(getProgramError(cause)); },
    ).finally(() => { if (!disposed) setLoading(false); });
    return () => { disposed = true; };
  }, [id, refresh]);

  const latest = detail ? projectRelationalCityCollective(detail) : null;
  const current = latest || application;
  const canReviewAtCity = Boolean(latest && isCollectiveCityEligible(latest));
  const waitingForSchoolTransfer = isCollectiveWaitingForSchoolTransfer(current);
  const workflowStatus = detail?.application.workflowStatus;
  const isOfficer = currentUser.primaryRole === 'CITY_OFFICER';
  const isManager = currentUser.primaryRole === 'CITY_MANAGER';
  const isCommittee = currentUser.primaryRole === 'CITY_COMMITTEE';
  const reviewable = workflowStatus === 'CITY_UNASSIGNED' || workflowStatus === 'CITY_ASSIGNED' || workflowStatus === 'CITY_IN_REVIEW' || workflowStatus === 'CITY_SUPPLEMENT_RETURNED';
  const canJudge = canReviewAtCity && isOfficer && reviewable;
  const judgments = detail?.cityRequirementJudgments || [];
  const hasAllJudgments = ['TT01', 'TT02', 'TT03', 'TT04'].every((criterion) => judgments.some((item) => item.requirementCode === criterion && item.judgmentStatus !== 'NOT_REVIEWED'));
  const hasOpenSupplements = Boolean(detail?.application.openSupplementCount);
  const awaitingCouncil = workflowStatus === 'COMMITTEE_PENDING';
  const reviewed = workflowStatus === 'CITY_REVIEW_COMPLETED';
  const unpublishedDecision = workflowStatus === 'FINALIZED_RECOGNIZED' || workflowStatus === 'FINALIZED_NOT_RECOGNIZED';

  async function run(operation: () => Promise<void>, success: string) {
    if (!canReviewAtCity) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      if (explanationWrites) await explanationWrites.run(operation);
      else await operation();
      const loaded = await loadRelationalCityDetail(id);
      const projection = projectRelationalCityCollective(loaded);
      if (!projection) throw new Error('Hồ sơ hiện chưa được tiếp nhận ở cấp Thành phố.');
      setDetail(loaded);
      onApplicationUpdated?.(projection);
      setNotice(success);
    } catch (cause) {
      setError(getProgramError(cause));
      throw cause;
    } finally {
      setBusy(false);
    }
  }

  function openEvidence(code: string, file: RelationalPreview['file']) {
    if (explanations?.capabilities?.enabled) return setPreview({ code, file });
    void openProgramDocument(() => resolveProgramEvidence({ source: 'relational' }, file.id)).catch((cause: unknown) => setError(getProgramError(cause)));
  }

  return (
    <section className="space-y-4">
      <div className={cardClass}>
        <div className="text-[12px] font-semibold text-[#526B7C]">{current.relationalCityRecord.applicationCode} · {current.institutionName} · {current.academicYear}</div>
        <h1 className="text-[20px] font-extrabold text-[#172A3A]">{current.collectiveName}</h1>
        <p className="text-[13px] font-semibold text-[#096892]">
          {waitingForSchoolTransfer ? WAITING_FOR_SCHOOL_TRANSFER_LABEL :
            current.status === 'city_unassigned' ? 'Thành phố đã tiếp nhận' : COLLECTIVE_STATUS_LABELS[current.status]}
        </p>
        {!waitingForSchoolTransfer && current.schoolReview?.forwardedAt && <p className="text-xs text-[#526B7C]">{current.schoolReviewUnitName} chuyển hồ sơ lúc {formatVietnamTimestampVi(current.schoolReview.forwardedAt)}</p>}
        {!waitingForSchoolTransfer && current.schoolReview?.forwardingBatchId && <ProgramForwardingDocumentButton batchId={current.schoolReview.forwardingBatchId} />}
      </div>
      {loading && <p role="status" className="text-sm text-[#526B7C]">Đang tải hồ sơ…</p>}
      {error && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-red-50 p-3 text-sm text-red-800">
          <span>{error}</span><Button size="sm" disabled={busy} onClick={() => setRefresh((value) => value + 1)}>Tải lại hồ sơ</Button>
        </div>
      )}
      {notice && <p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</p>}
      {detail && latest && (
        <>
          {explanations && <ReviewExplanationNotice detail={explanations} onInspect={(item) => {
            const location = locateProgramEvidence(getRelationalCollectiveCriteria(detail), item);
            if (!location) return false;
            setPreview(location);
            return true;
          }} />}
          {preview && explanations && <RelationalEvidencePreview
            key={preview.file.id} {...preview} explanations={explanations} onClose={() => setPreview(undefined)}
          />}
          {getRelationalCollectiveCriteria(detail).map((criterion) => (
            <RelationalCriterionCard
              key={`${id}:${criterion.id}`}
              criterion={criterion}
              judgment={judgments.find((item) => item.requirementCode === criterion.id)}
              canJudge={canJudge}
              busy={busy || Boolean(explanationWrites?.busy)}
              onOpenEvidence={openEvidence}
              onSave={(status, reviewerNote) => void run(() => saveRelationalCityJudgment(id, criterion.id as CollectiveRequirementId, status, reviewerNote), `Đã lưu đánh giá ${criterion.id}.`).catch(() => undefined)}
            />
          ))}
          {canReviewAtCity && isOfficer && (reviewable || reviewed) && <div className={cardClass}>
            <h2 className="text-sm font-bold text-[#172A3A]">Hoàn tất thẩm định Thành phố</h2>
            {explanationCommitteeBlocked && <p className="text-sm text-[#526B7C]">{EXPLANATION_COMMITTEE_BLOCK}</p>}
            {hasOpenSupplements && <p className="text-sm text-[#526B7C]">Hồ sơ còn yêu cầu bổ sung đang mở.</p>}
            <label className="block text-xs font-semibold text-[#526B7C]">Nhận xét tổng hợp<textarea className={`${fieldClass} mt-1`} value={note} maxLength={2000} rows={2} onChange={(event) => setNote(event.target.value)} /></label>
            <Button size="sm" variant="primary" disabled={busy || !hasAllJudgments || hasOpenSupplements || explanationCommitteeBlocked || explanationWrites?.busy} onClick={() => void run(() => completeRelationalCityReview(id, detail.application.version, note.trim()), 'Đã hoàn tất thẩm định và chuyển hồ sơ đến Hội đồng.').catch(() => undefined)}>Hoàn tất và trình Hội đồng</Button>
          </div>}
          {canReviewAtCity && ((isOfficer && (awaitingCouncil || reviewed)) || (isManager && reviewed)) && (
            <div className={cardClass}>
              {current.cityReviewSummaryNote && <p className="whitespace-pre-wrap text-sm text-[#526B7C]">{current.cityReviewSummaryNote}</p>}
              <Button size="sm" disabled={busy || explanationWrites?.busy} onClick={() => setRecallOpen(true)}>Thu hồi và xét lại</Button>
              {recallOpen && <RecallReviewDialog
                onClose={() => setRecallOpen(false)}
                onConfirm={async reason => {
                  await run(() => reopenRelationalCityReview(id, reason, detail.application.version), 'Đã thu hồi hồ sơ để xét lại.');
                  setRecallOpen(false);
                }}
              />}
            </div>
          )}
          {canReviewAtCity && (isCommittee && (awaitingCouncil || unpublishedDecision) || current.finalResult) && (
            <RelationalCommitteeActions
              key={`${id}:${current.status}`}
              application={current}
              canDecide={isCommittee && awaitingCouncil}
              canPublish={isCommittee && unpublishedDecision}
              busy={busy}
              run={run}
            />
          )}
        </>
      )}
    </section>
  );
}

type RelationalPreview = { code: string; file: ProgramReviewCriterion['evidence'][number] };

function RelationalEvidencePreview({ code, file, explanations, onClose }: RelationalPreview & {
  explanations: ExplanationDetail;
  onClose: () => void;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let disposed = false;
    void resolveProgramEvidence({ source: 'relational' }, file.id).then(
      value => { if (!disposed) setUrl(value); },
      cause => { if (!disposed) setError(getProgramError(cause)); },
    );
    return () => { disposed = true; };
  }, [file.id]);
  return <CollectiveDocumentPreviewModal
    previewFile={{ ...file, size: '', uploadedAt: '', status: 'has_evidence' }}
    previewBlobUrl={url}
    isLoadingPreview={!url && !error}
    onClose={onClose}
    onDownload={() => void openProgramDocument(() => resolveProgramEvidence({ source: 'relational' }, file.id))
      .catch((cause: unknown) => setError(getProgramError(cause)))}
    reviewPanel={<>
      {error && <p role="alert" className="text-sm text-red-800">{error}</p>}
      <CityAiFile criterionCode={code} evidenceId={file.id} />
      <EvidenceExplanationPanel detail={explanations} criterionCode={code} evidenceId={file.id} />
    </>}
  />;
}

interface RelationalCriterionCardProps {
  criterion: ProgramReviewCriterion;
  judgment?: RelationalCityJudgment;
  canJudge: boolean;
  busy: boolean;
  onOpenEvidence: (code: string, file: RelationalPreview['file']) => void;
  onSave: (status: RelationalCityJudgmentStatus, note: string) => void;
}

function RelationalCriterionCard({ criterion, judgment, canJudge, busy, onOpenEvidence, onSave }: RelationalCriterionCardProps) {
  const [status, setStatus] = useState<RelationalCityJudgmentStatus>(judgment?.judgmentStatus || 'NOT_REVIEWED');
  const [note, setNote] = useState(judgment?.reviewerNote || '');
  return (
    <section className={cardClass}>
      <div className="flex flex-wrap justify-between gap-2">
        <h2 className="text-sm font-bold text-[#172A3A]">{criterion.id} · {criterion.title}</h2>
        <p className="text-xs font-semibold text-[#096892]">{RELATIONAL_JUDGMENT_LABELS[judgment?.judgmentStatus || 'NOT_REVIEWED']}</p>
      </div>
      {Boolean(criterion.details?.length) && <dl className="grid gap-2 rounded-md bg-[#F8FBFD] p-3 text-[13px] sm:grid-cols-2">
        {criterion.details?.map(({ label, value }) => <div key={label}><dt className="text-xs text-[#526B7C]">{label}</dt><dd className="whitespace-pre-wrap break-words text-[#172A3A]">{value}</dd></div>)}
      </dl>}
      {criterion.evidence.length > 0 && <div className="flex flex-wrap gap-2">
        {criterion.evidence.map((file) => (
          <Button key={file.id} size="sm" iconLeading={<Eye size={14} />} onClick={() => onOpenEvidence(criterion.id, file)}>{file.name}</Button>
        ))}
      </div>}
      {canJudge ? <div className="flex flex-wrap items-end gap-2">
        <label className="text-xs font-semibold text-[#526B7C]">Đánh giá {criterion.id}<select className={`${fieldClass} mt-1`} value={status} disabled={busy} onChange={(event) => setStatus(event.target.value as RelationalCityJudgmentStatus)}>
          {Object.entries(RELATIONAL_JUDGMENT_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></label>
        <label className="min-w-48 flex-1 text-xs font-semibold text-[#526B7C]">Nhận xét {criterion.id}<input className={`${fieldClass} mt-1`} value={note} maxLength={2000} onChange={(event) => setNote(event.target.value)} /></label>
        <Button size="sm" disabled={busy} onClick={() => onSave(status, note.trim())}>Lưu đánh giá</Button>
      </div> : judgment?.reviewerNote && <p className="whitespace-pre-wrap text-[13px] text-[#526B7C]">{judgment.reviewerNote}</p>}
    </section>
  );
}

interface RelationalCommitteeActionsProps {
  application: RelationalCityCollective;
  canDecide: boolean;
  canPublish: boolean;
  busy: boolean;
  run: (operation: () => Promise<void>, success: string) => Promise<void>;
}

function RelationalCommitteeActions({ application, canDecide, canPublish, busy, run }: RelationalCommitteeActionsProps) {
  const [decisionNote, setDecisionNote] = useState('');
  const [publishOpen, setPublishOpen] = useState(false);
  const [publishError, setPublishError] = useState('');
  const [publication, setPublication] = useState<RelationalPublication>({ decisionNumber: '', decisionTitle: '', decisionDate: '', signedByName: '', signedByTitle: '' });
  const fields: Array<[keyof RelationalPublication, string]> = [
    ['decisionNumber', 'Số quyết định'], ['decisionTitle', 'Tiêu đề quyết định'], ['decisionDate', 'Ngày quyết định'],
    ['signedByName', 'Họ tên người ký'], ['signedByTitle', 'Chức vụ người ký'],
  ];
  const result = application.finalResult;

  function publish() {
    setPublishError('');
    void run(() => publishRelationalCommitteeDecision(application.id, application.relationalCityRecord.seasonId, publication), 'Đã công bố kết quả hồ sơ.').then(
      () => setPublishOpen(false),
      (cause: unknown) => setPublishError(getProgramError(cause)),
    );
  }

  return (
    <section className={cardClass}>
      <h2 className="text-sm font-bold text-[#172A3A]">Kết luận Hội đồng</h2>
      {application.cityReviewSummaryNote && <p className="whitespace-pre-wrap text-sm text-[#526B7C]">{application.cityReviewSummaryNote}</p>}
      {result && <div className="space-y-1 text-sm text-[#526B7C]">
        <p className="font-semibold">{result.outcome === 'recognized' ? 'Được công nhận' : 'Không được công nhận'} · {result.isPublished ? 'Đã công bố' : 'Chờ công bố'}</p>
        {result.decisionNumber && <p>Quyết định {result.decisionNumber}{result.decisionDate ? ` · ${formatVietnamTimestampVi(result.decisionDate, { includeTime: false })}` : ''}</p>}
      </div>}
      {canDecide && <>
        <label className="block text-xs font-semibold text-[#526B7C]">Nhận xét của Hội đồng<textarea className={`${fieldClass} mt-1`} value={decisionNote} maxLength={2000} rows={2} onChange={(event) => setDecisionNote(event.target.value)} /></label>
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" size="sm" disabled={busy} onClick={() => void run(() => recordRelationalCommitteeDecision(application.id, 'RECOGNIZED', decisionNote.trim(), application.relationalCityRecord.version), 'Đã ghi kết luận công nhận.').catch(() => undefined)}>Công nhận</Button>
          <Button size="sm" disabled={busy} onClick={() => void run(() => recordRelationalCommitteeDecision(application.id, 'NOT_RECOGNIZED', decisionNote.trim(), application.relationalCityRecord.version), 'Đã ghi kết luận không công nhận.').catch(() => undefined)}>Không công nhận</Button>
        </div>
      </>}
      {canPublish && <>
        <div className="grid gap-3 md:grid-cols-2">
          {fields.map(([field, title]) => <label key={field} className="text-xs font-semibold text-[#526B7C]">{title}
            <input className={`${fieldClass} mt-1`} type={field === 'decisionDate' ? 'date' : 'text'} value={publication[field]} onChange={(event) => setPublication((current) => ({ ...current, [field]: event.target.value }))} />
          </label>)}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" size="sm" disabled={busy || fields.some(([field]) => !publication[field].trim())} onClick={() => setPublishOpen(true)}>Công bố kết quả</Button>
          <Button size="sm" disabled={busy} onClick={() => void run(() => reopenRelationalCommitteeDecision(application.id, '', application.relationalCityRecord.version), 'Đã mở lại kết luận Hội đồng.').catch(() => undefined)}>Mở lại kết luận</Button>
        </div>
        <Dialog isOpen={publishOpen} title="Xác nhận công bố kết quả" description={`Công bố kết quả của ${application.collectiveName} theo quyết định ${publication.decisionNumber}.`} onClose={() => { if (!busy) setPublishOpen(false); }} primaryAction={{ label: 'Xác nhận công bố', onClick: publish, isLoading: busy }} secondaryAction={{ label: 'Quay lại', onClick: () => { if (!busy) setPublishOpen(false); } }}>
          {publishError && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{publishError}</p>}
        </Dialog>
      </>}
    </section>
  );
}
