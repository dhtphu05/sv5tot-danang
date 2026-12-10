import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ApplicationHeader } from '../components/application/ApplicationHeader';
import { INITIAL_STUDENT_APPLICATION } from '../demo/fixtures/studentApplication';
import { mergeStaffApplicantSnapshot } from '../features/staff-workflow/useStaffWorkflowCoordination';

test('an eligible submitted dossier shows a single update action with its submitted status', () => {
  const markup = renderToStaticMarkup(createElement(ApplicationHeader, {
    application: INITIAL_STUDENT_APPLICATION,
    submissionState: 'under_review',
    onUpdateClick: () => {},
  }));

  assert.equal((markup.match(/<button\b/g) || []).length, 1);
  assert.match(markup, />Cập nhật<\/span><\/button>/);
  assert.match(markup, /Đang xét hồ sơ/);
  assert.doesNotMatch(markup, /Kiểm tra &amp; gửi hồ sơ/);
});

test('a submitted update cannot be clicked while its confirmation is pending', () => {
  const markup = renderToStaticMarkup(createElement(ApplicationHeader, {
    application: INITIAL_STUDENT_APPLICATION,
    submissionState: 'under_review',
    onUpdateClick: () => {},
    isUpdateDisabled: true,
  }));

  assert.match(markup, /<button\b[^>]*\bdisabled=""/);
});

test('new submissions and officer supplement requests keep their existing actions', () => {
  for (const [submissionState, text] of [
    ['draft', 'Kiểm tra &amp; gửi hồ sơ'],
    ['supplement_required', 'Xem yêu cầu bổ sung'],
  ] as const) {
    const markup = renderToStaticMarkup(createElement(ApplicationHeader, {
      application: INITIAL_STUDENT_APPLICATION,
      submissionState,
    }));
    assert.ok(markup.includes(text));
    assert.doesNotMatch(markup, />Cập nhật<\/span><\/button>/);
  }
});

test('staff refresh keeps the current revision and honors deleted other achievements', () => {
  const achievement = { id: 'removed-achievement', value: 'Thành tích đã gỡ', evidenceFiles: [] };
  const previous = { ...INITIAL_STUDENT_APPLICATION, submittedRevision: 2, otherAchievements: [achievement] };
  const official = { ...previous, submittedRevision: 3, otherAchievements: [] };

  const latest = mergeStaffApplicantSnapshot(previous, official);
  assert.equal(latest.submittedRevision, 3);
  assert.deepEqual(latest.otherAchievements, []);
  assert.equal(mergeStaffApplicantSnapshot(latest, previous), latest);
});
