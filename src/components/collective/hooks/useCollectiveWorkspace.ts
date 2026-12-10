import { useState, useRef, useEffect } from 'react';
import {
  CollectiveApplication,
  CollectiveRequirementId,
  SchoolRecognitionStatus,
  ViolationConfirmationStatus,
} from '../../../staff/collectiveTypes';
import {
  updateCollectiveRequirement,
  addCollectiveEvidence,
  removeCollectiveEvidence,
  submitCollectiveApplication,
  getCollectiveApplicationById,
  persistCollectiveApplication,
  applyCollectiveRequirementPatch,
  cacheCollectiveApplication,
} from '../../../staff/collectiveStore';
import { canEditSchoolSupplement, PROGRAM_SCHOOL_REVIEW_LABELS } from '../../../entities/application/programSchoolReview';
import { uploadRevisionEvidence } from '../../../entities/application/revisionEvidence';
import { apiRequest } from '../../../shared/api/httpClient';
import { isBackendMode } from '../../../shared/config/executionMode';
import {
  saveEvidenceFile,
  deleteEvidenceFile,
  getEvidenceBlobUrl,
  getEvidenceBlobUrlByIdOrName,
  revokeEvidenceBlobUrl,
  downloadEvidenceFile,
} from '../../../staff/demoEvidenceStorage';
import { ApplicationEvidence } from '../../../demo/fixtures/studentApplication';
import {
  calculateParticipationRate,
  isTT02ParticipationMet,
  calculateRecognitionRate,
  getMinimumRequiredRecognizedMembers,
  isTT03RecognitionMet,
} from '../../../entities/collective/collectiveCalculations';

export interface UseCollectiveWorkspaceProps {
  application: CollectiveApplication;
  revision?: {
    save(change: (draft: CollectiveApplication | null) => CollectiveApplication | null): void;
    submit(): Promise<CollectiveApplication>;
  };
  currentUserEmail?: string;
  onApplicationUpdated?: (updated: CollectiveApplication) => void;
  onSubmittedSuccess?: () => void;
}

