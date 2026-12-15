/**
 * 5TOT ĐHĐN — AI-UX4 Preliminary Review Intelligence & Trustworthy Companion Test Suite
 * Validates deterministic aggregation, 3-way status distinction, reviewer dispute workflow,
 * policy season handling, and the 8 deterministic demo scenarios.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateCriterionPreliminaryAssessment,
  evaluateApplicationPreliminaryVerdict,
  PRELIMINARY_VERDICT_META,
} from '../features/ai-review-copilot/copilotAggregation';
import {
  AI_DEMO_SCENARIOS,
  getAiDemoScenario,
} from '../features/ai-review-copilot/demoCopilotFixtures';
import { INITIAL_STUDENT_APPLICATION } from '../demo/fixtures/initialStudentApplication';
import { AiFinding, ReviewerAiFeedback } from '../features/ai-review-copilot/copilotTypes';
import { composeVirtualAiReviewReport } from '../features/ai-review-copilot/reportComposer';
import { deriveRowAiPreliminarySummary } from '../widgets/staff-backoffice/staffTableColumns';
import { evaluateCriterionAssessment } from '../staff/reviewSelectors';
import { getScopeKey } from '../staff/reviewSelectors';
import { projectIndividualCityQueueRow } from '../../backend/src/modules/domainPortal/domainPortal.individual.cityQueue';
import type { StaffApplicationRecord } from '../staff/types';

describe('5TOT ĐHĐN — AI-UX4 Preliminary Review Intelligence Suite', () => {
  // Test 1: PRELIMINARY_VERDICT_META linguistic and visual compliance
  it('1. PRELIMINARY_VERDICT_META defines all official statuses with institutional Vietnamese labels', () => {
    assert.equal(PRELIMINARY_VERDICT_META.preliminary_meets.label, 'AI sơ bộ: Có cơ sở ĐẠT');
    assert.equal(PRELIMINARY_VERDICT_META.preliminary_not_meets.label, 'AI sơ bộ: Có cơ sở CHƯA ĐẠT');
    assert.equal(PRELIMINARY_VERDICT_META.insufficient_evidence.label, 'AI sơ bộ: CHƯA ĐỦ CĂN CỨ');
    assert.equal(PRELIMINARY_VERDICT_META.stale.label, 'Kết quả AI cần cập nhật do hồ sơ hoặc minh chứng đã thay đổi.');
    assert.equal(PRELIMINARY_VERDICT_META.unavailable.label, 'AI hiện chưa khả dụng.');
    assert.equal(PRELIMINARY_VERDICT_META.not_analyzed.label, 'AI chưa phân tích hồ sơ.');
  });

  // Test 2: Evaluate criterion with no discrepancies -> preliminary_meets
  it('2. Evaluates criterion with complete consistent evidence as preliminary_meets', () => {
    const assessment = evaluateCriterionPreliminaryAssessment(
      'ethics',
      INITIAL_STUDENT_APPLICATION,
      [],
      '2025–2026',
      {}
    );

    assert.equal(assessment.verdict, 'preliminary_meets');
    assert.equal(assessment.criterionId, 'ethics');
    assert.equal(assessment.isDisputed, false);
    assert.match(assessment.headline, /khớp với minh chứng/);
  });

  // Test 3: Criterion with missing evidence -> insufficient_evidence
  it('3. Evaluates criterion with missing evidence as insufficient_evidence, NOT preliminary_not_meets', () => {
    const missingEvidenceFinding: AiFinding = {
      id: 'finding-acad-missing-hk2',
      criterionId: 'academic',
      criterionNumber: 2,
      criterionName: 'Học tập tốt',
      requirementId: 'academic-gpa',
      requirementTitle: 'Điểm rèn luyện / Học tập',
      headline: 'Chỉ có bảng điểm HK1, thiếu điểm cả năm học',
      studentDeclaredValue: 'Cả năm: 3.65/4.0',
      aiExtractedValue: 'Chỉ tìm thấy bảng điểm HK1 (3.60)',
      evidenceProvenance: { fileName: 'bang_diem_hk1.pdf' },
      applicableRegulation: 'Điều 6, Khoản 1 Quy chế 2025–2026',
      observationDetail: 'Văn bản nộp chưa có điểm kết thúc năm học 2025–2026.',
      severity: 'missing_evidence',
      suggestedAction: 'inspect',
    };

    const assessment = evaluateCriterionPreliminaryAssessment(
      'academic',
      INITIAL_STUDENT_APPLICATION,
      [missingEvidenceFinding],
      '2025–2026',
      {}
    );

    assert.equal(assessment.verdict, 'insufficient_evidence');
    assert.equal(assessment.unresolvedIssuesCount, 1);
    assert.equal(assessment.severityBreakdown?.missingEvidenceCount, 1);
  });

  // Test 4: Criterion with irreconcilable discrepancy -> preliminary_not_meets
  it('4. Evaluates criterion with mandatory requirement shortfall as preliminary_not_meets', () => {
    const discrepancyFinding: AiFinding = {
      id: 'finding-ethics-drl-low',
      criterionId: 'ethics',
      criterionNumber: 1,
      criterionName: 'Đạo đức tốt',
      requirementId: 'ethics-score',
      requirementTitle: 'Điểm rèn luyện',
      headline: 'Điểm rèn luyện năm học đạt 74/100 điểm, dưới ngưỡng quy chuẩn (>= 80)',
      studentDeclaredValue: '85/100',
      aiExtractedValue: '74/100',
      evidenceProvenance: { fileName: 'bang_diem_drl.pdf' },
      applicableRegulation: 'Điều 5, Khoản 1 Quy chế 2025–2026',
      observationDetail: 'Quy chế yêu cầu ĐRL tối thiểu 80 điểm để đạt tiêu chí Đạo đức tốt.',
      severity: 'discrepancy',
      suggestedAction: 'inspect',
    };

    const assessment = evaluateCriterionPreliminaryAssessment(
      'ethics',
      INITIAL_STUDENT_APPLICATION,
      [discrepancyFinding],
      '2025–2026',
      {}
    );

    assert.equal(assessment.verdict, 'preliminary_not_meets');
    assert.equal(assessment.severityBreakdown?.discrepancyCount, 1);
  });

  // Test 5: Reviewer dispute / feedback workflow removes negative penalty
  it('5. Reviewer dispute / feedback nullifies negative preliminary finding without altering application', () => {
    const finding: AiFinding = {
      id: 'finding-vol-dispute-test',
      criterionId: 'volunteer',
      criterionNumber: 4,
      criterionName: 'Tình nguyện tốt',
      requirementId: 'volunteer-activities',
      requirementTitle: 'Hoạt động tình nguyện',
      headline: 'Chênh lệch số ngày tình nguyện 4 vs 5 ngày',
      studentDeclaredValue: '5 ngày',
      aiExtractedValue: '4 ngày',
      evidenceProvenance: { fileName: 'giay_chung_nhan.pdf' },
      applicableRegulation: 'Điều 8, Khoản 1 Quy chế 2025–2026',
      observationDetail: 'Giấy chứng nhận ghi 4 ngày.',
      severity: 'discrepancy',
      suggestedAction: 'inspect',
    };

    // Before dispute
    const beforeAssessment = evaluateCriterionPreliminaryAssessment(
      'volunteer',
      INITIAL_STUDENT_APPLICATION,
      [finding],
      '2025–2026',
      {}
    );
    assert.equal(beforeAssessment.verdict, 'insufficient_evidence');

    // Reviewer submits dispute feedback
    const reviewerFeedbacks: Record<string, ReviewerAiFeedback> = {
      'finding-vol-dispute-test': {
        id: 'fb-1',
        findingId: 'finding-vol-dispute-test',
        category: 'ai_wrong_fact',
        categoryLabel: 'AI đọc sai thông tin',
        comment: 'Văn bản có phụ lục trang 2 xác nhận thêm 1 ngày tổng kết.',
        createdAt: 'Vừa xong',
      },
    };

    const afterAssessment = evaluateCriterionPreliminaryAssessment(
      'volunteer',
      INITIAL_STUDENT_APPLICATION,
      [finding],
      '2025–2026',
      reviewerFeedbacks
    );

    assert.equal(afterAssessment.verdict, 'preliminary_meets');
    assert.equal(afterAssessment.isDisputed, true);
    assert.equal(afterAssessment.disputedFeedback?.category, 'ai_wrong_fact');
  });

  // Test 6: Application-wide evaluation across all 5 criteria
  it('6. Evaluates application preliminary verdict across all 5 criteria with proper aggregation rules', () => {
    // When all criteria have consistent findings
    const allPass = evaluateApplicationPreliminaryVerdict({
      applicationId: 'app-test-1',
      studentApp: INITIAL_STUDENT_APPLICATION,
      customFindings: [],
      reviewerFeedbacks: {},
      policySeason: '2025–2026',
    });

    assert.equal(allPass.verdict, 'preliminary_meets');
    assert.equal(allPass.totalCriteriaAnalyzed, 5);
    assert.equal(allPass.meetsCriteriaCount, 5);
    assert.equal(allPass.unresolvedIssuesCount, 0);

    // When one criterion has missing evidence
    const oneMissing = evaluateApplicationPreliminaryVerdict({
      applicationId: 'app-test-2',
      studentApp: INITIAL_STUDENT_APPLICATION,
      customFindings: [
        {
          id: 'f-missing',
          criterionId: 'academic',
          criterionNumber: 2,
          criterionName: 'Học tập tốt',
          requirementId: 'academic-gpa',
          requirementTitle: 'Điểm học tập',
          headline: 'Thiếu bảng điểm HK2',
          studentDeclaredValue: 'Cả năm: 3.50',
          aiExtractedValue: 'Chỉ tìm thấy HK1',
          evidenceProvenance: { fileName: 'bang_diem.pdf' },
          applicableRegulation: 'Điều 6, Khoản 1',
          observationDetail: 'Chưa có điểm cả năm',
          severity: 'missing_evidence',
          suggestedAction: 'inspect',
        },
      ],
      reviewerFeedbacks: {},
      policySeason: '2025–2026',
    });

    assert.equal(oneMissing.verdict, 'insufficient_evidence');
    assert.equal(oneMissing.meetsCriteriaCount, 4);
    assert.equal(oneMissing.unresolvedIssuesCount, 1);
  });

  // Test 7: Policy season validation & outdated regulation warning
  it('7. Flags unknown or invalid policy season with clear warning', () => {
    const assessment = evaluateCriterionPreliminaryAssessment(
      'ethics',
      INITIAL_STUDENT_APPLICATION,
      [],
      '2021–2022', // Outdated season
      {}
    );

    assert.match(assessment.policyValidationMessage || '', /Chưa xác minh được quy định/);
  });

  // Test 8: 8 Deterministic Demo Scenarios from Section 23
  it('8. All 8 deterministic demo scenarios from Section 23 are configured with expected verdicts', () => {
    const expectedScenarios = [
      { id: 'all_criteria_met', verdict: 'preliminary_meets' },
      { id: 'unmet_mandatory', verdict: 'preliminary_not_meets' },
      { id: 'insufficient_evidence', verdict: 'insufficient_evidence' },
      { id: 'academic_missing_period', verdict: 'insufficient_evidence' },
      { id: 'volunteer_discrepancy_partial', verdict: 'insufficient_evidence' },
      { id: 'disputed_finding', verdict: 'insufficient_evidence' },
      { id: 'ai_unavailable', verdict: 'unavailable' },
      { id: 'stale_analysis', verdict: 'stale' },
    ] as const;

    for (const sc of expectedScenarios) {
      const cfg = getAiDemoScenario(sc.id);
      assert.ok(cfg, `Scenario ${sc.id} should exist`);
      assert.equal(cfg.expectedVerdict, sc.verdict, `Scenario ${sc.id} expected verdict mismatch`);
      assert.ok(cfg.title, `Scenario ${sc.id} should have a title`);
      assert.ok(cfg.displayBadge, `Scenario ${sc.id} should have a display badge`);
    }
  });

  // Test 9: composeVirtualAiReviewReport leads with verdict block FIRST
  it('9. composeVirtualAiReviewReport places preliminary verdict block as the first visible block', async () => {
    const { composeVirtualAiReviewReport } = await import(
      '../features/ai-review-copilot/reportComposer'
    );
    const report = composeVirtualAiReviewReport({
      applicationId: 'app-test-01',
      studentName: 'Nguyễn Minh Anh',
      studentCode: '102220123',
      scope: 'application',
      mode: 'quick',
      preliminaryVerdictState: {
        applicationId: 'app-test-01',
        verdict: 'insufficient_evidence',
        displayBadge: 'CHƯA ĐỦ CĂN CỨ',
        headline: 'Chưa đủ căn cứ',
        detail: 'Cần kiểm chứng',
        policyVersionId: '2025–2026',
        policyVersionStatus: 'valid',
        criteriaAssessments: {} as any,
        consistentCriteriaCount: 2,
        unmetCriteriaCount: 0,
        insufficientCriteriaCount: 3,
        unresolvedIssuesCount: 2,
        primaryAction: { label: 'Kiểm tra 2 điểm chú ý' },
        secondaryAction: { label: 'Xem căn cứ' },
        isAdvisoryOnly: true,
      },
    });

    assert.equal(report.blocks[0].type, 'verdict');
    if (report.blocks[0].type === 'verdict') {
      assert.equal(report.blocks[0].verdict, 'insufficient_evidence');
      assert.match(report.blocks[0].reason, /Tôi đã rà soát các thông tin kê khai và minh chứng/);
    }
  });

  // Test 10: Quick vs Detailed Mode distinction
  it('10. Quick Report produces concise priority findings while Detailed Report includes all criteria', async () => {
    const { composeVirtualAiReviewReport } = await import(
      '../features/ai-review-copilot/reportComposer'
    );
    const verdictState = {
      applicationId: 'app-test-02',
      verdict: 'insufficient_evidence' as const,
      displayBadge: 'CHƯA ĐỦ CĂN CỨ',
      headline: 'Chưa đủ căn cứ',
      detail: 'Cần kiểm chứng',
      policyVersionId: '2025–2026',
      policyVersionStatus: 'valid' as const,
      criteriaAssessments: {} as any,
      consistentCriteriaCount: 2,
      unmetCriteriaCount: 0,
      insufficientCriteriaCount: 3,
      unresolvedIssuesCount: 2,
      primaryAction: { label: 'Kiểm tra' },
      secondaryAction: { label: 'Xem' },
      isAdvisoryOnly: true as const,
    };

    const quickReport = composeVirtualAiReviewReport({
      applicationId: 'app-test-02',
      studentName: 'Trần Văn Bình',
      studentCode: '102220999',
      scope: 'application',
      mode: 'quick',
      preliminaryVerdictState: verdictState,
    });

    const detailedReport = composeVirtualAiReviewReport({
      applicationId: 'app-test-02',
      studentName: 'Trần Văn Bình',
      studentCode: '102220999',
      scope: 'application',
      mode: 'detailed',
      preliminaryVerdictState: verdictState,
    });

    assert.ok(detailedReport.blocks.length > quickReport.blocks.length);
    const detailCritCards = detailedReport.blocks.filter((b) => b.type === 'criterion_card');
    assert.equal(detailCritCards.length, 5, 'Detailed report must summarize all 5 criteria');
  });

  // Test 11: 4 Contextual Report Scopes
  it('11. Supports 4 distinct scopes (Application, Criterion, Declaration, Evidence)', async () => {
    const { composeVirtualAiReviewReport } = await import(
      '../features/ai-review-copilot/reportComposer'
    );
    const verdictState = {
      applicationId: 'app-test-03',
      verdict: 'insufficient_evidence' as const,
      displayBadge: 'CHƯA ĐỦ CĂN CỨ',
      headline: 'Chưa đủ căn cứ',
      detail: 'Chi tiết',
      policyVersionId: '2025–2026',
      policyVersionStatus: 'valid' as const,
      criteriaAssessments: {} as any,
      consistentCriteriaCount: 2,
      unmetCriteriaCount: 0,
      insufficientCriteriaCount: 3,
      unresolvedIssuesCount: 2,
      primaryAction: { label: 'Kiểm tra' },
      secondaryAction: { label: 'Xem' },
      isAdvisoryOnly: true as const,
    };

    const appReport = composeVirtualAiReviewReport({
      applicationId: 'app-test-03',
      studentName: 'Lê Hoàng Long',
      studentCode: '102220777',
      scope: 'application',
      mode: 'quick',
      preliminaryVerdictState: verdictState,
    });
    assert.equal(appReport.scope, 'application');

    const critReport = composeVirtualAiReviewReport({
      applicationId: 'app-test-03',
      studentName: 'Lê Hoàng Long',
      studentCode: '102220777',
      scope: 'criterion',
      scopeTargetId: 'volunteer',
      mode: 'quick',
      preliminaryVerdictState: verdictState,
    });
    assert.equal(critReport.scope, 'criterion');
    assert.match(critReport.scopeTitle, /Tình nguyện tốt/);

    const declReport = composeVirtualAiReviewReport({
      applicationId: 'app-test-03',
      studentName: 'Lê Hoàng Long',
      studentCode: '102220777',
      scope: 'declaration',
      scopeTargetId: 'decl-vol-mhx',
      mode: 'quick',
      preliminaryVerdictState: verdictState,
    });
    assert.equal(declReport.scope, 'declaration');

    const evReport = composeVirtualAiReviewReport({
      applicationId: 'app-test-03',
      studentName: 'Lê Hoàng Long',
      studentCode: '102220777',
      scope: 'evidence',
      scopeTargetId: 'ev-vol-mhx-1',
      mode: 'quick',
      preliminaryVerdictState: verdictState,
    });
    assert.equal(evReport.scope, 'evidence');
  });

  // Test 12: Interleaving of narrative paragraphs and interactive cards
  it('12. Report blocks interleave narrative paragraphs with interactive rich cards', async () => {
    const { composeVirtualAiReviewReport } = await import(
      '../features/ai-review-copilot/reportComposer'
    );
    const report = composeVirtualAiReviewReport({
      applicationId: 'app-test-04',
      studentName: 'Nguyễn Minh Anh',
      studentCode: '102220123',
      scope: 'application',
      mode: 'quick',
      preliminaryVerdictState: {
        applicationId: 'app-test-04',
        verdict: 'insufficient_evidence',
        displayBadge: 'CHƯA ĐỦ CĂN CỨ',
        headline: 'Chưa đủ căn cứ',
        detail: 'Cần kiểm chứng',
        policyVersionId: '2025–2026',
        policyVersionStatus: 'valid',
        criteriaAssessments: {} as any,
        consistentCriteriaCount: 2,
        unmetCriteriaCount: 0,
        insufficientCriteriaCount: 3,
        unresolvedIssuesCount: 2,
        primaryAction: { label: 'Kiểm tra' },
        secondaryAction: { label: 'Xem' },
        isAdvisoryOnly: true,
      },
    });

    const blockTypes = report.blocks.map((b) => b.type);
    assert.ok(blockTypes.includes('verdict'), 'Must contain verdict block');
    assert.ok(blockTypes.includes('paragraph'), 'Must contain paragraph block');
    assert.ok(blockTypes.includes('follow_up_suggestions'), 'Must contain follow-up suggestions');
    assert.ok(blockTypes.includes('human_authority_disclaimer'), 'Must contain disclaimer');
    assert.equal(report.blocks[report.blocks.length - 1].type, 'human_authority_disclaimer');
  });

  // Test 13: Decisive difference between positive and noncompliant reports
  it('13. Positive verdict report explains solid compliance while negative report explains decisive failure', async () => {
    const { composeVirtualAiReviewReport } = await import(
      '../features/ai-review-copilot/reportComposer'
    );

    const meetsReport = composeVirtualAiReviewReport({
      applicationId: 'app-meets',
      studentName: 'Phạm Quỳnh Anh',
      studentCode: '102220001',
      scope: 'application',
      mode: 'quick',
      preliminaryVerdictState: {
        applicationId: 'app-meets',
        verdict: 'preliminary_meets',
        displayBadge: 'Có cơ sở ĐẠT',
        headline: 'Đạt',
        detail: 'Đạt',
        policyVersionId: '2025–2026',
        policyVersionStatus: 'valid',
        criteriaAssessments: {} as any,
        consistentCriteriaCount: 5,
        unmetCriteriaCount: 0,
        insufficientCriteriaCount: 0,
        unresolvedIssuesCount: 0,
        primaryAction: { label: 'Xác nhận' },
        secondaryAction: { label: 'Xem' },
        isAdvisoryOnly: true,
      },
    });

    const notMeetsReport = composeVirtualAiReviewReport({
      applicationId: 'app-notmeets',
      studentName: 'Hoàng Minh Tuấn',
      studentCode: '102220002',
      scope: 'application',
      mode: 'quick',
      preliminaryVerdictState: {
        applicationId: 'app-notmeets',
        verdict: 'preliminary_not_meets',
        displayBadge: 'Có cơ sở CHƯA ĐẠT',
        headline: 'Chưa đạt',
        detail: 'GPA không đạt',
        policyVersionId: '2025–2026',
        policyVersionStatus: 'valid',
        criteriaAssessments: {} as any,
        consistentCriteriaCount: 3,
        unmetCriteriaCount: 1,
        insufficientCriteriaCount: 1,
        unresolvedIssuesCount: 1,
        primaryAction: { label: 'Xem điều kiện bắt buộc' },
        secondaryAction: { label: 'Xem' },
        isAdvisoryOnly: true,
      },
    });

    assert.notEqual(meetsReport.blocks[0].type === 'verdict' && meetsReport.blocks[0].reason,
      notMeetsReport.blocks[0].type === 'verdict' && notMeetsReport.blocks[0].reason
    );
    assert.match(
      meetsReport.blocks[0].type === 'verdict' ? meetsReport.blocks[0].reason : '',
      /hợp lệ, đúng niên khóa/
    );
    assert.match(
      notMeetsReport.blocks[0].type === 'verdict' ? notMeetsReport.blocks[0].reason : '',
      /không đạt ngưỡng quy chế/
    );
  });

  // Test 18: Calm AI & Expert-First UX Principles
  it('18. Calm AI & Expert-First: preserves reviewer autonomy and supports quiet closed/ambient modes', () => {
    // 1. All preliminary verdicts must be advisory only
    const verdict = evaluateApplicationPreliminaryVerdict({
      applicationId: 'app-calm-1',
      studentApp: INITIAL_STUDENT_APPLICATION,
      customFindings: [],
      reviewerFeedbacks: {},
      forcedVerdict: 'preliminary_meets',
      policySeason: '2025–2026',
    });

    assert.equal(verdict.isAdvisoryOnly, true);
    assert.match(verdict.displayBadge, /Có cơ sở ĐẠT/);

    // 2. Report compositions always lead with preliminary verdict and reasons
    const report = composeVirtualAiReviewReport({
      applicationId: 'app-calm-1',
      studentName: 'Trần Văn An',
      studentCode: '102220199',
      scope: 'application',
      mode: 'quick',
      preliminaryVerdictState: verdict,
    });

    assert.ok(report.blocks.length >= 3);
    assert.equal(report.blocks[0].type, 'verdict');
    assert.equal(report.blocks[0].verdict, 'preliminary_meets');

    // 3. Follow-up suggestions exist in report blocks for on-demand exploration without automatic intrusive modals
    const followUpBlock = report.blocks.find(
      (b) => b.type === 'follow_up_suggestions'
    );
    assert.ok(followUpBlock && followUpBlock.type === 'follow_up_suggestions');
    assert.ok(followUpBlock.suggestions.length >= 1);
  });

  // Test 19: Strict check for Ethics sub-criteria (Hướng dẫn số 14-HD/BTK-HSVTP)
  it('19. Deliberately omitting sub-criteria evidence in ethics strictly evaluates to insufficient_evidence, never preliminary_meets', () => {
    // Clone app and strip all sub-criteria declarations
    const appWithoutSupp = JSON.parse(JSON.stringify(INITIAL_STUDENT_APPLICATION));
    const ethicsCrit = appWithoutSupp.criteria.find((c: any) => c.id === 'ethics');
    if (ethicsCrit?.groups) {
      const suppGroup = ethicsCrit.groups.find((g: any) => g.id === 'ethics-supplement');
      if (suppGroup) {
        suppGroup.requirements.forEach((r: any) => {
          r.declarations = [];
        });
      }
    }

    const assessment = evaluateCriterionPreliminaryAssessment(
      'ethics',
      appWithoutSupp,
      [],
      '2025–2026',
      {}
    );

    assert.equal(assessment.verdict, 'insufficient_evidence');
    assert.match(assessment.headline, /tiêu chuẩn bổ sung/);
    assert.match(assessment.headline, /01\/04/);
  });

  // Test 20: Declaring an ethics sub-criterion with 0 evidence files strictly evaluates to insufficient_evidence
  it('20. Declaring an ethics sub-criterion with 0 evidence files strictly evaluates to insufficient_evidence', () => {
    const appWithEmptySuppEvidence = JSON.parse(JSON.stringify(INITIAL_STUDENT_APPLICATION));
    const ethicsCrit = appWithEmptySuppEvidence.criteria.find((c: any) => c.id === 'ethics');
    if (ethicsCrit?.groups) {
      const suppGroup = ethicsCrit.groups.find((g: any) => g.id === 'ethics-supplement');
      if (suppGroup) {
        suppGroup.requirements.forEach((r: any) => {
          if (r.id === 'ethics-party') {
            r.declarations = [
              {
                id: 'decl-party-no-ev',
                value: 'Đảng viên dự bị',
                evidenceFiles: [], // deliberately empty!
              },
            ];
          } else {
            r.declarations = [];
          }
        });
      }
    }

    const assessment = evaluateCriterionPreliminaryAssessment(
      'ethics',
      appWithEmptySuppEvidence,
      [],
      '2025–2026',
      {}
    );

    assert.equal(assessment.verdict, 'insufficient_evidence');
  });

  // Test 21: Academic criterion strictly requires at least 01/06 achievements/NCKH forms (Hướng dẫn 14-HD/BTK-HSVTP)
  it('21. Deliberately omitting academic achievements / NCKH sub-criteria strictly evaluates to insufficient_evidence, never preliminary_meets', () => {
    const appWithoutAch = JSON.parse(JSON.stringify(INITIAL_STUDENT_APPLICATION));
    const acadCrit = appWithoutAch.criteria.find((c: any) => c.id === 'academic');
    if (acadCrit?.groups) {
      const achGroup = acadCrit.groups.find((g: any) => g.id === 'academic-achievements');
      if (achGroup) {
        achGroup.requirements.forEach((r: any) => {
          r.declarations = [];
        });
      }
    }

    const assessment = evaluateCriterionPreliminaryAssessment(
      'academic',
      appWithoutAch,
      [],
      '2025–2026',
      {}
    );

    assert.equal(assessment.verdict, 'insufficient_evidence');
    assert.match(assessment.headline, /thành tích học thuật|01\/06/i);
  });

  // Test 22: Integration criterion strictly requires both Group A and Group B
  it('22. Omitting Group A (Skills/Union Award) in integration strictly evaluates to insufficient_evidence, never preliminary_meets', () => {
    const appWithoutGroupA = JSON.parse(JSON.stringify(INITIAL_STUDENT_APPLICATION));
    const intCrit = appWithoutGroupA.criteria.find((c: any) => c.id === 'integration');
    if (intCrit?.groups) {
      const grpA = intCrit.groups.find((g: any) => g.id === 'integration-skills-award');
      if (grpA) {
        grpA.requirements.forEach((r: any) => {
          r.declarations = [];
        });
      }
    }

    const assessment = evaluateCriterionPreliminaryAssessment(
      'integration',
      appWithoutGroupA,
      [],
      '2025–2026',
      {}
    );

    assert.equal(assessment.verdict, 'insufficient_evidence');
    assert.match(assessment.headline, /Nhóm A/i);
  });

  // Test 23: Volunteer criterion strictly requires >= 05 days or award
  it('23. Volunteer with only 2 days and no award strictly evaluates to insufficient_evidence', () => {
    const appWith2Days = JSON.parse(JSON.stringify(INITIAL_STUDENT_APPLICATION));
    const volCrit = appWith2Days.criteria.find((c: any) => c.id === 'volunteer');
    if (volCrit?.groups) {
      const volGroup = volCrit.groups.find((g: any) => g.id === 'volunteer-activities-group');
      if (volGroup) {
        volGroup.requirements.forEach((r: any) => {
          if (r.id === 'volunteer-activities') {
            r.declarations = [
              {
                id: 'decl-vol-2days',
                value: '02 ngày tình nguyện Tiếp sức mùa thi',
                evidenceFiles: [{ id: 'ev-v2', name: 'TSMT_2ngay.pdf' }],
              },
            ];
          } else {
            r.declarations = [];
          }
        });
      }
    }

    const assessment = evaluateCriterionPreliminaryAssessment(
      'volunteer',
      appWith2Days,
      [],
      '2025–2026',
      {}
    );

    assert.equal(assessment.verdict, 'insufficient_evidence');
    assert.match(assessment.headline, /05 ngày/i);
  });

  // Test 24: Physical criterion strictly requires at least 01/02 forms with valid evidence
  it('24. Physical criterion with empty evidence strictly evaluates to insufficient_evidence', () => {
    const appWithEmptyPhys = JSON.parse(JSON.stringify(INITIAL_STUDENT_APPLICATION));
    const physCrit = appWithEmptyPhys.criteria.find((c: any) => c.id === 'physical');
    if (physCrit?.groups) {
      physCrit.groups.forEach((g: any) => {
        g.requirements.forEach((r: any) => {
          r.declarations = [
            {
              id: 'decl-phys-no-ev',
              value: 'Thanh niên khỏe',
              evidenceFiles: [], // deliberately empty!
            },
          ];
        });
      });
    }

    const assessment = evaluateCriterionPreliminaryAssessment(
      'physical',
      appWithEmptyPhys,
      [],
      '2025–2026',
      {}
    );

    assert.equal(assessment.verdict, 'insufficient_evidence');
  });

  // Test 25: Table row AI summary reads nested studentApplication and never shows 5/5 when holistic/OCR fails
  it('25. Table deriveRowAiPreliminarySummary reads nested studentApplication and flags incomplete criteria instead of showing 5/5 Đạt sơ bộ', () => {
    const appWithoutSub = JSON.parse(JSON.stringify(INITIAL_STUDENT_APPLICATION));
    // Strip ethics supplement declarations & reduce volunteer to 2 days
    const eth = appWithoutSub.criteria.find((c: any) => c.id === 'ethics');
    if (eth?.groups) {
      const supp = eth.groups.find((g: any) => g.id === 'ethics-supplement');
      if (supp) {
        supp.requirements.forEach((r: any) => {
          r.declarations = [];
        });
      }
    }

    const staffRecord: any = {
      applicationId: 'APP-2026-DN-416240015',
      student: { fullName: 'Dương Nguyễn Khánh Huyền', studentCode: '416240015' },
      institution: { id: 'inst-ufl', officialName: 'Trường Đại học Ngoại ngữ - ĐHĐN' },
      workflowStatus: 'review_completed',
      totalDeclarations: 13,
      totalEvidence: 13,
      criteriaReview: [
        { criterionId: 'ethics', status: 'reviewed', declaredCount: 2, evidenceCount: 2 },
        { criterionId: 'academic', status: 'reviewed', declaredCount: 3, evidenceCount: 3 },
        { criterionId: 'physical', status: 'reviewed', declaredCount: 2, evidenceCount: 2 },
        { criterionId: 'volunteer', status: 'reviewed', declaredCount: 3, evidenceCount: 3 },
        { criterionId: 'integration', status: 'reviewed', declaredCount: 3, evidenceCount: 3 },
      ],
      studentApplication: appWithoutSub,
    };

    const tableSummary = deriveRowAiPreliminarySummary(staffRecord);
    assert.equal(tableSummary.overallStatus, 'needs_check');
    assert.ok(tableSummary.passedCount < 5);
    assert.match(tableSummary.badgeLabel, /AI: Cần kiểm tra \(\d\/5 Đạt\)/);
    assert.equal(tableSummary.criteriaChips[0].aiStatus, 'needs_check'); // ĐĐ must be needs_check

    const compactRow = projectIndividualCityQueueRow(staffRecord, appWithoutSub);
    assert.deepEqual(
      deriveRowAiPreliminarySummary(compactRow as unknown as StaffApplicationRecord),
      tableSummary,
    );
  });

  // Test 26: Incomplete AT_LEAST_N group prevents automatic criterion completion
  it('26. Criterion with missing AT_LEAST_N sub-criteria never auto-marks reviewProgress as completed', () => {
    const appWithoutEthicsSupp = JSON.parse(JSON.stringify(INITIAL_STUDENT_APPLICATION));
    const eth = appWithoutEthicsSupp.criteria.find((c: any) => c.id === 'ethics');
    if (eth?.groups) {
      const supp = eth.groups.find((g: any) => g.id === 'ethics-supplement');
      if (supp) {
        supp.requirements.forEach((r: any) => {
          r.declarations = [];
        });
      }
    }
    eth.requirements = eth.groups.flatMap((g: any) => g.requirements || []);

    const ws: any = {
      applicationId: appWithoutEthicsSupp.applicationId,
      reviewStage: 'CITY',
      hasStartedReview: true,
      scopeRecords: {
        [getScopeKey('ethics-score', 'decl-drl')]: {
          scopeKey: getScopeKey('ethics-score', 'decl-drl'),
          criterionId: 'ethics',
          requirementId: 'ethics-score',
          declarationId: 'decl-drl',
          status: 'suitable',
        },
        [getScopeKey('ethics-law', 'decl-law')]: {
          scopeKey: getScopeKey('ethics-law', 'decl-law'),
          criterionId: 'ethics',
          requirementId: 'ethics-law',
          declarationId: 'decl-law',
          status: 'suitable',
        },
      },
      criterionConclusions: {},
      criterionCompletedMap: {},
      evidenceRecords: {},
      supplementRequests: [],
      historyEvents: [],
    };

    const res = evaluateCriterionAssessment(ws, 'ethics', appWithoutEthicsSupp);
    assert.notEqual(res.reviewProgress, 'completed');
    assert.equal(res.eligibilityResult, 'undetermined');
  });
});
