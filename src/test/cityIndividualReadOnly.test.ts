import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { OfficerReviewWorkspace } from '../staff/components/review/OfficerReviewWorkspace';
import { CommitteeResultsSummarySection } from '../widgets/committee-workspace/CommitteeResultsSummarySection';
import { getCommitteeQueue } from '../staff/committeeSelectors';
import { buildDefaultCommitteeCase } from '../staff/fixtures/committeeFixtures';
import { canOfficerReviewApplication } from '../staff/reviewSelectors';
import { STAFF_APPLICATIONS_DATASET, STAFF_DEMO_USERS } from '../staff/fixtures/staffDataset';
import { buildFallbackBundleForStaffRecord, DEFAULT_OFFICER_SCENARIO_ID } from '../staff/fixtures/officerReviewFixtures';
import {
  canCityOfficerListIndividual,
  isIndividualAtCityForReview,
} from '../staff/individualCityEligibility';
import { deriveApplicationCriteriaReviewProgress, matchesCriteriaMetFilter } from '../staff/criteriaProgress';
import { getApplicationCriteriaSummary } from '../staff/schoolSelectors';
import { getReportRows } from '../staff/export/exportDataTransform';
import { DEFAULT_ANALYTICS_FILTERS } from '../staff/analyticsSelectors';
import { getRoleAwareStatusProjection, resolveUserFacingStatus } from '../staff/statusMap';
import type { StaffApplicationRecord } from '../staff/types';

const waiting: StaffApplicationRecord = {
  ...STAFF_APPLICATIONS_DATASET[0],
  currentReviewStage: 'SCHOOL',
  schoolPreliminaryStatus: 'recommended_forwarding',
  schoolReviewSummary: undefined,
  cityReviewReadOnly: true,
  workflowStatus: 'unassigned',
  committeeSummary: null,
};

test('lists the submitted individual dossier as read-only until formal transfer', () => {
  assert.equal(canCityOfficerListIndividual(waiting), true);
  assert.equal(isIndividualAtCityForReview(waiting), false);
  assert.equal(resolveUserFacingStatus(waiting, 'CITY_OFFICER').label, 'Chờ Trường chuyển giao');
  const access = canOfficerReviewApplication(STAFF_DEMO_USERS.CITY_OFFICER, waiting);
  assert.equal(access.allowed, true);
  assert.equal(access.isReadOnly, true);
  assert.equal(access.canMutate, false);
});

test('does not list draft-derived staff rows or accept them in the review workspace', () => {
  const draftDerivedRow = {
    ...waiting,
    cityReviewReadOnly: undefined,
    schoolPreliminaryStatus: 'pending_intake' as const,
  };
  assert.equal(canCityOfficerListIndividual(draftDerivedRow), false);
  assert.equal(canOfficerReviewApplication(STAFF_DEMO_USERS.CITY_OFFICER, draftDerivedRow).allowed, false);
});

test('restores ordinary review access once the unit has transferred the dossier', () => {
  const transferred: StaffApplicationRecord = {
    ...waiting,
    cityReviewReadOnly: undefined,
    currentReviewStage: 'CITY',
    schoolPreliminaryStatus: 'forwarded_to_city',
  };
  assert.equal(canCityOfficerListIndividual(transferred), true);
  assert.equal(isIndividualAtCityForReview(transferred), true);
  assert.equal(canOfficerReviewApplication(STAFF_DEMO_USERS.CITY_OFFICER, transferred).canMutate, true);
});

