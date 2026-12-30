/**
 * 5TOT Đà Nẵng — Staff Award ("Giải thưởng 9/1") Review & Decision Route
 * Căn cứ Quy chế Giải thưởng "9/1" của Ban Chấp hành Hội Sinh viên Việt Nam Thành phố Đà Nẵng
 * Cơ quan Thường trực Giải thưởng: Văn phòng Hội Sinh viên Việt Nam Thành phố Đà Nẵng.
 *
 * Hồ sơ Giải thưởng 9/1 do đơn vị chuyển lên cấp Thành phố
 * sau sơ tuyển. Cán bộ / Quản lý cấp Thành phố thẩm định, yêu cầu bổ sung
 * trực tiếp và trình Hội đồng xét duyệt Giải thưởng 9/1 cấp Thành phố quyết định.
 */

import React, { useState, useEffect, useMemo } from 'react';
import { toVietnamInputDateTime } from '@5tot/contracts';
import {
  Search,
  ArrowRight,
  CheckCircle2,
  AlertCircle,
  XCircle,
  Eye,
  Download,
  Send,
  Award,
  MessageSquareWarning,
  User,
  Users,
  Building2,
} from 'lucide-react';
import { DetailedExportButton } from './DetailedExportButton';
import { isBackendMode } from '../../shared/config/executionMode';
import { canRecallProgramReview, isProgramAtCommittee, recallProgramReview } from '../../staff/programReviewRecall';
import { RecallReviewDialog } from '../../staff/components/review/RecallReviewDialog';
import { StaffRouteId, StaffUser } from '../../staff/types';
import { triggerBrowserDownload } from '../../staff/exportService';
import { ProgramForwardingDocumentButton } from '../../staff/components/review/ProgramForwardingDocumentButton';
import { CityAiContext, useCityAiReview } from '../../staff/components/review/CityAiReview';
import { CityAiFile, CityAiPanel } from '../../staff/components/review/CityAiPanel';
import { ReviewExplanationNotice } from '../../staff/components/review/ReviewExplanationNotice';
import { locateProgramEvidence } from '../../staff/components/review/reviewEvidenceLocation';
import { EvidenceExplanationPanel } from '../../staff/components/school/EvidenceExplanationPanel';
import { EXPLANATION_COMMITTEE_BLOCK, explanationBlocksCommittee, useSchoolCityExplanationDetail } from '../../staff/components/school/useSchoolCityExplanations';
import { getProgramError, openProgramDocument, resolveProgramEvidence } from '../../staff/components/school/programReviewApi';
import { isWhiteBirdCityEligible, isWhiteBirdWaitingForSchoolTransfer, WAITING_FOR_SCHOOL_TRANSFER_LABEL } from '../../staff/programCityEligibility';
import { loadWaitingWhiteBirdApplications, useDeferredProgramQueue, useWaitingProgramApplications } from './useWaitingProgramApplications';
import {
  filterWhiteBirdReviewList,
  generateWhiteBirdReviewListXlsx,
  getWhiteBirdReviewListStatus,
  WHITE_BIRD_REVIEW_STATUS_LABELS,
  type WhiteBirdReviewListStatus,
} from './whiteBirdReviewList';
import { ApplicationEvidence } from '../../demo/fixtures/studentApplication';
import {
  getEvidenceBlobUrl,
  getEvidenceBlobUrlByIdOrName,
  revokeEvidenceBlobUrl,
  downloadEvidenceFile,
} from '../../staff/demoEvidenceStorage';
import { CollectiveDocumentPreviewModal } from '../../features/evidence-upload';
import { Button } from '../../components/buttons/Button';
import { StaffReviewLink } from './StaffReviewLink';
import { useProgramReviewSelection } from './useProgramReviewSelection';
import {
  WHITE_BIRD_CATEGORIES,
  WHITE_BIRD_NOMINATING_UNIT_LABELS,
  WhiteBirdApplication,
  WhiteBirdCategory,
  WhiteBirdRequirementId,
  WhiteBirdRequirementJudgment,
} from '../../components/white-bird/whiteBirdTypes';
import {
  getSubmittedWhiteBirdApplicationsForUdn,
  hydrateWhiteBirdStore,
  subscribeToWhiteBirdStore,
  reviewWhiteBirdRequirement,
  confirmWhiteBirdRequirementReview,
  requestWhiteBirdSupplementFromUdn,
  completeWhiteBirdOfficerReviewForCommittee,
  confirmWhiteBirdCommitteeSubmission,
  recordWhiteBirdCommitteeDecision,
  confirmWhiteBirdCommitteeDecision,
  cacheWhiteBirdApplication,
} from '../../components/white-bird/whiteBirdStore';

const DRAFT_STATUS_BADGE = 'bg-[#F1F5F9] text-[#475569] border-[#CBD5E1]';
const STATUS_BADGE_CLASSES: Record<WhiteBirdReviewListStatus, string> = {
  draft: DRAFT_STATUS_BADGE,
  school_review: DRAFT_STATUS_BADGE,
  waiting_for_transfer: 'bg-[#F1F5F9] text-[#475569] border-[#E2E8F0]',
  submitted: 'bg-[#E0F2FE] text-[#0369A1] border-[#BAE6FD]',
  under_review: 'bg-[#EBF6FC] text-[#0D78AE] border-[#CBE4F5]',
  supplement_requested: 'bg-[#FEF3C7] text-[#B45309] border-[#FDE68A]',
  supplement_returned: 'bg-[#E0E7FF] text-[#3730A3] border-[#C7D2FE]',
  awaiting_committee: 'bg-[#F3E8FF] text-[#6B21A8] border-[#E9D5FF]',
  recognized: 'bg-[#DCFCE7] text-[#15803D] border-[#BBF7D0]',
  not_recognized: 'bg-[#FEE2E2] text-[#B91C1C] border-[#FECACA]',
};

function formatStatusBadge(app: WhiteBirdApplication) {
  const status = getWhiteBirdReviewListStatus(app);
  return { label: WHITE_BIRD_REVIEW_STATUS_LABELS[status], cls: STATUS_BADGE_CLASSES[status] };
}

export interface StaffWhiteBirdReviewRouteProps {
  currentUser: StaffUser;
  onSelectRoute: (routeId: StaffRouteId) => void;
  activeSeasonLabel?: string;
}

