import { inferEducationLevelFromSchool } from '../copilot/criteriaEvaluation.service';
import type { OcrEvidenceExtraction } from '../copilot/openaiOcr.service';
import type { AiInput } from './types';

type Facts = Pick<OcrEvidenceExtraction, 'isReadable' | 'hasRedStampOrSignature' | 'matchWithDeclaration' |
  'extractedStudentCode' | 'extractedStudentName' | 'extractedValue'> & { numericMetric: number | null; discrepancyNote: string | null };

type Advice = { summary: string; needsCheck: boolean; numericMetric?: number };
const check = (summary: string): Advice => ({ summary, needsCheck: true });
const normalize = (value?: string) => value?.normalize('NFC').trim().replace(/\s+/g, ' ').toUpperCase();

function identityMatches(input: AiInput, facts: Facts) {
  const isIndividual = !input.criterionCode.startsWith('TT') && !input.criterionCode.startsWith('WB');
  const code = normalize(input.studentCode);
  const name = normalize(input.studentFullName);
  if (isIndividual || (input.category === 'TRUYEN_LUA' && code)) {
    if (!code || code !== normalize(facts.extractedStudentCode)) return false;
    return !name || !facts.extractedStudentName || name === normalize(facts.extractedStudentName);
  }
  return Boolean(name && name === normalize(facts.extractedStudentName));
}

// Use the explicit scale printed on the annual result, never infer it from the score
// or supply a missing score/scale from the declaration.
function gpa(input: AiInput, facts: Facts): Advice {
  const score = /^GPA (?:cả năm|năm học) (\d{1,2}(?:[.,]\d{1,3})?)\s*\/\s*(4|10)(?:[.,]0+)?$/i.exec(facts.extractedValue);
  if (!score || !input.schoolName?.trim()) return check('Cần đối chiếu GPA cả năm, thang điểm và hệ đào tạo.');
  const value = Number(score[1].replace(',', '.')), scale = Number(score[2]);
  if (value > scale || (facts.numericMetric !== null && facts.numericMetric !== value)) {
    return check('Số liệu GPA trên minh chứng chưa nhất quán.');
  }
  const declaration = [input.declaredValue, input.declaredDetail].join(' ').trim();
  const declared = /^(?:GPA\s*:?\s*)?(\d{1,2}(?:[.,]\d{1,3})?)$/i.exec(input.declaredValue?.trim() ?? '');
  if (declared && Number(declared[1].replace(',', '.')) !== value) return check('Số điểm GPA không khớp kê khai.');
  for (const pair of declaration.matchAll(/(?<![\d/])(\d{1,2}(?:[.,]\d{1,3})?)\s*\/\s*(4|10)(?:[.,]0+)?(?![\d.,])/g)) {
    if (Number(pair[1].replace(',', '.')) !== value || Number(pair[2]) !== scale) {
      return check('Cần đối chiếu GPA trên minh chứng với số liệu kê khai.');
    }
  }
  const college = inferEducationLevelFromSchool(input.schoolName) === 'Cao đẳng';
  const min = scale === 4 ? (college ? 3.0 : 3.2) : (college ? 7.5 : 8);
  return { summary: `GPA năm học ${value}/${scale}, ngưỡng ${min}/${scale}.`, numericMetric: value, needsCheck: value < min };
}

function members(input: AiInput, facts: Facts): Advice {
  const recognition = input.criterionCode === 'TT03';
  const count = /^(Đạt SV5T|Tham gia) (\d{1,7})\s*\/\s*(\d{1,7})$/i.exec(facts.extractedValue);
  const declared = /^(Đạt SV5T|Tham gia) (\d{1,7}) · Tổng số (\d{1,7})(?: · |$)/i.exec(input.declaredValue ?? '');
  const label = recognition ? 'Đạt SV5T' : 'Tham gia';
  if (!count || !declared || normalize(count[1]) !== normalize(label) || normalize(declared[1]) !== normalize(label)) {
    return check('Cần đối chiếu số thành viên và tổng số của tập thể.');
  }
  const n = Number(count[2]), total = Number(count[3]);
  if (!total || n > total || n !== Number(declared[2]) || total !== Number(declared[3]) ||
      (facts.numericMetric !== null && facts.numericMetric !== n)) {
    return check('Cần kiểm tra lại số lượng thành viên trên minh chứng và kê khai.');
  }
  const needsCheck = recognition ? n * 5 < total : n !== total;
  return { summary: `${label} ${n}/${total} thành viên, ngưỡng ${recognition ? 20 : 100}%.`, needsCheck };
}

function monthIndex(raw: string) {
  const m = /^(?:(\d{1,2})[-/.](\d{4})|(\d{4})[-/.](\d{1,2}))$/.exec(raw.trim());
  if (!m) return NaN;
  const month = Number(m[1] ?? m[4]), year = Number(m[2] ?? m[3]);
  return month >= 1 && month <= 12 && year >= 1990 ? year * 12 + month - 1 : NaN;
}

