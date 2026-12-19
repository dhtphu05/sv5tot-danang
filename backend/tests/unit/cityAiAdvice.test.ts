import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeCityAiFile } from '../../src/modules/cityAi/analyze';
import type { AiInput } from '../../src/modules/cityAi/types';

const input: AiInput = {
  evidenceId: 'public-id', fingerprint: 'version', mimeType: 'image/png',
  fileName: 'sensitive-filename.png', fileBase64: 'iVBORw0KGgo=', criterionCode: 'ACADEMIC',
  requirementId: 'academic-gpa', studentCode: 'SV-0001', studentFullName: 'Sinh Viên A',
  schoolName: 'Trường Đại học A',
};
const facts = {
  isReadable: true, documentType: 'Bảng điểm', extractedStudentCode: 'SV-0001', extractedStudentName: 'Sinh Viên A',
  numericMetric: null, issuingAuthority: 'Trường Đại học A', issueDate: '2026', hasRedStampOrSignature: 'verified',
  matchWithDeclaration: 'matched', discrepancyNote: null,
};

async function review(extractedValue: string, change: Partial<AiInput> = {}, evidence: Record<string, unknown> = {}) {
  return analyzeCityAiFile({ ...input, ...change }, {
    apiKey: 'mock-only', fetchImpl: async () => Response.json({
      choices: [{ message: { content: JSON.stringify({ ...facts, extractedValue, ...evidence }) } }],
    }),
  });
}

const warn = 'insufficient_evidence';
const match = 'preliminary_meets';