test('the city can recall pending cases, including older cases without completedAt, but not decisions', () => {
  const pending: StaffApplicationRecord = {
    ...waiting, cityReviewReadOnly: false, currentReviewStage: 'CITY', schoolPreliminaryStatus: 'forwarded_to_city',
    workflowStatus: 'needs_committee_review', finalResultSummary: null,
  };
  const { studentApp, workspaceState } = buildFallbackBundleForStaffRecord(pending);
  const render = (app: StaffApplicationRecord) => renderToStaticMarkup(createElement(OfficerReviewWorkspace, {
    currentUser: STAFF_DEMO_USERS.CITY_OFFICER, applicationRecord: app, studentApp,
    workspaceState: { ...workspaceState, reviewStage: 'CITY', completedAt: undefined },
    activeOfficerScenarioId: DEFAULT_OFFICER_SCENARIO_ID, onSelectOfficerScenario() {}, onBackToQueue() {},
    onMutateWorkspaceState: () => assert.fail('rendering cannot recall a dossier'),
  }));
  for (const workflowStatus of ['review_completed', 'needs_committee_review', 'waiting_decision'] as const) {
    assert.ok(render({ ...pending, workflowStatus }).includes('Thu hồi và xét lại'));
  }
  assert.ok(render({ ...pending, finalResultSummary: { outcome: null, isPublished: false } }).includes('Thu hồi và xét lại'));
  for (const isPublished of [false, true]) {
    assert.ok(!render({ ...pending, finalResultSummary: { outcome: 'recognized', isPublished } }).includes('Thu hồi và xét lại'));
  }
  const recalled: StaffApplicationRecord = { ...pending, cityReviewCycle: 1, workflowStatus: 'under_review', reviewedCriteriaCount: 5 };
  const stale = { [pending.applicationId]: buildDefaultCommitteeCase(pending) };
  assert.equal(getCommitteeQueue([recalled], stale).length, 0);
  assert.equal(getCommitteeQueue([{ ...recalled, workflowStatus: 'review_completed' }], {}).length, 1);
});

test('one fail on regrade moves a 5/5 dossier to the 4/5 filter while the officer is still reviewing', () => {
  const app: StaffApplicationRecord = {
    ...waiting, workflowStatus: 'under_review', cityReviewCycle: 1, reviewedCriteriaCount: 5,
    currentReviewStage: 'CITY', cityReviewReadOnly: false, schoolPreliminaryStatus: 'forwarded_to_city',
    criteriaReview: waiting.criteriaReview.map((criterion, i) => ({
      ...criterion, status: i === 0 ? 'needs_discussion' : 'reviewed', noteSummary: i === 0 ? 'Không đạt: thiếu căn cứ' : 'Đạt',
    })),
  };
  const projection = getRoleAwareStatusProjection(app, 'CITY_OFFICER');
  assert.equal(projection.criteriaOutcome.metCount, 4);
  assert.equal(projection.cityReview.label, 'Đang thẩm định');
  assert.equal(matchesCriteriaMetFilter(app, 'met_5'), false);
  assert.equal(matchesCriteriaMetFilter(app, 'met_4'), true);
});

function reviewedApplication(): StaffApplicationRecord {
  return {
    ...waiting,
    reviewedCriteriaCount: 5,
    criteriaReview: waiting.criteriaReview.map(item => ({
      ...item, status: 'reviewed', conclusion: 'pass',
      noteSummary: item.criterionId === 'academic' ? 'Không đạt' : 'Đạt',
    })),
  };
}

test('uses the confirmed TC2 pass for chips, progress, bulk selection, filters and export', () => {
  const app = reviewedApplication();
  const summary = getApplicationCriteriaSummary(app);
  assert.equal(summary.items[1].status, 'passed');
  assert.equal(summary.allPassed, true);
  assert.equal(deriveApplicationCriteriaReviewProgress(app).criteriaMetCount, 5);
  assert.equal(matchesCriteriaMetFilter(app, 'met_5'), true);
  assert.equal(matchesCriteriaMetFilter(app, 'met_4'), false);
  const [row] = getReportRows({
    applications: [app], presetId: 'ALL_SUBMITTED_APPLICATIONS', committeeCases: {},
    filters: DEFAULT_ANALYTICS_FILTERS, ignoreActiveFilters: true, user: STAFF_DEMO_USERS.CITY_OFFICER,
  });
  assert.equal(row.reviewProgressLabel, '5/5 tiêu chí Đạt');
  assert.equal(isIndividualAtCityForReview(app), false);
});