// A matching total is insufficient. Each closed term must agree on role, unit type
// and both months. Count overlapping months once, regardless of declaration order.
function serviceMonths(input: AiInput, facts: Facts): Advice {
  const unknown = check('Cần xác minh chức vụ và đủ 24 tháng công tác từ minh chứng.');
  const mismatch = check('Cần đối chiếu chức vụ, loại đơn vị và các mốc nhiệm kỳ với kê khai.');
  const terms = input.officerTerms;
  if (!terms?.length || terms.some(t => t.isCurrent)) return mismatch;
  const declared = new Set(terms.map(t => [
    normalize(t.position), t.unitType, monthIndex(t.startMonthYear), monthIndex(t.endMonthYear),
  ].join('|')));
  if (declared.size !== terms.length) return mismatch;
  const covered = new Set<number>();
  const now = new Date(Date.now() + 7 * 60 * 60 * 1000);
  const currentMonth = now.getUTCFullYear() * 12 + now.getUTCMonth();
  for (const part of facts.extractedValue.split(';')) {
    const term = /^(Chi hội trưởng|Bí thư Chi đoàn \(chưa có cơ sở Hội\)) (\d{2}\/\d{4})\s*[-–]\s*(\d{2}\/\d{4})$/i.exec(part.trim());
    if (!term) return unknown;
    const from = monthIndex(term[2]), to = monthIndex(term[3]);
    if (!Number.isFinite(from) || !Number.isFinite(to) || from > to || to > currentMonth) return unknown;
    const [position, type] = term[1].includes('(')
      ? ['Bí thư Chi đoàn', 'WITHOUT_HOI'] : ['Chi hội trưởng', 'WITH_HOI'];
    if (!declared.delete([normalize(position), type, from, to].join('|'))) return mismatch;
    for (let month = from; month <= to; month++) covered.add(month);
  }
  if (declared.size) return mismatch;
  if (facts.numericMetric !== null && facts.numericMetric !== covered.size) return unknown;
  return {
    summary: `Minh chứng ghi nhận ${covered.size} tháng công tác không trùng, ngưỡng 24 tháng.`,
    needsCheck: covered.size < 24,
  };
}

function conflictsWithDeclaration(input: AiInput, value: number, conduct: boolean) {
  const numberOnly = /^(\d{1,3}(?:[.,]\d{1,2})?)$/g;
  const labeled = conduct ? /(?:đrl|điểm rèn luyện)\s*[:=]?\s*(\d{1,3}(?:[.,]\d{1,2})?)(?!\d)/gi
    : /số ngày(?: tích lũy)?\s*[:=]?\s*(\d{1,3}(?:[.,]\d{1,2})?)(?!\d)/gi;
  const withUnit = conduct ? /(?<![\d.,/])(\d{1,3}(?:[.,]\d{1,2})?)\s*(?:\/\s*100(?!\d)|điểm)/gi
    : /(?<![\d.,/])(\d{1,3}(?:[.,]\d{1,2})?)\s*ngày/gi;
  for (const text of [input.declaredValue, input.declaredDetail]) {
    if (!text) continue;
    for (const pattern of [numberOnly, labeled, withUnit]) {
      for (const match of text.trim().matchAll(pattern)) {
        if (Number(match[1].replace(',', '.')) !== value) return true;
      }
    }
  }
  return false;
}

function scoreOrDays(input: AiInput, facts: Facts, conduct: boolean): Advice {
  const metric = conduct ? /^ĐRL năm học (\d{1,3})\/100$/i : /^Tình nguyện (\d{1,3}) ngày$/i;
  const value = Number(metric.exec(facts.extractedValue)?.[1]);
  if (!Number.isInteger(value) || value > (conduct ? 100 : 365) ||
      (facts.numericMetric !== null && facts.numericMetric !== value)) return check('Cần kiểm tra số liệu trên minh chứng.');
  if (conflictsWithDeclaration(input, value, conduct)) {
    return check(conduct ? 'Điểm rèn luyện khác số đã kê khai.' : 'Số ngày tình nguyện khác số đã kê khai.');
  }
  return {
    summary: conduct ? `Điểm rèn luyện ${value}/100, ngưỡng 80/100.` : `Minh chứng ghi nhận ${value} ngày tình nguyện.`,
    numericMetric: value, needsCheck: value < (conduct ? 80 : 5),
  };
}

export function evidenceRule(input: AiInput) {
  const { criterionCode, requirementId } = input;
  if (criterionCode === 'TT02' || criterionCode === 'TT03') return criterionCode;
  if (criterionCode === 'WB02' && input.category === 'TRUYEN_LUA') return 'SERVICE';
  if (criterionCode === 'ACADEMIC' && (!requirementId || requirementId === 'academic-gpa' ||
      /gpa|điểm trung bình|bảng điểm/i.test(input.requirementTitle ?? ''))) return 'GPA';
  if (criterionCode === 'ETHICS' && requirementId === 'ethics-score') return 'CONDUCT';
  if (criterionCode === 'VOLUNTEER' && requirementId === 'volunteer-activities') return 'DAYS';
  return 'OTHER';
}

export function adviseOnFile(input: AiInput, facts: Facts): Advice {
  if (!facts.isReadable || facts.discrepancyNote || facts.hasRedStampOrSignature !== 'verified' || facts.matchWithDeclaration !== 'matched') {
    return check('Cần kiểm tra nội dung và xác nhận trên minh chứng.');
  }
  if (!identityMatches(input, facts)) return check('Cần đối chiếu tên hoặc mã số trên minh chứng với hồ sơ.');
  switch (evidenceRule(input)) {
    case 'TT02':
    case 'TT03': return members(input, facts);
    case 'SERVICE': return serviceMonths(input, facts);
    case 'GPA': return gpa(input, facts);
    case 'CONDUCT': return scoreOrDays(input, facts, true);
    case 'DAYS': return scoreOrDays(input, facts, false);
    case 'OTHER': return check('Đã đối chiếu thông tin định danh. Cán bộ cần kiểm tra nội dung kê khai trên tệp.');
  }
}
