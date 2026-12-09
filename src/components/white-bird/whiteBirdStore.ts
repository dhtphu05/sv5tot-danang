/**
 * 5TOT Đà Nẵng — Giải thưởng "9/1" Cấp Thành phố Store & Backend Sync
 * Đơn vị tổ chức: Ban Thư ký Hội Sinh viên Việt Nam Thành phố Đà Nẵng.
 * Hồ sơ Giải thưởng 9/1 được sơ tuyển tại đơn vị trước khi chuyển lên Thành phố.
 */

import { isBackendMode } from '../../shared/config/executionMode';
import { apiRequest } from '../../shared/api/httpClient';
import {
  DEFAULT_TRAINING_INSTITUTION,
  findParticipatingInstitutionById,
  normalizeTrainingInstitutionId,
} from '../../demo/fixtures/institutionRegistry';
import { StudentProfileDto } from '../../entities/application/studentApplicationTypes';
import {
  canEditSchoolSupplement,
  createDemoProgramReview,
  createProgramApplicationWriter,
  resolveProgramSchoolUnit,
  returnDemoSchoolSupplement,
  withDraftSchoolUnit,
} from '../../entities/application/programSchoolReview';
import { isWhiteBirdCityEligible } from '../../staff/programCityEligibility';
import {
  WhiteBirdApplication,
  WhiteBirdCategory,
  WhiteBirdEvidenceItem,
  WhiteBirdNomineeType,
  WhiteBirdRequirementId,
  WhiteBirdRequirementJudgment,
  WhiteBirdWB01Declaration,
  WhiteBirdWB02Declaration,
  WhiteBirdWB03Declaration,
  WhiteBirdTruyenLuaEvidenceCategory,
  WHITE_BIRD_TRUYEN_LUA_CATEGORY_LABELS,
  isValidOptionalHttpUrl,
} from './whiteBirdTypes';

const LOCAL_STORAGE_KEY = '5tot_white_bird_applications_store';
export const persistWhiteBirdApplication = createProgramApplicationWriter<WhiteBirdApplication>('white-bird');

type StoreListener = () => void;
const listeners = new Set<StoreListener>();