export const StaffWhiteBirdReviewRoute: React.FC<StaffWhiteBirdReviewRouteProps> = ({
  currentUser,
  onSelectRoute,
  activeSeasonLabel = 'Năm học 2025–2026',
}) => {
  const [storeTick, setStoreTick] = useState(0);
  const { selectedId: selectedAppId, setSelectedId: setSelectedAppId, workspaceOpen, setWorkspaceOpen } =
    useProgramReviewSelection('white_bird_review');
  const [recallId, setRecallId] = useState<string>();
  const [savingDecision, setSavingDecision] = useState(false);
  const [submittingToCommittee, setSubmittingToCommittee] = useState(false);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [categoryFilter, setCategoryFilter] = useState<'ALL' | WhiteBirdCategory>('ALL');
  const [statusFilter, setStatusFilter] = useState<'ALL' | WhiteBirdReviewListStatus>('ALL');

  // Review form state
  const [supplementNoteInput, setSupplementNoteInput] = useState<string>('');
  const [councilNoteInput, setCouncilNoteInput] = useState<string>('');
  const [decisionNumberInput, setDecisionNumberInput] = useState<string>('09/QĐ-HSVTP');
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  // Preview modal state
  const [preview, setPreview] = useState<{ file: ApplicationEvidence; code: WhiteBirdRequirementId; appId: string }>();
  const previewFile = preview?.appId === selectedAppId ? preview.file : null;
  const previewGeneration = React.useRef(0);
  const [previewBlobUrl, setPreviewBlobUrl] = useState<string | null>(null);
  const [isLoadingPreview, setIsLoadingPreview] = useState<boolean>(false);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 3600);
  };

  useEffect(() => {
    if (!workspaceOpen) void hydrateWhiteBirdStore();
    return subscribeToWhiteBirdStore(() => {
      setStoreTick((t) => t + 1);
    });
  }, []);

  const queue = useDeferredProgramQueue(currentUser, workspaceOpen, 'white-bird');
  const waitingApps = useWaitingProgramApplications(currentUser, loadWaitingWhiteBirdApplications, !queue.deferred);
  const submittedApps = useMemo(() => {
    void storeTick;
    const intake = getSubmittedWhiteBirdApplicationsForUdn();
    if (isBackendMode() && currentUser.primaryRole === 'CITY_COMMITTEE') return intake.filter(isProgramAtCommittee);
    const intakeIds = new Set(intake.map((app) => app.id));
    return [...intake, ...waitingApps.filter((app) => !intakeIds.has(app.id))];
  }, [storeTick, waitingApps, currentUser.primaryRole]);

  const filteredApps = useMemo(
    () => filterWhiteBirdReviewList(submittedApps, { searchQuery, category: categoryFilter, status: statusFilter }),
    [submittedApps, categoryFilter, statusFilter, searchQuery],
  );

  const activeApp: WhiteBirdApplication | null = useMemo(() => {
    return submittedApps.find((a) => a.id === selectedAppId) || null;
  }, [submittedApps, selectedAppId]);
  const canReviewAtCity = Boolean(activeApp && isWhiteBirdCityEligible(activeApp));
  const canGrade = canReviewAtCity && currentUser.primaryRole !== 'CITY_COMMITTEE' &&
    (!isBackendMode() || (activeApp && !isProgramAtCommittee(activeApp)));
  const canRecall = isBackendMode() && currentUser.primaryRole === 'CITY_OFFICER' &&
    activeApp && canRecallProgramReview(activeApp);
  const cityReviewId = workspaceOpen && canReviewAtCity && currentUser.primaryRole === 'CITY_OFFICER'
    ? activeApp?.id : undefined;
  const cityAi = useCityAiReview('WHITE_BIRD', currentUser.id, cityReviewId, activeApp?.submittedRevision);
  const explanations = useSchoolCityExplanationDetail(
    'WHITE_BIRD', `${currentUser.id}:${currentUser.primaryRole}`,
    cityReviewId,
    activeApp?.submittedRevision,
  );
  const legacySupplementsLocked = explanations.loading || Boolean(explanations.error || explanations.capabilities?.legacySupplementsLocked);
  const committeeBlocked = explanationBlocksCommittee(explanations);
  const explanationWrites = explanations.writes;

  useEffect(() => {
    if (activeApp) {
      setSupplementNoteInput(activeApp.supplementRequestNote || '');
      setCouncilNoteInput(activeApp.councilNote || '');
      setDecisionNumberInput(activeApp.decisionNumber || '09/QĐ-HSVTP');
    }
  }, [activeApp?.id]);

  const handleOpenPreview = async (file: ApplicationEvidence, code: WhiteBirdRequirementId) => {
    if (!canReviewAtCity) {
      await openProgramDocument(() => resolveProgramEvidence({ source: 'portal' }, file.id))
        .catch((cause: unknown) => showToast(getProgramError(cause)));
      return;
    }
    const generation = ++previewGeneration.current;
    setPreview({ file, code, appId: selectedAppId });
    setPreviewBlobUrl(null);
    setIsLoadingPreview(true);
    try {
      const url = legacySupplementsLocked
        ? await getEvidenceBlobUrl(file.id)
        : await getEvidenceBlobUrlByIdOrName(file.id, file.name);
      if (generation === previewGeneration.current) setPreviewBlobUrl(url || file.url || null);
    } catch {
      if (generation === previewGeneration.current) setPreviewBlobUrl(file.url || null);
    } finally {
      if (generation === previewGeneration.current) setIsLoadingPreview(false);
    }
  };

  const handleClosePreview = () => {
    if (previewFile?.id) {
      revokeEvidenceBlobUrl(previewFile.id);
    } else if (previewBlobUrl && previewBlobUrl.startsWith('blob:')) {
      try {
        URL.revokeObjectURL(previewBlobUrl);
      } catch {
        // ignore
      }
    }
    ++previewGeneration.current;
    setPreview(undefined);
    setPreviewBlobUrl(null);
  };

  const handleDownloadFile = async (file: ApplicationEvidence) => {
    if (!canReviewAtCity) return;
    await downloadEvidenceFile(file.id, file.name);
  };

  const handleExportExcel = () => {
    if (currentUser.primaryRole !== 'CITY_OFFICER' || filteredApps.length === 0) return;
    const exportedAt = new Date();
    const bytes = generateWhiteBirdReviewListXlsx({
      applications: filteredApps,
      filters: { searchQuery, category: categoryFilter, status: statusFilter },
      exporter: currentUser,
      exportedAt,
      schoolYear: activeSeasonLabel,
    });
    triggerBrowserDownload(
      new Blob([bytes.buffer as ArrayBuffer], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      }),
      `DanhSach_GiaiThuong_9_1_${toVietnamInputDateTime(exportedAt, 'date')}.xlsx`,
    );
  };

  const handleSetRequirementJudgment = async (
    reqId: WhiteBirdRequirementId,
    judgment: WhiteBirdRequirementJudgment
  ) => {
    if (!activeApp || !canGrade || explanations.loading || explanationWrites.busy) return;
    const note =
      reqId === 'WB01'
        ? activeApp.wb01ReviewerNote || ''
        : reqId === 'WB02'
        ? activeApp.wb02ReviewerNote || ''
        : activeApp.wb03ReviewerNote || '';
    try {
      const result = isBackendMode()
        ? await explanationWrites.run(() => confirmWhiteBirdRequirementReview(activeApp.id, reqId, judgment, note, currentUser.fullName))
        : reviewWhiteBirdRequirement(activeApp.id, reqId, judgment, note, currentUser.fullName);
      if (result) showToast(`Đã cập nhật đánh giá ${reqId}`);
    } catch (cause) {
      showToast(getProgramError(cause));
    }
  };

  const handleRequestSupplement = () => {
    if (!activeApp || !canGrade || legacySupplementsLocked) return;
    if (!supplementNoteInput.trim()) {
      showToast('Vui lòng nhập nội dung yêu cầu sinh viên bổ sung hồ sơ.');
      return;
    }
    requestWhiteBirdSupplementFromUdn(
      activeApp.id,
      supplementNoteInput,
      currentUser.fullName
    );
    showToast('Đã gửi yêu cầu bổ sung trực tiếp về tài khoản sinh viên!');
  };

  const handleForwardToCommittee = async () => {
    if (!activeApp || !canGrade || committeeBlocked || explanations.loading || submittingToCommittee || explanationWrites.busy) return;
    setSubmittingToCommittee(true);
    try {
      const result = isBackendMode()
        ? await explanationWrites.run(() => confirmWhiteBirdCommitteeSubmission(activeApp.id, councilNoteInput, currentUser.fullName))
        : completeWhiteBirdOfficerReviewForCommittee(activeApp.id, councilNoteInput, currentUser.fullName);
      if (result) {
        showToast('Đã hoàn tất thẩm định và trình Hội đồng xét duyệt Giải thưởng 9/1 cấp Thành phố!');
        explanations.reload();
      }
    } catch (cause) {
      showToast(getProgramError(cause));
      explanations.reload();
    } finally {
      setSubmittingToCommittee(false);
    }
  };

  const handleCommitteeDecision = async (outcome: 'recognized' | 'not_recognized') => {
    if (!activeApp || !canReviewAtCity || savingDecision) return;
    setSavingDecision(true);
    try {
      const save = isBackendMode() ? confirmWhiteBirdCommitteeDecision : recordWhiteBirdCommitteeDecision;
      const result = await save(activeApp.id, outcome, decisionNumberInput, councilNoteInput, currentUser.fullName);
      if (result) showToast(
        outcome === 'recognized'
          ? `Đã công nhận đạt Giải thưởng 9/1 cho đề cử: ${activeApp.nominationTitle}`
          : `Đã ghi nhận kết quả chưa đạt Giải thưởng cho đề cử: ${activeApp.nominationTitle}`
      );
    } catch (cause) {
      showToast(getProgramError(cause));
    } finally {
      setSavingDecision(false);
    }
  };

  // ---------------------------------------------------------------------------
  // DETAIL REVIEW WORKSPACE
  // ---------------------------------------------------------------------------
  if (workspaceOpen && activeApp) {
    const catMeta = WHITE_BIRD_CATEGORIES[activeApp.category];
    const badge = formatStatusBadge(activeApp);

    return (
      <div className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto w-full space-y-5">
        {toastMessage && (
          <div className="fixed bottom-5 right-5 z-50 px-4 py-3 rounded-[11px] bg-[#0F172A] text-white text-[13px] font-semibold shadow-lg flex items-center gap-2">
            <CheckCircle2 size={16} className="text-[#38BDF8]" />
            <span>{toastMessage}</span>
          </div>
        )}

        {/* Top Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 p-4 bg-white border border-[#DCE7EE] rounded-[13px] shadow-2xs">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setWorkspaceOpen(false)}
              className="text-[12.5px] font-bold text-[#0D78AE] hover:underline flex items-center gap-1 cursor-pointer shrink-0"
            >
              <ArrowRight size={14} className="rotate-180" />
              <span>Danh sách đề cử{!queue.deferred && ` (${submittedApps.length})`}</span>
            </button>
            <span className="text-[#CBD5E1]">|</span>
            <span className="text-[11.5px] font-bold px-2.5 py-0.5 rounded bg-[#EBF6FC] text-[#0D78AE]">
              {catMeta.name}
            </span>
            <span className={`text-[11.5px] font-bold px-2.5 py-0.5 rounded-full border ${badge.cls}`}>
              {badge.label}
            </span>
          </div>

          <div className="flex items-center gap-2">
            {canRecall && (
              <Button variant="secondary" size="sm" onClick={() => setRecallId(activeApp.id)}>Thu hồi và xét lại</Button>
            )}
            {canRecall && recallId === activeApp.id && (
              <RecallReviewDialog onClose={() => setRecallId(undefined)} onConfirm={async reason => {
                const saved = await recallProgramReview(activeApp, reason);
                cacheWhiteBirdApplication(saved);
                setRecallId(undefined);
                explanations.reload();
                showToast('Đã thu hồi hồ sơ để xét lại.');
              }} />
            )}
            {queue.deferred ? (
              <button type="button" onClick={queue.requestQueue} disabled={queue.requested}
                className="h-8 px-2.5 text-[12px] font-semibold bg-[#F8FBFD] border border-[#DCE7EE] rounded-lg">
                {queue.requested ? 'Đang tải…' : 'Chuyển hồ sơ nhanh'}
              </button>
            ) : submittedApps.length > 1 && (
              <select
                value={activeApp.id}
                onChange={(e) => setSelectedAppId(e.target.value)}
                className="h-8 px-2.5 text-[12px] font-semibold bg-[#F8FBFD] border border-[#DCE7EE] rounded-lg"
              >
                {submittedApps.map((a) => (
                  <option key={a.id} value={a.id}>
                    [{WHITE_BIRD_CATEGORIES[a.category].shortName}] {a.nominationTitle}
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>

        {/* Nominee Header Card */}
        <div className="bg-white rounded-[14px] border border-[#DCE7EE] p-5 space-y-2">
          <div className="text-[11.5px] font-bold text-[#0D78AE] uppercase tracking-wider">
            {canReviewAtCity ? 'Thẩm định cấp Thành phố' : 'Tra cứu hồ sơ'} · Mã hồ sơ: {activeApp.id}
          </div>
          <h1 className="text-[19px] font-extrabold text-[#172A3A]">
            {activeApp.nominationTitle}
          </h1>
          {canReviewAtCity && activeApp.schoolReview?.forwardingBatchId && (
            <ProgramForwardingDocumentButton batchId={activeApp.schoolReview.forwardingBatchId} />
          )}
          <div className="flex flex-wrap items-center gap-4 text-[12.5px] text-[#475569] pt-1">
            <span className="inline-flex items-center gap-1.5 font-semibold text-[#172A3A]">
              {activeApp.nomineeType === 'INDIVIDUAL' ? <User size={14} /> : <Users size={14} />}
              {activeApp.nomineeType === 'INDIVIDUAL' ? 'Cá nhân:' : 'Tập thể / Nhóm:'}{' '}
              {activeApp.nomineeName} (MSSV: {activeApp.studentId})
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Building2 size={14} className="text-[#0D78AE]" />
              {activeApp.institutionName} · {activeApp.facultyName}
            </span>
            <span>Điện thoại: {activeApp.contactPhone}</span>
            <span>Email: {activeApp.preparedByUserEmail}</span>
          </div>
        </div>

        <CityAiPanel review={cityAi} />
        <ReviewExplanationNotice key={activeApp.id} detail={explanations} onInspect={(item) => {
          const location = locateProgramEvidence([
            { id: 'WB01' as const, evidence: activeApp.requirements.wb01.evidenceFiles },
            { id: 'WB02' as const, evidence: activeApp.requirements.wb02.evidenceFiles },
            { id: 'WB03' as const, evidence: activeApp.requirements.wb03.evidenceFiles },
          ], item);
          if (!location) return false;
          void handleOpenPreview(location.file, location.code);
          return true;
        }} />

        {/* 3 Requirements Review Cards (WB01, WB02, WB03) */}
        <div className="space-y-4">
          {(
            [
              {
                id: 'WB01' as const,
                title: 'WB01 · Văn bản đề nghị xét trao Giải thưởng 9/1 cấp Thành phố',
                judgment: activeApp.wb01Judgment || 'not_reviewed',
                files: activeApp.requirements.wb01.evidenceFiles,
                content: (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-[12.5px] text-[#334155]">
                    <div>
                      <strong>Chủ thể giới thiệu:</strong>{' '}
                      {
                        WHITE_BIRD_NOMINATING_UNIT_LABELS[
                          activeApp.requirements.wb01.nominatingUnitType
                        ]
                      }
                    </div>
                    <div>
                      <strong>Đơn vị ký giới thiệu:</strong>{' '}
                      {activeApp.requirements.wb01.nominatingUnitName || 'Chưa kê khai'}
                    </div>
                    <div>
                      <strong>Số văn bản / Ngày ký:</strong>{' '}
                      {activeApp.requirements.wb01.nominatingDocumentNumber || '—'} ·{' '}
                      {activeApp.requirements.wb01.nominatingDate || '—'}
                    </div>
                    <div>
                      <strong>Người ký xác nhận:</strong>{' '}
                      {activeApp.requirements.wb01.nominatorSignerName || '—'}
                    </div>
                    <div className="md:col-span-2 p-3 rounded-lg bg-[#F8FBFD] border border-[#E2EEF6]">
                      <strong>Tóm tắt nhận xét đề nghị:</strong>{' '}
                      {activeApp.requirements.wb01.endorsementSummary || '—'}
                    </div>
                  </div>
                ),
              },
              {
                id: 'WB02' as const,
                title: `WB02 · ${catMeta.wb02Title}`,
                judgment: activeApp.wb02Judgment || 'not_reviewed',
                files: activeApp.requirements.wb02.evidenceFiles,
                content: activeApp.category === 'TRUYEN_LUA' ? (
                  <div className="space-y-3 text-[12.5px] text-[#334155]">
                    <div>
                      <strong>Tiêu đề báo cáo thành tích:</strong>{' '}
                      {activeApp.requirements.wb02.reportTitle}
                    </div>

                    {/* Quá trình công tác */}
                    <div className="p-3 rounded-lg bg-[#F8FBFD] border border-[#E2EEF6] space-y-2">
                      <div className="font-bold text-[#172A3A]">
                        Quá trình công tác Đoàn – Hội ({activeApp.requirements.wb02.officerTerms?.length || 0} giai đoạn):
                      </div>
                      {(!activeApp.requirements.wb02.officerTerms || activeApp.requirements.wb02.officerTerms.length === 0) ? (
                        <div className="text-[12px] text-[#94A3B8] italic">Chưa kê khai giai đoạn công tác.</div>
                      ) : (
                        <div className="space-y-1.5">
                          {activeApp.requirements.wb02.officerTerms.map((t, idx) => (
                            <div key={t.id || idx} className="text-[12px] bg-white p-2 rounded border border-[#EDF3F8] flex flex-wrap items-center justify-between gap-1.5">
                              <div>
                                <strong>#{idx + 1} {t.position}</strong> — {t.unit} ({t.unitType === 'WITH_HOI' ? 'Có cơ sở Hội' : 'Không có cơ sở Hội'})
                              </div>
                              <div className="font-medium text-[#0D78AE]">
                                {t.startMonthYear} – {t.isCurrent ? 'Hiện nay' : t.endMonthYear}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Thành tích xuất sắc 2 năm */}
                    <div className="p-3 rounded-lg bg-[#F8FBFD] border border-[#E2EEF6] space-y-2">
                      <div className="font-bold text-[#172A3A]">
                        Thành tích xuất sắc theo năm học ({activeApp.requirements.wb02.annualAchievements?.length || 0} năm):
                      </div>
                      {(!activeApp.requirements.wb02.annualAchievements || activeApp.requirements.wb02.annualAchievements.length === 0) ? (
                        <div className="text-[12px] text-[#94A3B8] italic">Chưa kê khai thành tích năm học.</div>
                      ) : (
                        <div className="space-y-1.5">
                          {activeApp.requirements.wb02.annualAchievements.map((ach, idx) => (
                            <div key={ach.id || idx} className="text-[12px] bg-white p-2 rounded border border-[#EDF3F8] space-y-1">
                              <div className="flex items-center justify-between font-bold text-[#172A3A]">
                                <span>Năm học {ach.academicYear} — {ach.roleOrPosition}</span>
                                <span className="text-[#0D78AE]">{ach.awardLevel}</span>
                              </div>
                              <p className="text-[11.5px] text-[#475569]">{ach.achievementSummary}</p>
                              {ach.documentReference && (
                                <p className="text-[11px] text-[#64748B]">Số hiệu văn bản: {ach.documentReference}</p>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Thông tin ưu tiên */}
                    {activeApp.requirements.wb02.academicAndPriority && (
                      <div className="p-3 rounded-lg bg-[#F8FBFD] border border-[#E2EEF6] grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11.5px]">
                        <div><strong>Điểm GPA:</strong> {activeApp.requirements.wb02.academicAndPriority.gpaText || '—'}</div>
                        <div><strong>Điểm rèn luyện:</strong> {activeApp.requirements.wb02.academicAndPriority.trainingScoreText || '—'}</div>
                        <div><strong>Danh hiệu SV5T:</strong> {activeApp.requirements.wb02.academicAndPriority.sv5tRecognitions || '—'}</div>
                        <div><strong>NCKH / Khác:</strong> {activeApp.requirements.wb02.academicAndPriority.scientificResearch || activeApp.requirements.wb02.academicAndPriority.otherAwards || '—'}</div>
                      </div>
                    )}

                    <div className="text-[12px] font-semibold text-[#15803D]">
                      ✓ Đã xác nhận cam kết trung thực theo Quy chế Giải thưởng 9/1 cấp Thành phố
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2.5 text-[12.5px] text-[#334155]">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      <div>
                        <strong>Tiêu đề báo cáo / Mô hình / Dự án:</strong>{' '}
                        {activeApp.requirements.wb02.reportTitle}
                      </div>
                      <div>
                        <strong>Giai đoạn thực hiện:</strong>{' '}
                        {activeApp.requirements.wb02.implementationPeriod}
                      </div>
                    </div>
                    {activeApp.requirements.wb02.contextAndObjectives && (
                      <div className="p-3 rounded-lg bg-[#F8FBFD] border border-[#E2EEF6]">
                        <strong>Bối cảnh & Mục tiêu:</strong>{' '}
                        {activeApp.requirements.wb02.contextAndObjectives}
                      </div>
                    )}
                    <div className="p-3 rounded-lg bg-[#F8FBFD] border border-[#E2EEF6]">
                      <strong>Nội dung trọng tâm & Giải pháp triển khai:</strong>{' '}
                      {activeApp.requirements.wb02.solutionAndExecution}
                    </div>
                    <div className="p-3 rounded-lg bg-[#F8FBFD] border border-[#E2EEF6]">
                      <strong>Kết quả định lượng & Giá trị ứng dụng thực tế:</strong>{' '}
                      {activeApp.requirements.wb02.impactAndResults}
                    </div>
                    {activeApp.requirements.wb02.scalabilityAndSpread && (
                      <div className="p-3 rounded-lg bg-[#F8FBFD] border border-[#E2EEF6]">
                        <strong>Tính lan tỏa (Khả năng nhân rộng):</strong>{' '}
                        {activeApp.requirements.wb02.scalabilityAndSpread}
                      </div>
                    )}
                    {activeApp.requirements.wb02.exemplaryNature && (
                      <div className="p-3 rounded-lg bg-[#F8FBFD] border border-[#E2EEF6]">
                        <strong>Tính điển hình:</strong>{' '}
                        {activeApp.requirements.wb02.exemplaryNature}
                      </div>
                    )}
                    <div className="text-[12px] font-semibold text-[#15803D]">
                      ✓ Đã xác nhận cam kết tính sáng tạo / trung thực theo Quy chế Giải thưởng 9/1 cấp Thành phố
                    </div>
                  </div>
                ),
              },
              {
                id: 'WB03' as const,
                title: `WB03 · ${catMeta.wb03Title}`,
                judgment: activeApp.wb03Judgment || 'not_reviewed',
                files: activeApp.requirements.wb03.evidenceFiles,
                content: (
                  <div className="space-y-2.5 text-[12.5px] text-[#334155]">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      <div>
                        <strong>Cấp giải thưởng / công nhận cao nhất:</strong>{' '}
                        {activeApp.requirements.wb03.highestAwardLevel}
                      </div>
                      <div>
                        <strong>Số Quyết định / Giấy chứng nhận:</strong>{' '}
                        {activeApp.requirements.wb03.decisionNumbersAndDates || '—'}
                      </div>
                    </div>
                    <div className="p-3 rounded-lg bg-[#F8FBFD] border border-[#E2EEF6]">
                      <strong>Tóm tắt minh chứng hiệu quả / giải thưởng / chức vụ:</strong>{' '}
                      {activeApp.requirements.wb03.awardOrRecognitionSummary}
                    </div>
                    {activeApp.requirements.wb03.mediaAndProductLinks && (
                      <div>
                        <strong>Liên kết sản phẩm / hình ảnh minh họa:</strong>{' '}
                        <a
                          href={activeApp.requirements.wb03.mediaAndProductLinks}
                          target="_blank"
                          rel="noreferrer"
                          className="text-[#0D78AE] underline"
                        >
                          {activeApp.requirements.wb03.mediaAndProductLinks}
                        </a>
                      </div>
                    )}
                  </div>
                ),
              },
            ]
          ).map((sec) => (
            <div
              key={sec.id}
              className="bg-white rounded-[14px] border border-[#DCE7EE] p-5 space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#EDF3F8] pb-3">
                <h2 className="text-[15px] font-bold text-[#172A3A]">{sec.title}</h2>
                {canReviewAtCity && (!canGrade ? (
                  <span
                    className={`px-3 py-1 rounded-lg text-[12px] font-bold border inline-flex items-center gap-1 ${
                      sec.judgment === 'approved'
                        ? 'bg-[#DCFCE7] border-[#16A34A] text-[#15803D]'
                        : sec.judgment === 'needs_supplement'
                        ? 'bg-[#FEF3C7] border-[#D97706] text-[#B45309]'
                        : sec.judgment === 'rejected'
                        ? 'bg-[#FEE2E2] border-[#DC2626] text-[#B91C1C]'
                        : 'bg-[#F8FAFC] border-[#DCE7EE] text-[#64748B]'
                    }`}
                  >
                    {sec.judgment === 'approved'
                      ? 'Thẩm định: Đạt'
                      : sec.judgment === 'needs_supplement'
                      ? 'Thẩm định: Cần bổ sung'
                      : sec.judgment === 'rejected'
                      ? 'Thẩm định: Không đạt'
                      : 'Chưa thẩm định'}
                  </span>
                ) : (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={explanations.loading || explanationWrites.busy}
                      onClick={() => void handleSetRequirementJudgment(sec.id, 'approved')}
                      className={`px-3 py-1 rounded-lg text-[12px] font-bold border transition-colors cursor-pointer inline-flex items-center gap-1 ${
                        sec.judgment === 'approved'
                          ? 'bg-[#DCFCE7] border-[#16A34A] text-[#15803D]'
                          : 'bg-white border-[#DCE7EE] text-[#475569] hover:bg-[#F8FAFC]'
                      }`}
                    >
                      <CheckCircle2 size={13} /> Đạt
                    </button>
                    {!legacySupplementsLocked && <button
                      type="button"
                      disabled={explanations.loading || explanationWrites.busy}
                      onClick={() => void handleSetRequirementJudgment(sec.id, 'needs_supplement')}
                      className={`px-3 py-1 rounded-lg text-[12px] font-bold border transition-colors cursor-pointer inline-flex items-center gap-1 ${
                        sec.judgment === 'needs_supplement'
                          ? 'bg-[#FEF3C7] border-[#D97706] text-[#B45309]'
                          : 'bg-white border-[#DCE7EE] text-[#475569] hover:bg-[#F8FAFC]'
                      }`}
                    >
                      <AlertCircle size={13} /> Cần bổ sung
                    </button>}
                    <button
                      type="button"
                      disabled={explanations.loading || explanationWrites.busy}
                      onClick={() => void handleSetRequirementJudgment(sec.id, 'rejected')}
                      className={`px-3 py-1 rounded-lg text-[12px] font-bold border transition-colors cursor-pointer inline-flex items-center gap-1 ${
                        sec.judgment === 'rejected'
                          ? 'bg-[#FEE2E2] border-[#DC2626] text-[#B91C1C]'
                          : 'bg-white border-[#DCE7EE] text-[#475569] hover:bg-[#F8FAFC]'
                      }`}
                    >
                      <XCircle size={13} /> Không đạt
                    </button>
                  </div>
                ))}
              </div>

              {sec.content}

              {/* Evidence list */}
              <div className="pt-2 space-y-2">
                <div className="text-[12px] font-bold text-[#172A3A]">
                  Tệp minh chứng đính kèm ({sec.files.length} tệp):
                </div>
                {sec.files.length === 0 ? (
                  <div className="text-[12px] text-[#94A3B8] italic">
                    Chưa có tệp minh chứng đính kèm.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                    {sec.files.map((file) => (
                      <div
                        key={file.id}
                        className="flex items-center justify-between gap-2 p-2.5 rounded-lg bg-[#F8FBFD] border border-[#DCE7EE]"
                      >
                        <div className="min-w-0">
                          <div className="text-[12.5px] font-bold text-[#172A3A] truncate">
                            {file.name}
                          </div>
                          <div className="text-[11px] text-[#607483]">
                            {file.fileType.toUpperCase()} · {file.size} · {file.uploadedAt}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleOpenPreview(file, sec.id)}
                            className="px-2.5 py-1 rounded bg-white border border-[#DCE7EE] text-[11.5px] font-semibold text-[#0D78AE] hover:bg-[#EBF6FC] inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Eye size={12} /> Xem
                          </button>
                          {canReviewAtCity && <button
                            type="button"
                            onClick={() => handleDownloadFile(file)}
                            className="px-2.5 py-1 rounded bg-white border border-[#DCE7EE] text-[11.5px] font-semibold text-[#475569] hover:bg-[#F1F5F9] inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Download size={12} /> Tải
                          </button>}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>

        {/* Action Panel: Supplement Request + Forward to Committee + Committee Final Decision */}
        {canReviewAtCity && <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Box 1: Request Supplement or Forward to Committee (City Officer / Manager) */}
          <div className="bg-white rounded-[14px] border border-[#DCE7EE] p-5 space-y-3">
            <h3 className="text-[14.5px] font-bold text-[#172A3A] flex items-center gap-2">
              <MessageSquareWarning size={17} className="text-[#D97706]" />
              <span>{legacySupplementsLocked ? 'Thẩm định cấp Thành phố' : 'Thẩm định cấp Thành phố & Yêu cầu bổ sung'}</span>
            </h3>
            {!canGrade ? (
              <div className="text-[12.5px] text-[#475569] bg-[#F8FBFD] border border-[#DCE7EE] rounded-lg p-3.5 space-y-1.5">
                <div>
                  <strong>Kết quả rà soát của Tổ thẩm định Thành phố:</strong>{' '}
                  {activeApp.status === 'awaiting_committee' ||
                  activeApp.status === 'recognized' ||
                  activeApp.status === 'not_recognized'
                    ? 'Đã hoàn tất thẩm định hồ sơ và trình Hội đồng xét chọn.'
                    : 'Đang trong giai đoạn thẩm định của Cán bộ cấp Thành phố.'}
                </div>
                {activeApp.supplementRequestNote && (
                  <div>
                    <strong>Lịch sử yêu cầu bổ sung:</strong> {activeApp.supplementRequestNote}
                  </div>
                )}
              </div>
            ) : (
              <>
                {!legacySupplementsLocked && <textarea
                  rows={3}
                  value={supplementNoteInput}
                  onChange={(e) => setSupplementNoteInput(e.target.value)}
                  placeholder="Nhập nội dung yêu cầu sinh viên bổ sung minh chứng / thuyết minh (nếu cần)..."
                  className="w-full px-3 py-2 text-[12.5px] border border-[#C8D9E6] rounded-lg"
                />}
                {committeeBlocked && <p className="text-sm text-[#526B7C]">{EXPLANATION_COMMITTEE_BLOCK}</p>}
                <div className="flex flex-wrap items-center gap-2.5">
                  {!legacySupplementsLocked && <Button type="button" variant="secondary" onClick={handleRequestSupplement}>
                    Gửi yêu cầu bổ sung cho Sinh viên
                  </Button>}
                  <Button type="button" variant="primary" disabled={committeeBlocked || explanations.loading || explanationWrites.busy} isLoading={submittingToCommittee} onClick={() => void handleForwardToCommittee()}>
                    <Send size={14} className="mr-1.5" />
                    Hoàn tất thẩm định & Trình Hội đồng Thành phố
                  </Button>
                </div>
              </>
            )}
          </div>

          {/* Box 2: Council Decision (Hội đồng xét duyệt Giải thưởng 9/1 cấp Thành phố) */}
          <div className="bg-white rounded-[14px] border border-[#DCE7EE] p-5 space-y-3">
            <h3 className="text-[14.5px] font-bold text-[#172A3A] flex items-center gap-2">
              <Award size={17} className="text-[#0D78AE]" />
              <span>Quyết định của Hội đồng xét duyệt Giải thưởng “9/1” cấp Thành phố</span>
            </h3>
            {currentUser.primaryRole === 'CITY_COMMITTEE' || (!isBackendMode() && currentUser.primaryRole === 'ADMIN') ? (
              <>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                  <input
                    type="text"
                    value={decisionNumberInput}
                    onChange={(e) => setDecisionNumberInput(e.target.value)}
                    placeholder="Số Quyết định (VD: 09/QĐ-HSVTP)"
                    className="px-3 py-2 text-[12.5px] border border-[#C8D9E6] rounded-lg font-semibold"
                  />
                  <input
                    type="text"
                    value={councilNoteInput}
                    onChange={(e) => setCouncilNoteInput(e.target.value)}
                    placeholder="Nhận xét / Kết luận của Hội đồng xét duyệt..."
                    className="px-3 py-2 text-[12.5px] border border-[#C8D9E6] rounded-lg"
                  />
                </div>
                <div className="flex flex-wrap items-center gap-2.5 pt-1">
                  <Button
                    type="button"
                    variant="primary"
                    disabled={savingDecision}
                    onClick={() => void handleCommitteeDecision('recognized')}
                  >
                    <Award size={14} className="mr-1.5" />
                    Công nhận đạt Giải thưởng 9/1
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={savingDecision}
                    onClick={() => void handleCommitteeDecision('not_recognized')}
                  >
                    Không công nhận kỳ này
                  </Button>
                </div>
              </>
            ) : (
              <div className="text-[12.5px] text-[#475569] bg-[#F8FBFD] border border-[#DCE7EE] rounded-lg p-3.5 space-y-1.5">
                <div>
                  <strong>Trạng thái Hội đồng:</strong>{' '}
                  {activeApp.status === 'recognized'
                    ? `Đã công nhận đạt Giải thưởng 9/1 (${activeApp.decisionNumber || '09/QĐ-HSVTP'})`
                    : activeApp.status === 'not_recognized'
                    ? 'Hội đồng kết luận chưa đạt kỳ này'
                    : 'Chỉ Thành viên Hội đồng xét chọn mới có quyền ra quyết định công nhận.'}
                </div>
                {activeApp.councilNote && (
                  <div>
                    <strong>Nhận xét Hội đồng:</strong> {activeApp.councilNote}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>}

        {canReviewAtCity && <CollectiveDocumentPreviewModal
          reviewPanel={preview && previewFile && (cityAi.data || explanations.capabilities?.enabled) && (
            <CityAiContext.Provider value={cityAi}>
              <CityAiFile criterionCode={preview.code} evidenceId={previewFile.id} />
              {explanations.capabilities?.enabled && <EvidenceExplanationPanel detail={explanations} criterionCode={preview.code} evidenceId={previewFile.id} />}
            </CityAiContext.Provider>
          )}
          previewFile={previewFile}
          previewBlobUrl={previewBlobUrl}
          isLoadingPreview={isLoadingPreview}
          onClose={handleClosePreview}
          onDownload={handleDownloadFile}
        />}
      </div>
    );
  }

  // ---------------------------------------------------------------------------
  // QUEUE LIST VIEW
  // ---------------------------------------------------------------------------
  return (
    <div className="p-6 max-w-[1360px] w-full mx-auto space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#DCE7EE] pb-4">
        <div>
          <div className="text-[12px] font-semibold text-[#526B7C]">
            {activeSeasonLabel} · Cơ quan Thường trực: Văn phòng Hội Sinh viên Việt Nam Thành phố Đà
            Nẵng · <strong className="text-[#172A3A]">{currentUser.fullName}</strong>
          </div>
          <h1 className="text-[20px] font-extrabold text-[#0F2335] mt-0.5 flex items-center gap-2">
            <Award size={20} className="text-[#0D78AE]" />
            <span>
              Xét duyệt Giải thưởng “9/1” cấp Thành phố Đà Nẵng
            </span>
          </h1>
        </div>

        <DetailedExportButton user={currentUser} year={activeSeasonLabel} track="whiteBird" />
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => onSelectRoute('overview')}
          >
            Quay lại Tổng quan
          </Button>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="bg-white p-3.5 rounded-[12px] border border-[#D4E2EC] flex flex-wrap items-center justify-between gap-3">
        <div className="relative flex-1 min-w-[240px] max-w-[380px]">
          <Search
            size={15}
            className="absolute left-3 top-1/2 -translate-y-1/2 text-[#607483]"
          />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Tìm tên đề cử, cá nhân/tập thể, MSSV, cơ sở đào tạo..."
            className="w-full h-[36px] pl-9 pr-3 text-[13px] bg-[#F8FBFD] border border-[#DCE7EE] rounded-[8px] outline-none focus:border-[#0D78AE] focus:bg-white"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value as 'ALL' | WhiteBirdCategory)}
            className="h-[36px] px-3 text-[12.5px] font-semibold text-[#172A3A] bg-[#F8FBFD] border border-[#DCE7EE] rounded-[8px]"
          >
            <option value="ALL">Tất cả 2 hạng mục Giải thưởng 9/1</option>
            <option value="TRUYEN_LUA">Hạng mục: Cán bộ Hội – Đoàn tiêu biểu</option>
            <option value="UOM_MAM">Hạng mục: Mô hình, giải pháp, sáng kiến công tác Hội hiệu quả</option>
          </select>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as 'ALL' | WhiteBirdReviewListStatus)}
            className="h-[36px] px-3 text-[12.5px] font-semibold text-[#172A3A] bg-[#F8FBFD] border border-[#DCE7EE] rounded-[8px]"
          >
            <option value="ALL">Tất cả trạng thái ({submittedApps.length})</option>
            {currentUser.primaryRole === 'CITY_OFFICER' && (
              <option value="waiting_for_transfer">{WAITING_FOR_SCHOOL_TRANSFER_LABEL}</option>
            )}
            <option value="submitted">Thành phố mới tiếp nhận</option>
            <option value="under_review">Đang thẩm định</option>
            <option value="supplement_requested">Đã yêu cầu bổ sung</option>
            <option value="supplement_returned">SV đã gửi bổ sung</option>
            <option value="awaiting_committee">Chờ Hội đồng Thành phố quyết định</option>
            <option value="recognized">Đạt Giải thưởng 9/1</option>
            <option value="not_recognized">Chưa đạt Giải thưởng</option>
          </select>

          {currentUser.primaryRole === 'CITY_OFFICER' && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={filteredApps.length === 0}
              onClick={handleExportExcel}
            >
              <Download size={14} /> Xuất Excel (.xlsx)
            </Button>
          )}
        </div>
      </div>

      {/* Table */}
      <div className="bg-white rounded-[13px] border border-[#DCE7EE] overflow-hidden shadow-2xs">
        {filteredApps.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <Award size={28} className="text-[#94A3B8] mx-auto" />
            <div className="text-[14.5px] font-bold text-[#172A3A]">
              {currentUser.primaryRole === 'CITY_OFFICER'
                ? 'Chưa có hồ sơ Giải thưởng “9/1” phù hợp'
                : 'Chưa có hồ sơ Giải thưởng “9/1” nào được nộp lên cấp Thành phố Đà Nẵng'}
            </div>
            <p className="text-[12.5px] text-[#607483] max-w-[540px] mx-auto">
              {currentUser.primaryRole === 'CITY_OFFICER' ? 'Hồ sơ đã nộp chờ trường chuyển có thể tra cứu tại đây.' :
                'Hồ sơ sẽ hiển thị tại đây sau khi đơn vị hoàn tất sơ tuyển và chuyển danh sách đề nghị.'}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-[#F8FBFD] border-b border-[#DCE7EE] text-[11.5px] font-bold text-[#526B7C] uppercase">
                  <th scope="col" className="w-12 py-3 px-3 text-center">STT</th>
                  <th className="py-3 px-4">Mã hồ sơ & Đề cử</th>
                  <th className="py-3 px-4">Hạng mục</th>
                  <th className="py-3 px-4">Cá nhân / Tập thể</th>
                  <th className="py-3 px-4">Đơn vị đào tạo</th>
                  <th className="py-3 px-4">Trạng thái</th>
                  <th className="py-3 px-4 text-right">Thao tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EDF3F8] text-[13px]">
                {filteredApps.map((app, index) => {
                  const cat = WHITE_BIRD_CATEGORIES[app.category];
                  const badge = formatStatusBadge(app);
                  const waiting = isWhiteBirdWaitingForSchoolTransfer(app);
                  return (
                    <tr key={app.id} className="hover:bg-[#F8FBFD]">
                      <td className="py-3.5 px-3 text-center tabular-nums">{index + 1}</td>
                      <td className="py-3.5 px-4">
                        <div className="font-bold text-[#172A3A]">{app.nominationTitle}</div>
                        <div className="text-[11.5px] text-[#607483]">{app.id}</div>
                      </td>
                      <td className="py-3.5 px-4">
                        <span className="text-[11.5px] font-bold px-2.5 py-1 rounded bg-[#EBF6FC] text-[#0D78AE]">
                          {cat.shortName}
                        </span>
                      </td>
                      <td className="py-3.5 px-4">
                        <div className="font-semibold text-[#172A3A]">{app.nomineeName}</div>
                        <div className="text-[11.5px] text-[#607483]">
                          {app.nomineeType === 'INDIVIDUAL' ? 'Cá nhân' : 'Tập thể / Nhóm'} · MSSV{' '}
                          {app.studentId}
                        </div>
                      </td>
                      <td className="py-3.5 px-4 text-[12.5px] text-[#334155]">
                        {app.institutionName}
                      </td>
                      <td className="py-3.5 px-4">
                        <span
                          className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full border ${badge.cls}`}
                        >
                          {badge.label}
                        </span>
                      </td>
                      <td className="py-3.5 px-4 text-right">
                        {currentUser.primaryRole === 'CITY_OFFICER' && !waiting ? (
                          <StaffReviewLink route="white_bird_review" applicationId={app.id} variant="primary">
                            Thẩm định / Xét duyệt
                          </StaffReviewLink>
                        ) : (
                          <Button
                            type="button"
                            variant={waiting ? 'secondary' : 'primary'}
                            size="sm"
                            onClick={() => {
                              setSelectedAppId(app.id);
                              setWorkspaceOpen(true);
                            }}
                          >
                            {waiting ? 'Xem hồ sơ' : 'Thẩm định / Xét duyệt'}
                          </Button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