export function useCollectiveWorkspace({
  application,
  revision,
  currentUserEmail = 'mai.nt@dut.udn.vn',
  onApplicationUpdated,
  onSubmittedSuccess,
}: UseCollectiveWorkspaceProps) {
  const [activeReqId, setActiveReqId] = useState<CollectiveRequirementId>('TT01');
  const [editingReqId, setEditingReqId] = useState<CollectiveRequirementId | null>(null);

  // Modals & Preview States
  const [isPreSubmitOpen, setIsPreSubmitOpen] = useState(false);
  const [isResultOpen, setIsResultOpen] = useState(false);
  const [previewFile, setPreviewFile] = useState<ApplicationEvidence | null>(null);
  const [previewBlobUrl, setPreviewBlobUrl] = useState<string | null>(null);
  const [isLoadingPreview, setIsLoadingPreview] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [uploadTargetReqId, setUploadTargetReqId] = useState<CollectiveRequirementId>('TT01');

  // Toast feedback
  const [toastMessage, setToastMessage] = useState<{ text: string; type: 'success' | 'warn' } | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const showToast = (text: string, type: 'success' | 'warn' = 'success') => {
    setToastMessage({ text, type });
    setTimeout(() => setToastMessage(null), 3500);
  };

  // -------------------------------------------------------------------------
  // FORM STATE FOR TT01 (Công nhận cấp Trường)
  // -------------------------------------------------------------------------
  const [tt01RecognitionStatus, setTt01RecognitionStatus] = useState<SchoolRecognitionStatus>(
    application.tt01.recognitionStatus ||
      (application.tt01.isRecognizedSchoolLevel || !application.tt01.decisionNumber
        ? 'recognized'
        : 'not_recognized')
  );
  const [tt01CollectiveName, setTt01CollectiveName] = useState(
    application.tt01.recognizedCollectiveName || application.collectiveName
  );
  const [tt01IssuingUnit, setTt01IssuingUnit] = useState(
    application.tt01.issuingUnitName ||
      (application.institutionName
        ? `Hội Sinh viên ${application.institutionName}`
        : '')
  );
  const [tt01DecisionNumber, setTt01DecisionNumber] = useState(
    application.tt01.decisionNumber || ''
  );
  const [tt01DecisionDate, setTt01DecisionDate] = useState(
    application.tt01.decisionDate || ''
  );
  const [tt01Notes, setTt01Notes] = useState(application.tt01.referenceNotes || '');

  // -------------------------------------------------------------------------
  // FORM STATE FOR TT02 (100% Tham gia phong trào)
  // -------------------------------------------------------------------------
  const [tt02TotalMembers, setTt02TotalMembers] = useState(application.tt02.totalMembers);
  const [tt02Participating, setTt02Participating] = useState(application.tt02.participatingCount);
  const [tt02CensusDate, setTt02CensusDate] = useState(application.tt02.censusDate || '');
  const [tt02Notes, setTt02Notes] = useState(application.tt02.notes || '');

  // -------------------------------------------------------------------------
  // FORM STATE FOR TT03 (>= 20% SV5T cấp Trường)
  // -------------------------------------------------------------------------
  const [tt03RecognizedCount, setTt03RecognizedCount] = useState(application.tt03.recognizedCount);
  const [tt03IssuingInstitution, setTt03IssuingInstitution] = useState(
    application.tt03.issuingInstitutionName || application.institutionName
  );
  const [tt03Notes, setTt03Notes] = useState(application.tt03.notes || '');

  // -------------------------------------------------------------------------
  // FORM STATE FOR TT04 (Không vi phạm quy định)
  // -------------------------------------------------------------------------
  const [tt04ViolationStatus, setTt04ViolationStatus] = useState<ViolationConfirmationStatus>(
    application.tt04.violationStatus || 'no_violations'
  );
  const [tt04ConfirmingUnit, setTt04ConfirmingUnit] = useState(
    application.tt04.confirmingUnitName || application.facultyName || application.institutionName || ''
  );
  const [tt04ConfirmationDate, setTt04ConfirmationDate] = useState(
    application.tt04.confirmationDate || ''
  );
  const [tt04DocNumber, setTt04DocNumber] = useState(
    application.tt04.confirmationDocNumber || ''
  );
  const [tt04Notes, setTt04Notes] = useState(application.tt04.notes || '');

  const [formErrors, setFormErrors] = useState<Record<string, string>>({});

  const editingRevision = Boolean(revision);
  // Keep declaration drafts while evidence updates the application.
  useEffect(() => {
    if (editingReqId !== null || editingRevision) return;

    setTt01RecognitionStatus(
      application.tt01.recognitionStatus ||
        (application.tt01.isRecognizedSchoolLevel || !application.tt01.decisionNumber
          ? 'recognized'
          : 'not_recognized')
    );
    setTt01CollectiveName(application.tt01.recognizedCollectiveName || application.collectiveName);
    setTt01IssuingUnit(
      application.tt01.issuingUnitName ||
        (application.institutionName
          ? `Hội Sinh viên ${application.institutionName}`
          : '')
    );
    setTt01DecisionNumber(application.tt01.decisionNumber || '');
    setTt01DecisionDate(application.tt01.decisionDate || '');
    setTt01Notes(application.tt01.referenceNotes || '');

    setTt02TotalMembers(application.tt02.totalMembers);
    setTt02Participating(application.tt02.participatingCount);
    setTt02CensusDate(application.tt02.censusDate || '');
    setTt02Notes(application.tt02.notes || '');

    setTt03RecognizedCount(application.tt03.recognizedCount);
    setTt03IssuingInstitution(application.tt03.issuingInstitutionName || application.institutionName);
    setTt03Notes(application.tt03.notes || '');

    setTt04ViolationStatus(
      application.tt04.violationStatus || 'no_violations'
    );
    setTt04ConfirmingUnit(
      application.tt04.confirmingUnitName || application.facultyName || application.institutionName || ''
    );
    setTt04ConfirmationDate(application.tt04.confirmationDate || '');
    setTt04DocNumber(application.tt04.confirmationDocNumber || '');
    setTt04Notes(application.tt04.notes || '');
  }, [application, editingReqId, editingRevision]);

  // Derived calculations using pure functions
  const sharedTotalMembers = application.tt02.totalMembers;
  const participationRate = calculateParticipationRate(application.tt02.participatingCount, sharedTotalMembers);
  const isTT02ThresholdMet = isTT02ParticipationMet(application.tt02.participatingCount, sharedTotalMembers);
  const recognitionRate = calculateRecognitionRate(application.tt03.recognizedCount, sharedTotalMembers);
  const minRequiredSv5tCount = getMinimumRequiredRecognizedMembers(sharedTotalMembers);
  const isTT03ThresholdMet = isTT03RecognitionMet(application.tt03.recognizedCount, sharedTotalMembers);

  const editingParticipationRate = editingRevision ? participationRate : calculateParticipationRate(tt02Participating, tt02TotalMembers);
  const editingRecognitionRate = editingRevision ? recognitionRate : calculateRecognitionRate(tt03RecognizedCount, sharedTotalMembers);

  const { status } = application;
  const isCitySupplement = status === 'city_supplement_pending' || status === 'city_supplement_requested';
  const isLegacyUnitSupplement = status === 'returned_for_correction';
  const isReadOnly = !editingRevision && (application.relationalProjection ||
    (status !== 'draft' && !isCitySupplement && !isLegacyUnitSupplement && !canEditSchoolSupplement(application.schoolReview)));
  const canEditRequirement = (reqId: CollectiveRequirementId) =>
    !isSubmitting && (editingRevision || (!isReadOnly && (status !== 'school_review' || canEditSchoolSupplement(application.schoolReview, reqId))));

  function editField<K extends 'tt01' | 'tt02' | 'tt03' | 'tt04', V>(
    key: K, setLocal: (value: V) => void, patch: (value: V) => Partial<CollectiveApplication[K]>
  ) {
    if (!revision) return setLocal;
    return (value: V) => {
      if (!canEditRequirement(key.toUpperCase() as CollectiveRequirementId)) return;
      revision.save((draft) => applyCollectiveRequirementPatch(draft ?? application, key, patch(value)));
    };
  }

  const getStatusBadge = () => {
    switch (status) {
      case 'draft':
        return { label: 'Đang hoàn thiện hồ sơ', style: 'text-[#0D78AE] bg-[#EAF6FC] border-[#CFE3F0]' };
      case 'school_review':
        return { label: application.schoolReview ? PROGRAM_SCHOOL_REVIEW_LABELS[application.schoolReview.status] : 'Đơn vị đang sơ tuyển', style: 'text-[#0369A1] bg-[#F0F9FF] border-[#BAE6FD]' };
      case 'returned_for_correction':
        return { label: 'Đơn vị yêu cầu bổ sung', style: 'text-[#B45309] bg-[#FFFBEB] border-[#FDE68A]' };
      case 'submitted_for_unit_confirmation':
        return { label: 'Đã nộp · Chờ đơn vị sơ tuyển', style: 'text-[#0369A1] bg-[#F0F9FF] border-[#BAE6FD]' };
      case 'city_supplement_pending':
      case 'city_supplement_requested':
        return { label: 'Cần bổ sung hồ sơ theo yêu cầu Thành phố', style: 'text-[#B45309] bg-[#FFFBEB] border-[#FDE68A]' };
      case 'city_supplement_returned':
        return { label: 'Đã gửi bổ sung — Chờ thẩm định lại', style: 'text-[#0D78AE] bg-[#EAF6FC] border-[#CFE3F0]' };
      case 'city_unassigned':
      case 'city_assigned':
        return { label: 'Đã nộp — Chờ phân công xét', style: 'text-[#D97706] bg-[#FEF6EB] border-[#FADDB6]' };
      case 'city_in_review':
        return { label: 'Đang thẩm định độc lập', style: 'text-[#D97706] bg-[#FEF6EB] border-[#FADDB6]' };
      case 'city_review_completed':
      case 'committee_pending':
      case 'finalized':
        return { label: 'Đã hoàn tất xét — Chờ công bố', style: 'text-[#0D78AE] bg-[#EAF6FC] border-[#CFE3F0]' };
      case 'published':
        return { label: 'Đã có kết quả chính thức', style: 'text-[#16A34A] bg-[#EDF9F1] border-[#C6EED5]' };
      default:
        return { label: 'Hồ sơ tập thể', style: 'text-[#607483] bg-[#F1F5F9] border-[#E2E8F0]' };
    }
  };

  const getReqStatus = (reqId: CollectiveRequirementId): { label: string; color: string } => {
    switch (reqId) {
      case 'TT01':
        return application.tt01.isRecognizedSchoolLevel && application.tt01.evidenceFiles?.length > 0
          ? { label: 'Đạt điều kiện', color: 'text-[#16A34A] bg-[#EDF9F1]' }
          : { label: 'Chưa đủ', color: 'text-[#D97706] bg-[#FEF6EB]' };
      case 'TT02':
        return isTT02ThresholdMet && application.tt02.evidenceFiles?.length > 0
          ? { label: 'Đạt 100%', color: 'text-[#16A34A] bg-[#EDF9F1]' }
          : { label: 'Chưa đủ 100%', color: 'text-[#D97706] bg-[#FEF6EB]' };
      case 'TT03':
        return isTT03ThresholdMet && application.tt03.evidenceFiles?.length > 0
          ? { label: 'Đạt ≥ 20%', color: 'text-[#16A34A] bg-[#EDF9F1]' }
          : { label: 'Chưa đủ 20%', color: 'text-[#D97706] bg-[#FEF6EB]' };
      case 'TT04':
        return application.tt04.noViolationsConfirmed && application.tt04.evidenceFiles?.length > 0
          ? { label: 'Xác nhận hợp lệ', color: 'text-[#16A34A] bg-[#EDF9F1]' }
          : { label: 'Chưa có xác nhận', color: 'text-[#D97706] bg-[#FEF6EB]' };
      default:
        return { label: 'Chưa đủ', color: 'text-[#D97706] bg-[#FEF6EB]' };
    }
  };

  const handleStartEdit = (reqId: CollectiveRequirementId) => {
    if (!canEditRequirement(reqId)) return;
    setEditingReqId(reqId);
    setFormErrors({});
  };

  const handleCancelEdit = () => {
    setEditingReqId(null);
    setFormErrors({});
  };

  const handleSaveTT01 = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEditRequirement('TT01')) return;
    const errors: Record<string, string> = {};

    if (!tt01IssuingUnit.trim()) {
      errors.issuingUnit = 'Vui lòng nhập đơn vị ra quyết định công nhận';
    }
    if (tt01RecognitionStatus === 'recognized' && !tt01DecisionNumber.trim()) {
      errors.decisionNumber = 'Vui lòng nhập số/ký hiệu quyết định công nhận cấp Trường';
    }

    if (Object.keys(errors).length > 0) {
      setFormErrors(errors);
      showToast('Vui lòng kiểm tra các trường bắt buộc', 'warn');
      return;
    }

    updateCollectiveRequirement(application.id, 'tt01', {
      isRecognizedSchoolLevel: tt01RecognitionStatus === 'recognized',
      recognitionStatus: tt01RecognitionStatus,
      recognizedCollectiveName: tt01CollectiveName.trim(),
      issuingUnitName: tt01IssuingUnit.trim(),
      decisionNumber: tt01DecisionNumber.trim(),
      decisionDate: tt01DecisionDate.trim(),
      referenceNotes: tt01Notes.trim(),
    });

    setEditingReqId(null);
    setFormErrors({});
    if (!isBackendMode()) showToast('Đã lưu kê khai Tiêu chuẩn TT01 (Công nhận cấp Trường)');
  };

  const handleSaveTT02 = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEditRequirement('TT02')) return;
    const errors: Record<string, string> = {};

    if (tt02TotalMembers <= 0) {
      errors.totalMembers = 'Tổng số sinh viên phải lớn hơn 0';
    }
    if (tt02Participating < 0) {
      errors.participating = 'Số sinh viên tham gia không được âm';
    }
    if (tt02Participating > tt02TotalMembers) {
      errors.participating = 'Số sinh viên tham gia không thể vượt quá tổng số sinh viên';
    }

    if (Object.keys(errors).length > 0) {
      setFormErrors(errors);
      showToast('Dữ liệu số lượng không hợp lệ', 'warn');
      return;
    }

    updateCollectiveRequirement(application.id, 'tt02', {
      totalMembers: Math.floor(tt02TotalMembers),
      participatingCount: Math.floor(tt02Participating),
      censusDate: tt02CensusDate.trim(),
      notes: tt02Notes.trim(),
    });

    setEditingReqId(null);
    setFormErrors({});
    if (!isBackendMode()) showToast('Đã lưu kê khai Tiêu chuẩn TT02 (Tham gia phong trào)');
  };

  const handleSaveTT03 = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEditRequirement('TT03')) return;
    const errors: Record<string, string> = {};

    if (tt03RecognizedCount < 0) {
      errors.recognizedCount = 'Số sinh viên đạt SV5T không được âm';
    }
    if (tt03RecognizedCount > sharedTotalMembers) {
      errors.recognizedCount = `Số sinh viên đạt SV5T không thể vượt quá tổng số sinh viên (${sharedTotalMembers})`;
    }

    if (Object.keys(errors).length > 0) {
      setFormErrors(errors);
      showToast('Dữ liệu số lượng không hợp lệ', 'warn');
      return;
    }

    updateCollectiveRequirement(application.id, 'tt03', {
      recognizedCount: Math.floor(tt03RecognizedCount),
      issuingInstitutionName: tt03IssuingInstitution.trim() || application.institutionName,
      notes: tt03Notes.trim(),
    });

    setEditingReqId(null);
    setFormErrors({});
    if (!isBackendMode()) showToast('Đã lưu kê khai Tiêu chuẩn TT03 (Thành viên đạt SV5T cấp Trường)');
  };

  const handleSaveTT04 = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEditRequirement('TT04')) return;
    const errors: Record<string, string> = {};

    if (!tt04ConfirmingUnit.trim()) {
      errors.confirmingUnit = 'Vui lòng nhập đơn vị xác nhận';
    }

    if (Object.keys(errors).length > 0) {
      setFormErrors(errors);
      showToast('Vui lòng kiểm tra các trường bắt buộc', 'warn');
      return;
    }

    updateCollectiveRequirement(application.id, 'tt04', {
      noViolationsConfirmed: tt04ViolationStatus === 'no_violations',
      violationStatus: tt04ViolationStatus,
      confirmingUnitName: tt04ConfirmingUnit.trim(),
      confirmationDate: tt04ConfirmationDate.trim(),
      confirmationDocNumber: tt04DocNumber.trim(),
      notes: tt04Notes.trim(),
    });

    setEditingReqId(null);
    setFormErrors({});
    if (!isBackendMode()) showToast('Đã lưu kê khai Tiêu chuẩn TT04 (Chấp hành quy chế & kỷ luật)');
  };

  const handleTriggerUpload = (reqId: CollectiveRequirementId) => {
    if (!canEditRequirement(reqId)) return;
    setUploadTargetReqId(reqId);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
      fileInputRef.current.click();
    }
  };

  const handleFileInputChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0 || !canEditRequirement(uploadTargetReqId)) return;

    setIsUploading(true);
    try {
      const current = getCollectiveApplicationById(application.id);
      if (isBackendMode() && current && !revision) await persistCollectiveApplication(current);
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        if (revision) {
          const evidence = await uploadRevisionEvidence('collective', application.id, uploadTargetReqId, file);
          const key = uploadTargetReqId.toLowerCase() as 'tt01' | 'tt02' | 'tt03' | 'tt04';
          revision.save((draft) => {
            const workingCopy = draft ?? application;
            return applyCollectiveRequirementPatch(workingCopy, key, {
              evidenceFiles: [...(workingCopy[key].evidenceFiles || []), evidence],
            });
          });
          continue;
        }
        const newEvidenceId = `ev-col-${Date.now()}-${i}`;
        const ext = file.name.split('.').pop()?.toLowerCase() || 'bin';
        const fileTypeMap: Record<string, ApplicationEvidence['fileType']> = {
          pdf: 'pdf',
          jpg: 'jpg',
          jpeg: 'jpg',
          png: 'png',
          webp: 'webp',
          xlsx: 'xlsx',
          xls: 'xlsx',
          docx: 'docx',
          doc: 'docx',
        };
        const resolvedType = fileTypeMap[ext] || 'pdf';

        const sizeKb = Math.round(file.size / 1024);
        const sizeFormatted = sizeKb > 1024 ? `${(sizeKb / 1024).toFixed(1)} MB` : `${sizeKb} KB`;

        await saveEvidenceFile(newEvidenceId, file, file.name, resolvedType, {
          size: sizeFormatted,
          reqId: uploadTargetReqId,
          applicationId: application.id,
          ownerTrack: 'COLLECTIVE',
          expectedSubmittedRevision: application.schoolReview?.submittedRevision,
        });

        const newEvidenceItem: ApplicationEvidence = {
          id: newEvidenceId,
          name: file.name,
          fileType: resolvedType,
          size: sizeFormatted,
          uploadedAt: new Date().toLocaleDateString('vi-VN'),
          status: 'ready',
          url: `/api/v2/portal/evidence/${encodeURIComponent(newEvidenceId)}`,
        };

        addCollectiveEvidence(application.id, uploadTargetReqId, newEvidenceItem);
      }
      showToast(`Đã thêm ${files.length} tệp minh chứng cho ${uploadTargetReqId}`);
    } catch (err) {
      console.error('File upload error:', err);
      showToast('Có lỗi xảy ra khi lưu tệp minh chứng', 'warn');
    } finally {
      setIsUploading(false);
    }
  };

  const handleDeleteEvidence = async (reqId: CollectiveRequirementId, fileId: string) => {
    if (!canEditRequirement(reqId)) return;
    if (revision) {
      const key = reqId.toLowerCase() as 'tt01' | 'tt02' | 'tt03' | 'tt04';
      revision.save((draft) => {
        const workingCopy = draft ?? application;
        return applyCollectiveRequirementPatch(workingCopy, key, {
          evidenceFiles: (workingCopy[key].evidenceFiles || []).filter((file) => file.id !== fileId),
        });
      });
      return;
    }
    try {
      if (isBackendMode()) {
        const revision = application.schoolReview?.submittedRevision;
        await apiRequest(`/api/v2/portal/evidence/${encodeURIComponent(fileId)}`, {
          method: 'DELETE',
          ...(revision === undefined ? {} : { headers: { 'X-Submitted-Revision': String(revision) } }),
        });
      }
      await deleteEvidenceFile(fileId);
      removeCollectiveEvidence(application.id, reqId, fileId);
      showToast('Đã xóa tệp minh chứng');
    } catch (err) {
      console.error('Error deleting file:', err);
      showToast('Không thể xóa tệp minh chứng', 'warn');
    }
  };

  const handleOpenPreview = async (file: ApplicationEvidence) => {
    setPreviewFile(file);
    setIsLoadingPreview(true);
    try {
      const url = await getEvidenceBlobUrlByIdOrName(file.id, file.name);
      setPreviewBlobUrl(url || file.url || null);
    } catch {
      setPreviewBlobUrl(file.url || null);
    } finally {
      setIsLoadingPreview(false);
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
    setPreviewFile(null);
    setPreviewBlobUrl(null);
  };

  const handleDownloadFile = async (file: ApplicationEvidence) => {
    const ok = await downloadEvidenceFile(file.id, file.name);
    if (!ok) {
      showToast('Đang tải tệp về máy tính...');
    }
  };

  const handleConfirmSubmit = async (publishRevision = false) => {
    const schoolReview = application.schoolReview;
    const sendOfficialSupplement = !publishRevision && isBackendMode() &&
      (revision || application.relationalProjection) && schoolReview?.status === 'supplement_requested';
    if ((isReadOnly && !sendOfficialSupplement) || isSubmitting || isUploading) return;
    setIsSubmitting(true);
    try {
      if (publishRevision && revision) {
        const updated = await revision.submit();
        cacheCollectiveApplication(updated);
        showToast('Đã cập nhật hồ sơ Tập thể Sinh viên 5 tốt.');
        return;
      }
      if (sendOfficialSupplement && schoolReview) {
        const path = application.relationalProjection
          ? '/api/v2/collective-applications'
          : '/api/v2/portal/collective/applications';
        const result = await apiRequest<{ data: { schoolReview: typeof schoolReview; updatedAt: string } }>(
          `${path}/${encodeURIComponent(application.id)}/school-review`,
          { method: 'POST', body: { action: 'resubmit', expectedVersion: schoolReview.version } },
        );
        const updated = { ...application, schoolReview: result.data.schoolReview, updatedAt: result.data.updatedAt };
        cacheCollectiveApplication(updated);
        onApplicationUpdated?.(updated);
        setIsPreSubmitOpen(false);
        showToast('Đã gửi hồ sơ bổ sung đến đơn vị.');
        return;
      }
      const result = await submitCollectiveApplication(application.id, {
        name: application.preparedByUserName || 'Đại diện tập thể',
        role: application.representative?.position || 'Đại diện tập thể',
      });
      if (result.success && result.application) {
        handleCancelEdit();
        setIsPreSubmitOpen(false);
        showToast(result.message);
        onApplicationUpdated?.(result.application);
        onSubmittedSuccess?.();
      } else {
        showToast(result.message || 'Không thể nộp hồ sơ', 'warn');
      }
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Chưa thể cập nhật hồ sơ. Vui lòng thử lại.', 'warn');
    } finally {
      setIsSubmitting(false);
    }
  };

  const currentReqEvidence: ApplicationEvidence[] =
    application[
      activeReqId === 'TT01'
        ? 'tt01'
        : activeReqId === 'TT02'
        ? 'tt02'
        : activeReqId === 'TT03'
        ? 'tt03'
        : 'tt04'
    ].evidenceFiles || [];

  return {
    activeReqId,
    setActiveReqId,
    editingReqId,
    isPreSubmitOpen,
    setIsPreSubmitOpen,
    isResultOpen,
    setIsResultOpen,
    previewFile,
    previewBlobUrl,
    isLoadingPreview,
    isUploading,
    isSubmitting,
    toastMessage,
    fileInputRef,
    // Forms state
    tt01RecognitionStatus: editingRevision
      ? application.tt01.recognitionStatus ?? (application.tt01.isRecognizedSchoolLevel ? 'recognized' : 'not_recognized')
      : tt01RecognitionStatus,
    setTt01RecognitionStatus: editField('tt01', setTt01RecognitionStatus, (recognitionStatus: SchoolRecognitionStatus) => ({
      recognitionStatus, isRecognizedSchoolLevel: recognitionStatus === 'recognized',
    })),
    tt01CollectiveName: editingRevision ? application.tt01.recognizedCollectiveName ?? application.collectiveName : tt01CollectiveName,
    setTt01CollectiveName: editField('tt01', setTt01CollectiveName, (recognizedCollectiveName: string) => ({ recognizedCollectiveName })),
    tt01IssuingUnit: editingRevision ? application.tt01.issuingUnitName ?? '' : tt01IssuingUnit,
    setTt01IssuingUnit: editField('tt01', setTt01IssuingUnit, (issuingUnitName: string) => ({ issuingUnitName })),
    tt01DecisionNumber: editingRevision ? application.tt01.decisionNumber ?? '' : tt01DecisionNumber,
    setTt01DecisionNumber: editField('tt01', setTt01DecisionNumber, (decisionNumber: string) => ({ decisionNumber })),
    tt01DecisionDate: editingRevision ? application.tt01.decisionDate ?? '' : tt01DecisionDate,
    setTt01DecisionDate: editField('tt01', setTt01DecisionDate, (decisionDate: string) => ({ decisionDate })),
    tt01Notes: editingRevision ? application.tt01.referenceNotes ?? '' : tt01Notes,
    setTt01Notes: editField('tt01', setTt01Notes, (referenceNotes: string) => ({ referenceNotes })),
    tt02TotalMembers: editingRevision ? application.tt02.totalMembers : tt02TotalMembers,
    setTt02TotalMembers: editField('tt02', setTt02TotalMembers, (totalMembers: number) => ({ totalMembers })),
    tt02Participating: editingRevision ? application.tt02.participatingCount : tt02Participating,
    setTt02Participating: editField('tt02', setTt02Participating, (participatingCount: number) => ({ participatingCount })),
    tt02CensusDate: editingRevision ? application.tt02.censusDate ?? '' : tt02CensusDate,
    setTt02CensusDate: editField('tt02', setTt02CensusDate, (censusDate: string) => ({ censusDate })),
    tt02Notes: editingRevision ? application.tt02.notes ?? '' : tt02Notes,
    setTt02Notes: editField('tt02', setTt02Notes, (notes: string) => ({ notes })),
    tt03RecognizedCount: editingRevision ? application.tt03.recognizedCount : tt03RecognizedCount,
    setTt03RecognizedCount: editField('tt03', setTt03RecognizedCount, (recognizedCount: number) => ({ recognizedCount })),
    tt03IssuingInstitution: editingRevision ? application.tt03.issuingInstitutionName ?? application.institutionName : tt03IssuingInstitution,
    setTt03IssuingInstitution: editField('tt03', setTt03IssuingInstitution, (issuingInstitutionName: string) => ({ issuingInstitutionName })),
    tt03Notes: editingRevision ? application.tt03.notes ?? '' : tt03Notes,
    setTt03Notes: editField('tt03', setTt03Notes, (notes: string) => ({ notes })),
    tt04ViolationStatus: editingRevision
      ? application.tt04.violationStatus ?? (application.tt04.noViolationsConfirmed ? 'no_violations' : 'needs_clarification')
      : tt04ViolationStatus,
    setTt04ViolationStatus: editField('tt04', setTt04ViolationStatus, (violationStatus: ViolationConfirmationStatus) => ({
      violationStatus, noViolationsConfirmed: violationStatus === 'no_violations',
    })),
    tt04ConfirmingUnit: editingRevision ? application.tt04.confirmingUnitName ?? '' : tt04ConfirmingUnit,
    setTt04ConfirmingUnit: editField('tt04', setTt04ConfirmingUnit, (confirmingUnitName: string) => ({ confirmingUnitName })),
    tt04ConfirmationDate: editingRevision ? application.tt04.confirmationDate ?? '' : tt04ConfirmationDate,
    setTt04ConfirmationDate: editField('tt04', setTt04ConfirmationDate, (confirmationDate: string) => ({ confirmationDate })),
    tt04DocNumber: editingRevision ? application.tt04.confirmationDocNumber ?? '' : tt04DocNumber,
    setTt04DocNumber: editField('tt04', setTt04DocNumber, (confirmationDocNumber: string) => ({ confirmationDocNumber })),
    tt04Notes: editingRevision ? application.tt04.notes ?? '' : tt04Notes,
    setTt04Notes: editField('tt04', setTt04Notes, (notes: string) => ({ notes })),
    formErrors,
    // Metrics
    sharedTotalMembers,
    participationRate,
    isTT02ThresholdMet,
    recognitionRate,
    minRequiredSv5tCount,
    isTT03ThresholdMet,
    editingParticipationRate,
    editingRecognitionRate,
    status,
    isReadOnly,
    isRequirementReadOnly: !canEditRequirement(activeReqId),
    statusBadge: getStatusBadge(),
    currentReqEvidence,
    // Actions
    getReqStatus,
    handleStartEdit,
    handleCancelEdit,
    handleSaveTT01,
    handleSaveTT02,
    handleSaveTT03,
    handleSaveTT04,
    handleTriggerUpload,
    handleFileInputChange,
    handleDeleteEvidence,
    handleOpenPreview,
    handleClosePreview,
    handleDownloadFile,
    handleConfirmSubmit,
  };
}
