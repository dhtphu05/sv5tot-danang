import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildCleanStudentApplication } from '../demo/fixtures/studentApplication';
import { isStudentApplicationDraft } from '../entities/application/individualDraftStatus';
import { backendServicesAdapter } from '../entities/services/backendAdapter';
import { resolveStudentApplicationDisplayState } from '../features/student-portal/resolveStudentApplicationDisplayState';
import { BackendApiError } from '../shared/api/httpClient';

const actor = { id: 'student-first-submission', name: 'Sinh viên thử nộp', role: 'STUDENT' } as const;
const draft = {
  ...buildCleanStudentApplication({
    fullName: actor.name,
    studentId: '102220998',
    university: 'Trường Đại học Bách khoa - Đại học Đà Nẵng',
  }),
  status: 'draft',
  criteria: [],
  otherAchievements: [
    { id: 'decl-latest', value: 'Bản kê khai chưa qua lần lưu nền', status: 'declared' as const, evidenceFiles: [] },
  ],
};
const draftPayload = JSON.parse(JSON.stringify(draft));

test('first submission sends the current draft and returns the official dossier from the server', async (t) => {
  const confirmed = {
    ...draft,
    status: 'under_review',
    submittedAt: '10/12/2026',
    submittedRevision: 1,
    schoolReviewUnitName: 'Đại học Đà Nẵng',
  };
  t.mock.method(globalThis, 'fetch', async (input: string, options: RequestInit) => {
    assert.equal(input, `/api/v2/portal/individual/applications/${draft.applicationId}/submit`);
    assert.equal(options.method, 'POST');
    assert.deepEqual(JSON.parse(String(options.body)).application, draftPayload);
    assert.equal(JSON.parse(String(options.body)).application.submittedAt, undefined);
    return Response.json({ success: true, data: confirmed });
  });

  const result = await backendServicesAdapter.individual.submitToSchoolReview({
    applicationId: draft.applicationId, actor, application: draft,
  });
  assert.deepEqual(result.application, JSON.parse(JSON.stringify(confirmed)));
  assert.equal(draft.status, 'draft');
});

test('a rejected first submission reports the backend error and leaves the draft intact', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    success: false, error: 'Máy chủ chưa ghi nhận hồ sơ.',
  }, { status: 503 }));
  await assert.rejects(
    backendServicesAdapter.individual.submitToSchoolReview({
      applicationId: draft.applicationId, actor, application: draft,
    }),
    (error: unknown) => error instanceof BackendApiError && error.status === 503
  );
  assert.equal(draft.status, 'draft');
  assert.equal(draft.submittedAt, undefined);
});

test('draft recovery rejects submitted snapshots even when their status label still says draft', () => {
  assert.equal(isStudentApplicationDraft(draft), true);
  assert.equal(isStudentApplicationDraft({ ...draft, status: 'Đang hoàn thiện', schoolPreliminaryStatus: 'NOT_SUBMITTED' }), true);
  assert.equal(isStudentApplicationDraft({ ...draft, submittedAt: '10/12/2026' }), false);
  assert.equal(isStudentApplicationDraft({ ...draft, submittedToSchoolAt: '2026-12-10T09:00:00.000Z' }), false);
  assert.equal(isStudentApplicationDraft({ ...draft, submittedRevision: 2 }), false);
  assert.equal(isStudentApplicationDraft({ ...draft, status: 'under_review' }), false);
  assert.equal(isStudentApplicationDraft({ ...draft, schoolPreliminaryStatus: 'pending_intake' }), false);
});

test('recovering a confirmed submission retains the server’s current review state', () => {
  const official = {
    ...draft,
    submittedAt: '10/12/2026',
    submittedRevision: 3,
  };
  assert.equal(resolveStudentApplicationDisplayState({ ...official, status: 'supplement_required' }).submissionState, 'supplement_required');
  assert.equal(resolveStudentApplicationDisplayState({ ...official, status: 'recognized' }).homeScenario, 'state_k_recognized');
  assert.equal(resolveStudentApplicationDisplayState({ ...official, status: 'draft' }).submissionState, 'under_review');
});