describe('City AI local comparison of a single document', () => {
  it('keeps profile, file name, declarations and provider free text out of prompts and persisted results', async () => {
    const contact = 'private@example.invalid';
    let sent = '';
    const result = await analyzeCityAiFile({
      ...input, criterionName: contact, requirementTitle: contact, declaredDetail: contact, declaredValue: contact,
    }, {
      apiKey: 'mock-only', fetchImpl: async (_url, init) => {
        sent = String(init?.body);
        return Response.json({ choices: [{ message: { content: JSON.stringify({
          ...facts, extractedValue: 'GPA năm học 3.5/4 ' + contact, discrepancyNote: contact,
          documentType: contact, issuingAuthority: contact, issueDate: contact,
        }) } }] });
      },
    });
    for (const value of [contact, input.fileName, input.studentCode!, input.studentFullName!, input.schoolName!]) {
      assert.equal(sent.includes(value), false);
      assert.equal(JSON.stringify(result).includes(value), false);
    }
    assert.equal(result.preliminaryStatus, warn);
  });

  it('requires an explicit annual GPA and scale, tests both education levels without inferring scale from a low score', async () => {
    for (const [schoolName, min4, min10] of [
      ['Trường Đại học A', 3.2, 8], ['Cao đẳng B', 3, 7.5],
    ] as const) {
      for (const [scale, min] of [[4, min4], [10, min10]] as const) {
        const score = 'GPA năm học ' + String(min).replace('.', ',') + '/' + scale;
        assert.equal((await review(score, { schoolName }, { numericMetric: min })).preliminaryStatus, match);
        const below = 'GPA năm học ' + (min - 0.1).toFixed(1) + '/' + scale;
        assert.equal((await review(below, { schoolName })).preliminaryStatus, warn);
      }
    }
    for (const value of ['3.7', 'GPA năm học 3.5/10', 'GPA năm học 4.1/4', 'GPA năm học 8.2/100',
      'GPA tích lũy 3.8/4', 'GPA học kỳ 3.8/4', 'GPA năm học 3.5/4 và 7.3/10', 'Điểm chưa rõ']) {
      assert.equal((await review(value, { declaredValue: 'GPA 3.8/4' }, { numericMetric: 3.8 })).preliminaryStatus, warn);
    }
    assert.equal((await review('GPA năm học 3.5/10', {}, { numericMetric: 3.5 })).preliminaryStatus, warn);
    for (const declaredValue of ['GPA 3.8/4', '3,8', 'GPA 3.8']) {
      assert.equal((await review('GPA năm học 3.5/4', { declaredValue })).preliminaryStatus, warn);
    }
    assert.equal((await review('GPA năm học 3.5/4', {}, { discrepancyNote: 'Mã sinh viên không rõ' })).preliminaryStatus, warn);
    assert.equal((await review('GPA năm học 3.5/4', {}, { numericMetric: 3.9 })).preliminaryStatus, warn);
    assert.equal((await review('GPA năm học 3.5/4', { schoolName: undefined })).preliminaryStatus, warn);
  });

  it('does not trust a positive provider verdict without verifiable identity', async () => {
    for (const diff of [{ extractedStudentCode: '' }, { extractedStudentCode: 'SV-9999' }, { extractedStudentName: 'Sinh Viên B' }]) {
      const result = await review('GPA năm học 3.5/4', {}, diff);
      assert.equal(result.preliminaryStatus, warn);
      assert.notEqual(result.ocr.matchWithDeclaration, 'matched');
    }
    assert.equal((await review('GPA năm học 3.5/4', { studentCode: undefined })).preliminaryStatus, warn);
  });

  it('uses exact confirmed member counts for TT03 and checks both sides against the declaration', async () => {
    const tt = { criterionCode: 'TT03', studentCode: undefined, studentFullName: 'Tập thể X' };
    const verify = async (value: string, declaredValue: string) =>
      (await review(value, { ...tt, declaredValue }, { extractedStudentName: 'Tập thể X', extractedStudentCode: '' })).preliminaryStatus;
    assert.equal(await verify('Đạt SV5T 8/40', 'Đạt SV5T 8 · Tổng số 40 · 2025-2026'), match);
    assert.equal(await verify('Đạt SV5T 8/42', 'Đạt SV5T 8 · Tổng số 42'), warn);
    assert.equal(await verify('Đạt SV5T 9/42', 'Đạt SV5T 9 · Tổng số 42'), match);
    for (const value of ['Đạt SV5T 8/40', 'Đạt SV5T 9/43', 'Đạt SV5T 9/0', 'Đạt SV5T 43/42', '20%', '9', '9/42']) {
      assert.equal(await verify(value, 'Đạt SV5T 9 · Tổng số 42'), warn);
    }
  });

  it('does not substitute a day count, score or attendance from an unrelated field', async () => {
    const volunteer = { criterionCode: 'VOLUNTEER', requirementId: 'volunteer-activities' };
    const ethics = { criterionCode: 'ETHICS', requirementId: 'ethics-score' };
    const tt = { criterionCode: 'TT02', declaredValue: 'Tham gia 20 · Tổng số 20' };
    assert.equal((await review('Tham gia 20/20', tt)).preliminaryStatus, match);
    assert.equal((await review('Tham gia 19/20', { ...tt, declaredValue: 'Tham gia 19 · Tổng số 20' })).preliminaryStatus, warn);
    assert.equal((await review('ĐRL năm học 80/100', ethics)).preliminaryStatus, match);
    assert.equal((await review('ĐRL năm học 79/100', ethics)).preliminaryStatus, warn);
    assert.equal((await review('Tình nguyện 5 ngày', volunteer)).preliminaryStatus, match);
    assert.equal((await review('Tình nguyện 3 ngày', volunteer)).ocr.numericMetric, 3);
    assert.equal((await review('5', volunteer, { numericMetric: 5 })).ocr.numericMetric, undefined);
    assert.equal((await review('Tình nguyện 3 ngày', volunteer, { numericMetric: 4 })).ocr.numericMetric, undefined);
    assert.equal((await review('ĐRL năm học 85/100', { ...ethics, requirementId: 'ethics-law' })).preliminaryStatus, warn);
  });

  it('flags a conflict in an explicit conduct score or day count, even if the document itself clears the threshold', async () => {
    const conduct = { criterionCode: 'ETHICS', requirementId: 'ethics-score' };
    const days = { criterionCode: 'VOLUNTEER', requirementId: 'volunteer-activities' };
    const score = 'ĐRL năm học 80/100';
    const activity = 'Tình nguyện 5 ngày';
    for (const declaration of ['90/100', '90', 'ĐRL: 90 điểm', 'Điểm rèn luyện 90 / 100', '80/100 hoặc 90/100']) {
      const result = await review(score, { ...conduct, declaredValue: declaration });
      assert.equal(result.preliminaryStatus, warn, declaration);
      assert.equal(result.ocr.numericMetric, undefined);
    }
    for (const declaration of ['7 ngày', 'Tổng số ngày: 07', '7', 'tham gia 7,5 ngày', '5 ngày và 7 ngày']) {
      const result = await review(activity, { ...days, declaredDetail: declaration });
      assert.equal(result.preliminaryStatus, warn, declaration);
      assert.equal(result.ocr.numericMetric, undefined);
    }
    assert.equal((await review(activity, { ...days, declaredValue: 'Hỗ trợ 7 ngày' })).preliminaryStatus, warn);
    assert.equal((await review(score, { ...conduct, declaredDetail: 'ĐRL: 90' })).preliminaryStatus, warn);
    assert.equal((await review(activity, { ...days, declaredValue: 'Mùa hè xanh 2026', declaredDetail: '05 ngày · Đoàn Trường' })).preliminaryStatus, match);
    assert.equal((await review(score, { ...conduct, declaredValue: '80 / 100 điểm', declaredDetail: 'Năm học 2025–2026' })).preliminaryStatus, match);
  });

  const role = { position: 'Chi hội trưởng', unitType: 'WITH_HOI', startMonthYear: '09/2022', endMonthYear: '08/2024', isCurrent: false };
  const wb = { criterionCode: 'WB02', category: 'TRUYEN_LUA', officerTerms: [role] };
  const term = 'Chi hội trưởng 09/2022-08/2024';

  it('keeps declared officer positions and dates out of provider metadata and stored OCR summaries', async () => {
    let body = '';
    const result = await analyzeCityAiFile({ ...input, ...wb }, {
      apiKey: 'mock-only', fetchImpl: async (_url, init) => {
        body = String(init?.body);
        return Response.json({ choices: [{ message: { content: JSON.stringify({ ...facts, extractedValue: term }) } }] });
      },
    });
    assert.equal(result.preliminaryStatus, match);
    for (const value of [role.position, role.startMonthYear, role.endMonthYear, role.unitType]) {
      assert.equal(body.includes(value), false);
      assert.equal(JSON.stringify(result).includes(value), false);
    }
  });

  it('checks each declared term and unit type locally, not just the aggregate months', async () => {
    assert.equal((await review(term, { ...wb, officerTerms: [{ ...role, startMonthYear: '2022-09', endMonthYear: '2024-08' }] })).preliminaryStatus, match);
    for (const change of [
      { startMonthYear: '08/2022' }, { endMonthYear: '09/2024' },
      { startMonthYear: '09/2021', endMonthYear: '08/2023' }, { startMonthYear: '' },
      { endMonthYear: 'Hiện nay', isCurrent: true }, { isCurrent: true }, { position: 'Phó Bí thư' },
      { unitType: 'WITHOUT_HOI' }, { unitType: '' },
    ]) {
      assert.equal((await review(term, { ...wb, officerTerms: [{ ...role, ...change }] })).preliminaryStatus, warn);
    }
    assert.equal((await review(term, { ...wb, officerTerms: [] })).preliminaryStatus, warn);
    assert.equal((await review(term, { ...wb, officerTerms: undefined })).preliminaryStatus, warn);
    assert.equal((await review(term, { ...wb, officerTerms: [role, { ...role, startMonthYear: '09/2021' }] })).preliminaryStatus, warn);
  });

  it('requires explicit qualifying roles and at least 24 distinct covered months for Truyền lửa, regardless of self-report', async () => {
    assert.equal((await review(term, wb)).preliminaryStatus, match);
    for (const value of ['24 tháng', 'Phó Bí thư Chi đoàn 09/2022-08/2024', 'Chi hội trưởng 09/2022-07/2024',
      'Bí thư Chi đoàn 09/2022-08/2024', 'Chi hội trưởng 13/2022-12/2025', 'Chi hội trưởng 09/2040-08/2042']) {
      assert.equal((await review(value, wb)).preliminaryStatus, warn);
    }
    assert.equal((await review('24 tháng', wb, { numericMetric: 24 })).preliminaryStatus, warn);
    const first = { ...role, endMonthYear: '08/2023' }, second = { ...role, startMonthYear: '09/2023' };
    const paired = 'Chi hội trưởng 09/2022-08/2023; Chi hội trưởng 09/2023-08/2024';
    assert.equal((await review(paired, { ...wb, officerTerms: [second, first] })).preliminaryStatus, match);
    const overlapping = 'Chi hội trưởng 09/2022-08/2023; Chi hội trưởng 01/2023-12/2023';
    const shorter = { ...role, startMonthYear: '01/2023', endMonthYear: '12/2023' };
    assert.equal((await review(overlapping, { ...wb, officerTerms: [first, shorter] })).preliminaryStatus, warn);
    const secretary = { ...role, position: 'Bí thư Chi đoàn', unitType: 'WITHOUT_HOI' };
    const confirmed = 'Bí thư Chi đoàn (chưa có cơ sở Hội) 09/2022-08/2024';
    assert.equal((await review(confirmed, { ...wb, officerTerms: [secretary] })).preliminaryStatus, match);
    assert.equal((await review(confirmed, wb)).preliminaryStatus, warn);
    assert.doesNotMatch((await review('Báo cáo mô hình', { ...wb, category: 'UOM_MAM' })).summary, /24 tháng/);
  });
});