function notifyListeners(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function subscribeToWhiteBirdStore(listener: StoreListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

let nodeMemoryStorage: WhiteBirdApplication[] = [];

function loadFromStorage(): WhiteBirdApplication[] {
  if (typeof window === 'undefined') {
    return JSON.parse(JSON.stringify(nodeMemoryStorage));
  }
  try {
    const raw = window.localStorage.getItem(LOCAL_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

let storeApps: WhiteBirdApplication[] = loadFromStorage();

function saveToStorage(apps: WhiteBirdApplication[]): void {
  storeApps = apps;
  if (typeof window === 'undefined') {
    nodeMemoryStorage = JSON.parse(JSON.stringify(apps));
  } else {
    try {
      window.localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(apps));
    } catch {
      // ignore storage quota errors
    }
  }
  notifyListeners();
}

function syncAppToBackend(app: WhiteBirdApplication): void {
  if (!isBackendMode()) return;
  void persistWhiteBirdApplication(app).catch(() => {});
}

export function cacheWhiteBirdApplication(app: WhiteBirdApplication): void {
  saveToStorage(storeApps.some((record) => record.id === app.id)
    ? storeApps.map((record) => record.id === app.id ? app : record)
    : [app, ...storeApps]);
}

export function getAllWhiteBirdApplications(): WhiteBirdApplication[] {
  return [...storeApps];
}

export function getSubmittedWhiteBirdApplicationsForUdn(): WhiteBirdApplication[] {
  return storeApps.filter(isWhiteBirdCityEligible);
}

export function canEditWhiteBirdApplication(app: WhiteBirdApplication, criterion?: WhiteBirdRequirementId): boolean {
  return app.status === 'draft' || app.status === 'supplement_requested' ||
    canEditSchoolSupplement(app.schoolReview, criterion);
}

export async function hydrateWhiteBirdStore(): Promise<WhiteBirdApplication[]> {
  if (!isBackendMode()) {
    storeApps = loadFromStorage();
    notifyListeners();
    return storeApps;
  }
  try {
    const checkpoint = persistWhiteBirdApplication.getHydrationCheckpoint();
    const res = await apiRequest<{ success: boolean; data: WhiteBirdApplication[] }>(
      '/api/v2/portal/white-bird/applications'
    );
    if (res && Array.isArray(res.data)) {
      const validRecords = res.data.filter((remote) => Boolean(remote?.id)).map(withDraftSchoolUnit);
      saveToStorage(persistWhiteBirdApplication.mergeLocalDrafts(validRecords, storeApps, checkpoint));
    }
  } catch {
    // fallback to local storage
  }
  return storeApps;
}

export function createWhiteBirdApplication(payload: {
  nominationTitle?: string;
  category: WhiteBirdCategory;
  nomineeType: WhiteBirdNomineeType;
  nomineeName: string;
  studentId?: string;
  institutionId?: string;
  institutionName?: string;
  schoolReviewUnitId?: string;
  schoolReviewUnitName?: string;
  facultyName?: string;
  className?: string;
  academicYear?: string;
  contactPhone?: string;
  preparedByUserId?: string;
  preparedByUserName?: string;
  preparedByUserEmail?: string;
}): WhiteBirdApplication {
  const now = new Date().toISOString();
  const id = `GT91-2026-DN-${Date.now().toString(36).toUpperCase()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
  const academicYear = payload.academicYear || '2025–2026';
  const resolvedNominationTitle =
    payload.category === 'TRUYEN_LUA'
      ? (payload.nominationTitle?.trim() || `Báo cáo thành tích cá nhân – ${payload.nomineeName.trim()}`)
      : (payload.nominationTitle?.trim() || 'Hồ sơ đề cử Giải thưởng 9/1 cấp Thành phố');

  const institutionId = normalizeTrainingInstitutionId(payload.institutionId || DEFAULT_TRAINING_INSTITUTION.id);
  const institutionName =
    payload.institutionName ||
    findParticipatingInstitutionById(institutionId)?.officialName ||
    DEFAULT_TRAINING_INSTITUTION.officialName;
  const routing = resolveProgramSchoolUnit(institutionId);
  const derivedUnitId = routing.unit?.id || `unit-${institutionId.toLowerCase().replace(/^inst-/, '')}`;

  const newApp: WhiteBirdApplication = {
    id,
    nominationTitle: resolvedNominationTitle,
    category: payload.category,
    nomineeType: payload.category === 'TRUYEN_LUA' ? 'INDIVIDUAL' : payload.nomineeType,
    nomineeName: payload.nomineeName.trim(),
    studentId: (payload.studentId || '').trim(),
    institutionId,
    institutionName,
    schoolReviewUnitId: payload.schoolReviewUnitId || derivedUnitId,
    schoolReviewUnitName: payload.schoolReviewUnitName || routing.unit?.officialName || `Hội Sinh viên ${institutionName}`,
    facultyName: (payload.facultyName || '').trim(),
    className: (payload.className || '').trim(),
    academicYear,
    contactPhone: (payload.contactPhone || '').trim(),
    preparedByUserId: payload.preparedByUserId || 'std-user',
    preparedByUserName: payload.preparedByUserName || payload.nomineeName.trim() || 'Sinh viên nộp hồ sơ',
    preparedByUserEmail: payload.preparedByUserEmail || 'sinhvien@danang.edu.vn',
    status: 'draft',
    createdAt: now,
    updatedAt: now,
    wb01Judgment: 'not_reviewed',
    wb02Judgment: 'not_reviewed',
    wb03Judgment: 'not_reviewed',
    requirements: {
      wb01: {
        nominatingUnitType: 'BTK_HSV_TRUONG',
        nominatingUnitName: `Ban Thư ký Hội Sinh viên ${payload.institutionName}`,
        nominatingDocumentNumber: '',
        nominatingDate: '',
        nominatorSignerName: '',
        endorsementSummary: '',
        evidenceFiles: [],
      },
      wb02: {
        reportTitle:
          payload.category === 'TRUYEN_LUA'
            ? `Báo cáo thành tích cá nhân – ${payload.nomineeName.trim()}`
            : resolvedNominationTitle,
        implementationPeriod: `Năm học ${academicYear}`,
        contextAndObjectives: '',
        solutionAndExecution: '',
        impactAndResults: '',
        scalabilityAndSpread: '',
        exemplaryNature: '',
        leadRepresentative:
          payload.nomineeType === 'COLLECTIVE'
            ? `${payload.preparedByUserName}${payload.studentId ? ` (${payload.studentId})` : ''}`
            : '',
        leadUnit: payload.facultyName ? `${payload.facultyName} – ${payload.institutionName}` : payload.institutionName,
        leadPhone: payload.contactPhone || '',
        leadEmail: payload.preparedByUserEmail || '',
        presentationLink: '',
        coAuthorsOrTeamMembers:
          payload.nomineeType === 'COLLECTIVE'
            ? `${payload.preparedByUserName} (${payload.studentId}) - Đại diện nhóm tác giả / tập thể`
            : '',
        commitmentConfirmed: false,
        evidenceFiles: [],
        ...(payload.category === 'TRUYEN_LUA'
          ? {
              nomineeFaculty: payload.facultyName || '',
              nomineeClass: payload.className || '',
              nomineePhone: payload.contactPhone || '',
              nomineeEmail: payload.preparedByUserEmail || '',
              nomineeCurrentRole: '',
              nomineeYearOfStudy: '',
              nomineePoliticalStatus: 'DOAN_VIEN',
              officerTerms: [],
              annualAchievements: [],
              academicAndPriority: {
                gpaText: '',
                trainingScoreText: '',
                sv5tRecognitions: '',
                volunteerActivities: '',
                scientificResearch: '',
                otherAwards: '',
              },
            }
          : {}),
      },
      wb03: {
        awardOrRecognitionSummary: '',
        highestAwardLevel: '',
        decisionNumbersAndDates: '',
        mediaAndProductLinks: '',
        practicalApplicationNote: '',
        evidenceFiles: [],
      },
    },
  };

  const next = [newApp, ...storeApps];
  saveToStorage(next);
  syncAppToBackend(newApp);
  return newApp;
}

export function updateWhiteBirdBasicInfo(
  appId: string,
  updates: Partial<
    Pick<
      WhiteBirdApplication,
      | 'nominationTitle'
      | 'category'
      | 'nomineeType'
      | 'nomineeName'
      | 'facultyName'
      | 'className'
      | 'contactPhone'
      | 'institutionId'
      | 'institutionName'
      | 'schoolReviewUnitId'
      | 'schoolReviewUnitName'
    >
  >
): WhiteBirdApplication | null {
  const idx = storeApps.findIndex((a) => a.id === appId);
  if (idx < 0) return null;
  const current = storeApps[idx];
  if (current.status !== 'draft') return null;
  const nextCategory = updates.category ?? current.category;
  const nextNomineeType =
    nextCategory === 'TRUYEN_LUA'
      ? 'INDIVIDUAL'
      : updates.nomineeType ?? current.nomineeType;

  const updated: WhiteBirdApplication = {
    ...current,
    ...updates,
    category: nextCategory,
    nomineeType: nextNomineeType,
    updatedAt: new Date().toISOString(),
  };

  const next = [...storeApps];
  next[idx] = updated;
  saveToStorage(next);
  syncAppToBackend(updated);
  return updated;
}

export function updateWhiteBirdWB01(
  appId: string,
  patch: Partial<WhiteBirdWB01Declaration>
): WhiteBirdApplication | null {
  const idx = storeApps.findIndex((a) => a.id === appId);
  if (idx < 0) return null;
  const current = storeApps[idx];
  if (!canEditWhiteBirdApplication(current, 'WB01')) return null;
  const updated: WhiteBirdApplication = {
    ...current,
    updatedAt: new Date().toISOString(),
    requirements: {
      ...current.requirements,
      wb01: {
        ...current.requirements.wb01,
        ...patch,
      },
    },
  };
  const next = [...storeApps];
  next[idx] = updated;
  saveToStorage(next);
  syncAppToBackend(updated);
  return updated;
}

export function updateWhiteBirdWB02(
  appId: string,
  patch: Partial<WhiteBirdWB02Declaration>
): WhiteBirdApplication | null {
  const idx = storeApps.findIndex((a) => a.id === appId);
  if (idx < 0) return null;
  const current = storeApps[idx];
  if (!canEditWhiteBirdApplication(current, 'WB02')) return null;
  const updated: WhiteBirdApplication = {
    ...current,
    updatedAt: new Date().toISOString(),
    requirements: {
      ...current.requirements,
      wb02: {
        ...current.requirements.wb02,
        ...patch,
      },
    },
  };
  const next = [...storeApps];
  next[idx] = updated;
  saveToStorage(next);
  syncAppToBackend(updated);
  return updated;
}

export function updateWhiteBirdWB03(
  appId: string,
  patch: Partial<WhiteBirdWB03Declaration>
): WhiteBirdApplication | null {
  const idx = storeApps.findIndex((a) => a.id === appId);
  if (idx < 0) return null;
  const current = storeApps[idx];
  if (!canEditWhiteBirdApplication(current, 'WB03')) return null;
  const updated: WhiteBirdApplication = {
    ...current,
    updatedAt: new Date().toISOString(),
    requirements: {
      ...current.requirements,
      wb03: {
        ...current.requirements.wb03,
        ...patch,
      },
    },
  };
  const next = [...storeApps];
  next[idx] = updated;
  saveToStorage(next);
  syncAppToBackend(updated);
  return updated;
}

export function addWhiteBirdEvidence(
  appId: string,
  reqId: WhiteBirdRequirementId,
  evidence: WhiteBirdEvidenceItem
): WhiteBirdApplication | null {
  const idx = storeApps.findIndex((a) => a.id === appId);
  if (idx < 0) return null;
  const current = storeApps[idx];
  if (!canEditWhiteBirdApplication(current, reqId)) return null;
  const key = reqId.toLowerCase() as 'wb01' | 'wb02' | 'wb03';
  const existingFiles = current.requirements[key].evidenceFiles || [];
  const nextFiles = [...existingFiles, evidence];
  const autoSummary =
    current.category === 'TRUYEN_LUA' && reqId === 'WB03'
      ? synthesizeTruyenLuaWb03Summary(nextFiles)
      : undefined;

  const updated: WhiteBirdApplication = {
    ...current,
    updatedAt: new Date().toISOString(),
    requirements: {
      ...current.requirements,
      [key]: {
        ...current.requirements[key],
        evidenceFiles: nextFiles,
        ...(autoSummary ? { awardOrRecognitionSummary: autoSummary } : {}),
      },
    },
  };
  const next = [...storeApps];
  next[idx] = updated;
  saveToStorage(next);
  syncAppToBackend(updated);
  return updated;
}

export function removeWhiteBirdEvidence(
  appId: string,
  reqId: WhiteBirdRequirementId,
  evidenceId: string
): WhiteBirdApplication | null {
  const idx = storeApps.findIndex((a) => a.id === appId);
  if (idx < 0) return null;
  const current = storeApps[idx];
  if (!canEditWhiteBirdApplication(current, reqId)) return null;
  const key = reqId.toLowerCase() as 'wb01' | 'wb02' | 'wb03';
  const existingFiles = current.requirements[key].evidenceFiles || [];
  const nextFiles = existingFiles.filter((f) => f.id !== evidenceId);
  const autoSummary =
    current.category === 'TRUYEN_LUA' && reqId === 'WB03'
      ? synthesizeTruyenLuaWb03Summary(nextFiles)
      : undefined;

  const updated: WhiteBirdApplication = {
    ...current,
    updatedAt: new Date().toISOString(),
    requirements: {
      ...current.requirements,
      [key]: {
        ...current.requirements[key],
        evidenceFiles: nextFiles,
        ...(autoSummary !== undefined ? { awardOrRecognitionSummary: autoSummary } : {}),
      },
    },
  };
  const next = [...storeApps];
  next[idx] = updated;
  saveToStorage(next);
  syncAppToBackend(updated);
  return updated;
}

export function updateWhiteBirdEvidenceCategory(
  appId: string,
  reqId: WhiteBirdRequirementId,
  evidenceId: string,
  category: WhiteBirdTruyenLuaEvidenceCategory
): WhiteBirdApplication | null {
  const idx = storeApps.findIndex((a) => a.id === appId);
  if (idx < 0) return null;
  const current = storeApps[idx];
  if (!canEditWhiteBirdApplication(current, reqId)) return null;
  const key = reqId.toLowerCase() as 'wb01' | 'wb02' | 'wb03';
  const existingFiles = current.requirements[key].evidenceFiles || [];
  const updatedFiles = existingFiles.map((f) =>
    f.id === evidenceId ? { ...f, evidenceCategory: category } : f
  );
  const autoSummary =
    current.category === 'TRUYEN_LUA' && reqId === 'WB03'
      ? synthesizeTruyenLuaWb03Summary(updatedFiles)
      : undefined;

  const updated: WhiteBirdApplication = {
    ...current,
    updatedAt: new Date().toISOString(),
    requirements: {
      ...current.requirements,
      [key]: {
        ...current.requirements[key],
        evidenceFiles: updatedFiles,
        ...(autoSummary ? { awardOrRecognitionSummary: autoSummary } : {}),
      },
    },
  };
  const next = [...storeApps];
  next[idx] = updated;
  saveToStorage(next);
  syncAppToBackend(updated);
  return updated;
}

export function updateWhiteBirdEvidenceMetadata(
  appId: string,
  reqId: WhiteBirdRequirementId,
  evidenceId: string,
  patch: Partial<
    Pick<
      WhiteBirdEvidenceItem,
      'documentReference' | 'academicYear' | 'notes' | 'evidenceCategory' | 'customCategoryLabel'
    >
  >
): WhiteBirdApplication | null {
  const idx = storeApps.findIndex((a) => a.id === appId);
  if (idx < 0) return null;
  const current = storeApps[idx];
  if (!canEditWhiteBirdApplication(current, reqId)) return null;
  const key = reqId.toLowerCase() as 'wb01' | 'wb02' | 'wb03';
  const existingFiles = current.requirements[key].evidenceFiles || [];
  const updatedFiles = existingFiles.map((f) =>
    f.id === evidenceId ? { ...f, ...patch } : f
  );
  const autoSummary =
    current.category === 'TRUYEN_LUA' && reqId === 'WB03'
      ? synthesizeTruyenLuaWb03Summary(updatedFiles)
      : undefined;

  const updated: WhiteBirdApplication = {
    ...current,
    updatedAt: new Date().toISOString(),
    requirements: {
      ...current.requirements,
      [key]: {
        ...current.requirements[key],
        evidenceFiles: updatedFiles,
        ...(autoSummary ? { awardOrRecognitionSummary: autoSummary } : {}),
      },
    },
  };
  const next = [...storeApps];
  next[idx] = updated;
  saveToStorage(next);
  syncAppToBackend(updated);
  return updated;
}

/**
 * Đồng bộ thông tin cá nhân từ Hồ sơ cá nhân (StudentProfileDto) vào hồ sơ Giải thưởng Cánh chim trắng.
 * NGUYÊN TẮC BẢO TOÀN DỮ LIỆU & AUDIT SNAPSHOT:
 * 1. Chỉ áp dụng đồng bộ cho hồ sơ đang ở trạng thái bản nháp ('draft').
 * 2. Tuyệt đối KHÔNG tự động thay đổi dữ liệu của hồ sơ đã nộp ('submitted', 'under_review', v.v.)
 *    để bảo toàn snapshot tại thời điểm nộp.
 * 3. Tuyệt đối KHÔNG ghi đè quá trình công tác (officerTerms), thành tích (annualAchievements),
 *    các thông tin ưu tiên tự khai (academicAndPriority) hay tiêu đề báo cáo tùy chỉnh.
 * 4. Không lấy chức vụ hiện tại để thay thế lịch sử chức vụ đã đảm nhiệm.
 */
export function syncApplicationWithProfile(
  appId: string,
  profile?: StudentProfileDto | null
): WhiteBirdApplication | null {
  if (!profile) return null;
  const idx = storeApps.findIndex((a) => a.id === appId);
  if (idx < 0) return null;
  const current = storeApps[idx];

  // Chỉ đồng bộ khi hồ sơ còn là bản nháp
  if (current.status !== 'draft') {
    return current;
  }

  let hasChanges = false;
  const basicUpdates: Partial<WhiteBirdApplication> = {};
  const wb02Updates: Partial<WhiteBirdWB02Declaration> = {};

  // Basic info sync
  if (
    profile.fullName &&
    (!current.nomineeName ||
      current.nomineeName === 'Sinh viên đề cử' ||
      current.category === 'TRUYEN_LUA') &&
    current.nomineeName !== profile.fullName
  ) {
    basicUpdates.nomineeName = profile.fullName;
    hasChanges = true;
  }
  if (profile.studentCode && (!current.studentId || current.studentId !== profile.studentCode)) {
    basicUpdates.studentId = profile.studentCode;
    hasChanges = true;
  }
  if (
    profile.institutionName && profile.institutionName !== current.institutionName &&
    (!current.institutionName || current.institutionName === 'Trường Đại học Bách khoa – ĐHĐN')
  ) {
    basicUpdates.institutionName = profile.institutionName;
    hasChanges = true;
  }
  if (profile.className && (!current.className || current.className !== profile.className)) {
    basicUpdates.className = profile.className;
    hasChanges = true;
  }
  if (profile.phoneNumber && (!current.contactPhone || current.contactPhone !== profile.phoneNumber)) {
    basicUpdates.contactPhone = profile.phoneNumber;
    hasChanges = true;
  }

  // WB02 Truyen Lua fields sync
  if (current.category === 'TRUYEN_LUA') {
    const wb02 = current.requirements.wb02;

    if (profile.dateOfBirth && wb02.nomineeDateOfBirth !== profile.dateOfBirth) {
      wb02Updates.nomineeDateOfBirth = profile.dateOfBirth;
      hasChanges = true;
    }
    const mappedGender = profile.gender === 'Nam' ? 'NAM' : profile.gender === 'Nữ' ? 'NU' : profile.gender;
    if (mappedGender && wb02.nomineeGender !== mappedGender) {
      wb02Updates.nomineeGender = mappedGender;
      hasChanges = true;
    }
    if (profile.ethnicity && wb02.nomineeEthnicity !== profile.ethnicity) {
      wb02Updates.nomineeEthnicity = profile.ethnicity;
      hasChanges = true;
    }
    if (profile.homeProvince && wb02.nomineeHometown !== profile.homeProvince) {
      wb02Updates.nomineeHometown = profile.homeProvince;
      hasChanges = true;
    }
    const yearStudyStr = profile.academicYearNumber ? `Năm thứ ${profile.academicYearNumber}` : '';
    if (yearStudyStr && wb02.nomineeYearOfStudy !== yearStudyStr) {
      wb02Updates.nomineeYearOfStudy = yearStudyStr;
      hasChanges = true;
    }
    if (profile.className && wb02.nomineeClass !== profile.className) {
      wb02Updates.nomineeClass = profile.className;
      hasChanges = true;
    }
    if (profile.phoneNumber && wb02.nomineePhone !== profile.phoneNumber) {
      wb02Updates.nomineePhone = profile.phoneNumber;
      hasChanges = true;
    }
    if (profile.email && wb02.nomineeEmail !== profile.email) {
      wb02Updates.nomineeEmail = profile.email;
      hasChanges = true;
    }
    const currentRole = profile.unionPosition?.trim();
    if (currentRole && wb02.nomineeCurrentRole !== currentRole) {
      wb02Updates.nomineeCurrentRole = currentRole;
      hasChanges = true;
    }
    const mappedPolitical = profile.politicalStatus === 'Đảng viên' ? 'DANG_VIEN' : 'DOAN_VIEN';
    if (profile.politicalStatus && wb02.nomineePoliticalStatus !== mappedPolitical) {
      wb02Updates.nomineePoliticalStatus = mappedPolitical;
      hasChanges = true;
    }
  }

  if (!hasChanges) {
    return current;
  }

  const updated: WhiteBirdApplication = {
    ...current,
    ...basicUpdates,
    updatedAt: new Date().toISOString(),
    requirements: {
      ...current.requirements,
      wb02: {
        ...current.requirements.wb02,
        ...wb02Updates,
      },
    },
  };

  const next = [...storeApps];
  next[idx] = updated;
  saveToStorage(next);
  syncAppToBackend(updated);
  return updated;
}

export function synthesizeTruyenLuaWb03Summary(files?: WhiteBirdEvidenceItem[]): string {
  if (!files || files.length === 0) return '';
  const lines: string[] = [];
  files.forEach((file, index) => {
    const catLabel = file.evidenceCategory
      ? WHITE_BIRD_TRUYEN_LUA_CATEGORY_LABELS[file.evidenceCategory] || file.evidenceCategory
      : 'Tài liệu minh chứng';
    const docRef = file.documentReference?.trim() ? ` — Số hiệu: ${file.documentReference.trim()}` : '';
    const yr = file.academicYear?.trim() ? ` — Năm học: ${file.academicYear.trim()}` : '';
    lines.push(`${index + 1}. [${catLabel}] ${file.name}${docRef}${yr}`);
  });
  return lines.join('\n');
}

export interface WhiteBirdReadinessResult {
  wb01Ready: boolean;
  wb02Ready: boolean;
  wb03Ready: boolean;
  isWb03Optional: boolean;
  wb03HasData: boolean;
  readyCount: number;
  totalRequired: number;
  canSubmit: boolean;
  missingReasons: string[];
}

export function validateWhiteBirdReadiness(app: WhiteBirdApplication): WhiteBirdReadinessResult {
  const missingReasons: string[] = [];
  const { wb01, wb02, wb03 } = app.requirements;

  const isTruyenLua = app.category === 'TRUYEN_LUA';

  const wb01Ready =
    Boolean(wb01.nominatingUnitName.trim()) &&
    Boolean(wb01.endorsementSummary.trim()) &&
    wb01.evidenceFiles.length > 0;
  if (!wb01Ready) {
    missingReasons.push(
      isTruyenLua
        ? 'WB01: Cần kê khai tổ chức/cá nhân đề nghị theo Điều 5 và đính kèm ít nhất 01 tệp văn bản đề nghị xét trao (Khoản 6.2 Điều 6).'
        : 'WB01: Cần kê khai tổ chức/cá nhân đề nghị, nội dung tóm tắt nhận xét và đính kèm ít nhất 01 tệp văn bản đề nghị xét trao (Điều 5, Điều 6).'
    );
  }

  const hasInvalidWb02Url =
    Boolean(wb02.presentationLink?.trim()) && !isValidOptionalHttpUrl(wb02.presentationLink);

  const hasTruyenLuaContent =
    isTruyenLua &&
    ((wb02.officerTerms && wb02.officerTerms.length > 0) ||
      Boolean(wb02.solutionAndExecution?.trim()) ||
      Boolean(wb02.contextAndObjectives?.trim()));

  const wb02HasRequiredContent = isTruyenLua
    ? hasTruyenLuaContent
    : Boolean(wb02.solutionAndExecution.trim()) && Boolean(wb02.impactAndResults.trim());

  const wb02Ready =
    Boolean(wb02.reportTitle.trim()) &&
    wb02HasRequiredContent &&
    wb02.commitmentConfirmed &&
    wb02.evidenceFiles.length > 0 &&
    !hasInvalidWb02Url;
  if (!wb02Ready) {
    if (hasInvalidWb02Url) {
      missingReasons.push(
        'WB02: Liên kết bài trình bày/video demo không đúng định dạng URL (vui lòng nhập URL bắt đầu bằng http:// hoặc https://, hoặc để trống).'
      );
    } else {
      missingReasons.push(
        isTruyenLua
          ? 'WB02: Cần hoàn thiện Báo cáo thành tích cá nhân theo mẫu, kê khai quá trình công tác Đoàn - Hội, xác nhận lời cam kết và đính kèm tệp báo cáo có xác nhận (Khoản 6.2 Điều 6).'
          : 'WB02: Cần hoàn thiện nội dung Báo cáo thuyết minh / Báo cáo thành tích, xác nhận lời cam kết và đính kèm tệp báo cáo (Điều 6).'
      );
    }
  }

  const isWb03Optional = app.category === 'UOM_MAM';
  const hasInvalidWb03Url =
    Boolean(wb03.mediaAndProductLinks?.trim()) && !isValidOptionalHttpUrl(wb03.mediaAndProductLinks);

  const wb03HasData =
    Boolean(wb03.awardOrRecognitionSummary?.trim()) ||
    Boolean(wb03.mediaAndProductLinks?.trim()) ||
    wb03.evidenceFiles.length > 0;

  let wb03Ready = false;
  let totalRequired = 3;
  let readyCount = 0;
  let canSubmit = false;

  if (isWb03Optional) {
    // Khoản 6.1 Điều 6: WB03 là hình ảnh, sản phẩm minh họa (nếu có) -> TÙY CHỌN, không chặn nộp
    totalRequired = 2;
    readyCount = [wb01Ready, wb02Ready].filter(Boolean).length;
    canSubmit = wb01Ready && wb02Ready && !hasInvalidWb03Url;
    wb03Ready = wb03HasData && !hasInvalidWb03Url;
    if (hasInvalidWb03Url) {
      missingReasons.push(
        'WB03: Liên kết tra cứu/minh chứng không đúng định dạng URL (vui lòng nhập URL bắt đầu bằng http:// hoặc https://, hoặc để trống).'
      );
    }
  } else {
    // Khoản 6.2 và 6.3 Điều 6: WB03 là bắt buộc cho Cánh chim truyền lửa & Cánh chim sáng tạo
    totalRequired = 3;
    const hasTruyenLuaEvidenceContent =
      isTruyenLua &&
      (Boolean(wb03.awardOrRecognitionSummary?.trim()) || wb03.evidenceFiles.length > 0);

    wb03Ready =
      (isTruyenLua ? hasTruyenLuaEvidenceContent : Boolean(wb03.awardOrRecognitionSummary?.trim())) &&
      wb03.evidenceFiles.length > 0 &&
      !hasInvalidWb03Url;
    if (!wb03Ready) {
      if (hasInvalidWb03Url) {
        missingReasons.push(
          'WB03: Liên kết tra cứu/minh chứng không đúng định dạng URL (vui lòng nhập URL bắt đầu bằng http:// hoặc https://, hoặc để trống).'
        );
      } else {
        missingReasons.push(
          app.category === 'TRUYEN_LUA'
            ? 'WB03: Cần đính kèm tài liệu minh chứng chức vụ / thành tích tiêu biểu theo Quy chế Giải thưởng 9/1.'
            : 'WB03: Cần kê khai tóm tắt giải thưởng / kết quả áp dụng và đính kèm minh chứng từ cấp Trường trở lên.'
        );
      }
    }
    readyCount = [wb01Ready, wb02Ready, wb03Ready].filter(Boolean).length;
    canSubmit = wb01Ready && wb02Ready && wb03Ready;
  }

  return {
    wb01Ready,
    wb02Ready,
    wb03Ready,
    isWb03Optional,
    wb03HasData,
    readyCount,
    totalRequired,
    canSubmit,
    missingReasons,
  };
}

interface WhiteBirdSubmissionResult {
  success: boolean;
  error?: string;
  application?: WhiteBirdApplication;
}

function prepareWhiteBirdSubmission(current: WhiteBirdApplication): WhiteBirdSubmissionResult {
  if (!canEditWhiteBirdApplication(current)) {
    return { success: false, error: 'Hồ sơ hiện không thể nộp.' };
  }
  const readiness = validateWhiteBirdReadiness(current);
  if (!readiness.canSubmit) {
    const defaultMsg =
      current.category === 'UOM_MAM'
        ? 'Hồ sơ chưa hoàn thiện đủ 2 thành phần bắt buộc (WB01, WB02) theo quy định.'
        : 'Hồ sơ chưa hoàn thiện đủ 3 thành phần theo quy định.';
    return {
      success: false,
      error: readiness.missingReasons[0] || defaultMsg,
    };
  }

  const resolvedWb03Summary =
    current.category === 'TRUYEN_LUA' &&
    canEditWhiteBirdApplication(current, 'WB03') &&
    !current.requirements.wb03.awardOrRecognitionSummary?.trim() &&
    current.requirements.wb03.evidenceFiles.length > 0
      ? synthesizeTruyenLuaWb03Summary(current.requirements.wb03.evidenceFiles)
      : current.requirements.wb03.awardOrRecognitionSummary;

  return {
    success: true,
    application: {
      ...current,
      requirements: {
        ...current.requirements,
        wb03: {
          ...current.requirements.wb03,
          awardOrRecognitionSummary: resolvedWb03Summary,
        },
      },
    },
  };
}

export function submitWhiteBirdApplication(appId: string): WhiteBirdSubmissionResult {
  const current = storeApps.find((app) => app.id === appId);
  if (!current) return { success: false, error: 'Không tìm thấy hồ sơ Giải thưởng 9/1.' };
  const prepared = prepareWhiteBirdSubmission(current);
  if (!prepared.application) return prepared;
  const now = new Date().toISOString();
  const application = { ...prepared.application, submittedAt: current.submittedAt || now, updatedAt: now };

  if (current.status === 'supplement_requested') {
    application.status = 'supplement_returned';
    application.supplementRespondedAt = now;
  } else if (current.schoolReview?.status === 'supplement_requested') {
    application.schoolReview = returnDemoSchoolSupplement(current.schoolReview, now);
  } else {
    const routing = resolveProgramSchoolUnit(current.institutionId);
    if (!routing.resolved || !routing.unit) {
      return { success: false, error: routing.errorMessage || 'Vui lòng chọn trường có đơn vị xét sơ tuyển.' };
    }
    const unit = routing.unit;
    application.status = 'school_review';
    application.schoolReviewUnitId = unit.id;
    application.schoolReviewUnitName = unit.officialName;
    application.schoolReview = createDemoProgramReview(unit.id, current.academicYear, now);
  }
  cacheWhiteBirdApplication(application);
  return { success: true, application };
}

export async function sendWhiteBirdApplication(appId: string): Promise<WhiteBirdSubmissionResult> {
  if (!isBackendMode()) return submitWhiteBirdApplication(appId);
  const current = storeApps.find((app) => app.id === appId);
  if (!current) return { success: false, error: 'Không tìm thấy hồ sơ Giải thưởng 9/1.' };
  const prepared = prepareWhiteBirdSubmission(current);
  if (!prepared.application) return prepared;

  try {
    await persistWhiteBirdApplication(prepared.application);
    const path = `/api/v2/portal/white-bird/applications/${encodeURIComponent(appId)}`;
    const endpoint = current.status === 'supplement_requested'
      ? 'supplement' : current.schoolReview?.status === 'supplement_requested' ? 'school-review' : 'submit';
    const result = await apiRequest<{ success: boolean; data: WhiteBirdApplication }>(`${path}/${endpoint}`, {
      method: 'POST',
      body: endpoint === 'school-review' ? { action: 'resubmit', expectedVersion: current.schoolReview?.version } : {},
    });
    cacheWhiteBirdApplication(result.data);
    return { success: true, application: result.data };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : 'Không thể nộp hồ sơ.' };
  }
}

/**
 * Cán bộ xét duyệt cấp Thành phố chấm từng thành phần WB01, WB02, WB03
 */
export function reviewWhiteBirdRequirement(
  appId: string,
  reqId: WhiteBirdRequirementId,
  judgment: WhiteBirdRequirementJudgment,
  reviewerNote: string,
  officerName: string
): WhiteBirdApplication | null {
  const idx = storeApps.findIndex((a) => a.id === appId);
  if (idx < 0) return null;
  const current = storeApps[idx];
  if (!isWhiteBirdCityEligible(current)) return null;
  const now = new Date().toISOString();

  const judgmentField =
    reqId === 'WB01'
      ? 'wb01Judgment'
      : reqId === 'WB02'
      ? 'wb02Judgment'
      : 'wb03Judgment';
  const noteField =
    reqId === 'WB01'
      ? 'wb01ReviewerNote'
      : reqId === 'WB02'
      ? 'wb02ReviewerNote'
      : 'wb03ReviewerNote';

  const nextStatus =
    current.status === 'submitted' || current.status === 'supplement_returned'
      ? 'under_review'
      : current.status;

  const updated: WhiteBirdApplication = {
    ...current,
    [judgmentField]: judgment,
    [noteField]: reviewerNote,
    reviewedByOfficerName: officerName,
    reviewedAt: now,
    status: nextStatus,
    updatedAt: now,
  };

  const next = [...storeApps];
  next[idx] = updated;
  saveToStorage(next);
  syncAppToBackend(updated);
  return updated;
}

/**
 * Cán bộ / Quản lý cấp Thành phố yêu cầu sinh viên bổ sung hồ sơ Giải thưởng 9/1
 */
export function requestWhiteBirdSupplementFromUdn(
  appId: string,
  supplementNote: string,
  officerName: string
): WhiteBirdApplication | null {
  const idx = storeApps.findIndex((a) => a.id === appId);
  if (idx < 0) return null;
  const current = storeApps[idx];
  if (!isWhiteBirdCityEligible(current)) return null;
  const now = new Date().toISOString();

  const updated: WhiteBirdApplication = {
    ...current,
    status: 'supplement_requested',
    supplementRequestNote: supplementNote.trim(),
    supplementRequestedAt: now,
    reviewedByOfficerName: officerName,
    updatedAt: now,
  };

  const next = [...storeApps];
  next[idx] = updated;
  saveToStorage(next);
  syncAppToBackend(updated);
  return updated;
}

/**
 * Cán bộ / Quản lý cấp Thành phố hoàn tất thẩm định và trình Hội đồng xét duyệt Giải thưởng 9/1
 */
export function completeWhiteBirdOfficerReviewForCommittee(
  appId: string,
  summaryNote: string,
  officerName: string
): WhiteBirdApplication | null {
  const idx = storeApps.findIndex((a) => a.id === appId);
  if (idx < 0) return null;
  const current = storeApps[idx];
  if (!isWhiteBirdCityEligible(current)) return null;
  const now = new Date().toISOString();

  const updated: WhiteBirdApplication = {
    ...current,
    status: 'awaiting_committee',
    wb01Judgment: current.wb01Judgment === 'not_reviewed' ? 'approved' : current.wb01Judgment,
    wb02Judgment: current.wb02Judgment === 'not_reviewed' ? 'approved' : current.wb02Judgment,
    wb03Judgment: current.wb03Judgment === 'not_reviewed' ? 'approved' : current.wb03Judgment,
    councilNote: summaryNote.trim() || current.councilNote,
    reviewedByOfficerName: officerName,
    reviewedAt: now,
    committeeSubmittedAt: now,
    updatedAt: now,
  };

  const next = [...storeApps];
  next[idx] = updated;
  saveToStorage(next);
  syncAppToBackend(updated);
  return updated;
}

/**
 * Hội đồng xét duyệt cấp Thành phố ra quyết định Công nhận / Không công nhận Giải thưởng 9/1
 */
export function recordWhiteBirdCommitteeDecision(
  appId: string,
  outcome: 'recognized' | 'not_recognized',
  decisionNumber: string,
  councilNote: string,
  decidedByName: string
): WhiteBirdApplication | null {
  const idx = storeApps.findIndex((a) => a.id === appId);
  if (idx < 0) return null;
  const current = storeApps[idx];
  if (!isWhiteBirdCityEligible(current)) return null;
  const now = new Date().toISOString();

  const updated: WhiteBirdApplication = {
    ...current,
    status: outcome,
    decisionNumber:
      decisionNumber.trim() || (outcome === 'recognized' ? '09/QĐ-HSVTP' : ''),
    decisionDate: now,
    councilNote: councilNote.trim(),
    decidedByName,
    updatedAt: now,
  };

  const next = [...storeApps];
  next[idx] = updated;
  saveToStorage(next);
  syncAppToBackend(updated);
  return updated;
}