test('uses an explicit city failure despite a positive note, even when another pass mentions a rejected item', () => {
  const app = reviewedApplication();
  app.currentReviewStage = 'CITY';
  app.cityReviewReadOnly = false;
  app.schoolPreliminaryStatus = 'forwarded_to_city';
  app.criteriaReview[1] = { ...app.criteriaReview[1], noteSummary: 'TC2.2 không đạt, TC2.7 đạt' };
  app.criteriaReview[3] = { ...app.criteriaReview[3], status: 'needs_discussion', conclusion: 'fail', noteSummary: 'Đạt' };
  const summary = getApplicationCriteriaSummary(app);
  assert.equal(summary.items[1].status, 'passed');
  assert.equal(summary.items[3].status, 'failed');
  assert.equal(summary.allPassed, false);
  assert.equal(getRoleAwareStatusProjection(app, 'CITY_OFFICER').criteriaOutcome.metCount, 4);
  assert.equal(matchesCriteriaMetFilter(app, 'met_4'), true);
  const markup = renderToStaticMarkup(createElement(CommitteeResultsSummarySection, {
    application: app, activeCriterionId: 'academic', onSelectCriterion: () => {}, onOpenSchoolDecision: () => {},
  }));
  assert.match(markup, /5\/5 tiêu chí đã xét · 4 đạt/);
  assert.deepEqual(Array.from(markup.matchAll(/Cán bộ TP:<\/span><span[^>]*>([^<]*)/g), item => item[1]),
    ['Đạt', 'Đạt', 'Đạt', 'Không đạt', 'Đạt']);
});

test('reopened, in-progress and pending items are not turned into passes by old totals or transfer', () => {
  for (const status of ['not_reviewed', 'reviewing', 'needs_supplement'] as const) {
    const app = reviewedApplication();
    app.currentReviewStage = 'CITY';
    app.schoolPreliminaryStatus = 'forwarded_to_city';
    app.cityReviewReadOnly = false;
    app.criteriaReview[1] = { ...app.criteriaReview[1], status, conclusion: undefined, noteSummary: undefined };
    assert.equal(getApplicationCriteriaSummary(app).allPassed, false, status);
    assert.equal(deriveApplicationCriteriaReviewProgress(app).reviewedCount, 4, status);
    assert.equal(matchesCriteriaMetFilter(app, 'met_5'), false, status);
  }
});

test('a legacy completed count alone does not establish any individual passes', () => {
  const app = { ...reviewedApplication(), criteriaReview: [] };
  const progress = deriveApplicationCriteriaReviewProgress(app);
  assert.equal(progress.reviewedCount, 5);
  assert.equal(progress.criteriaMetCount, 0);
  assert.equal(getApplicationCriteriaSummary(app).allPassed, false);
  assert.equal(matchesCriteriaMetFilter(app, 'met_5'), false);
});

test('detail reconstructed from a summary honors explicit outcomes in both directions', () => {
  const app = { ...reviewedApplication(), applicationId: 'preview-fallback' };
  const { workspaceState } = buildFallbackBundleForStaffRecord({
    ...app, criteriaReview: app.criteriaReview.map(item => item.criterionId === 'physical'
      ? { ...item, status: 'needs_discussion', conclusion: 'fail' } : item),
  });
  assert.equal(workspaceState.criterionConclusions?.academic?.conclusion, 'pass');
  assert.equal(workspaceState.criterionConclusions?.physical?.conclusion, 'fail');
});

test('renders the waiting individual dossier without start, completion or AI actions', () => {
  const { studentApp, workspaceState } = buildFallbackBundleForStaffRecord(waiting);
  const markup = renderToStaticMarkup(createElement(OfficerReviewWorkspace, {
    currentUser: STAFF_DEMO_USERS.CITY_OFFICER,
    applicationRecord: { ...waiting, schoolReviewUnitName: 'Đơn vị sơ tuyển mẫu' },
    schoolReviewUnitName: 'Tài khoản thẩm định Thành phố',
    studentApp,
    workspaceState,
    activeOfficerScenarioId: DEFAULT_OFFICER_SCENARIO_ID,
    onSelectOfficerScenario: () => {},
    onBackToQueue: () => {},
    onMutateWorkspaceState: () => assert.fail('viewing must not mutate the dossier'),
  }));
  assert.match(markup, /Chờ Trường chuyển giao/);
  assert.match(markup, /Hồ sơ đang ở chế độ chỉ xem/);
  assert.doesNotMatch(markup, /Hồ sơ này đã được chuyển giao lên cấp Thành phố/);
  assert.match(markup, /Tiến độ sơ tuyển/);
  assert.match(markup, /Đơn vị xét sơ: Đơn vị sơ tuyển mẫu/);
  assert.doesNotMatch(markup, /Bắt đầu xét hồ sơ|Hoàn tất thẩm định|Quét lại minh chứng/);
});
