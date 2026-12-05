import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { OfficerReviewWorkspace } from '../staff/components/review/OfficerReviewWorkspace';
import { canOfficerReviewApplication } from '../staff/reviewSelectors';
import { STAFF_APPLICATIONS_DATASET, STAFF_DEMO_USERS } from '../staff/fixtures/staffDataset';
import { buildFallbackBundleForStaffRecord, DEFAULT_OFFICER_SCENARIO_ID } from '../staff/fixtures/officerReviewFixtures';
import {
  canCityOfficerListIndividual,
  isIndividualAtCityForReview,
} from '../staff/individualCityEligibility';
import { resolveUserFacingStatus } from '../staff/statusMap';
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

test('renders the waiting individual dossier without start, completion or AI actions', () => {
  const { studentApp, workspaceState } = buildFallbackBundleForStaffRecord(waiting);
  const markup = renderToStaticMarkup(createElement(OfficerReviewWorkspace, {
    currentUser: STAFF_DEMO_USERS.CITY_OFFICER,
    applicationRecord: waiting,
    studentApp,
    workspaceState,
    activeOfficerScenarioId: DEFAULT_OFFICER_SCENARIO_ID,
    onSelectOfficerScenario: () => {},
    onBackToQueue: () => {},
    onMutateWorkspaceState: () => assert.fail('viewing must not mutate the dossier'),
  }));
  assert.match(markup, /Chờ Trường chuyển giao/);
  assert.match(markup, /Hồ sơ đang ở chế độ chỉ xem/);
  assert.doesNotMatch(markup, /Bắt đầu xét hồ sơ|Hoàn tất thẩm định|Quét lại minh chứng/);
});
