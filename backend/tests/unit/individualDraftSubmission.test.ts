import assert from 'node:assert/strict';
import { test } from 'node:test';
import { syncStaffRecordFromStudentApplication } from '../../src/modules/domainPortal/domainPortal.individual.sync';
import { persistFirstIndividualSubmission } from '../../src/modules/domainPortal/domainPortal.individual.submission';
import { portalState } from '../../src/modules/domainPortal/domainPortal.state';

test('saving a draft with declarations does not create a school review record', () => {
  const applicationId = 'APP-2026-DN-reload-draft-test';
  const draft = {
    applicationId,
    status: 'draft',
    reviewStage: 'SCHOOL',
    schoolPreliminaryStatus: 'school_not_submitted',
    criteria: [{ id: 'academic', requirements: [{
      id: 'academic-gpa', declarations: [{ id: 'draft-grade', value: '3.5' }],
    }] }],
  };
  try {
    assert.equal(syncStaffRecordFromStudentApplication(draft, { createIfMissing: true }), null);
    assert.equal(portalState.individualStaffRecords.some((record) => record.applicationId === applicationId), false);
  } finally {
    portalState.individualStaffRecords = portalState.individualStaffRecords.filter((record) => record.applicationId !== applicationId);
  }
});

test('offline submission uses the existing official snapshot on a retry', async () => {
  const applicationId = 'APP-2026-DN-reload-offline-test';
  const actor = {
    id: 'student-reload-offline', name: 'Sinh viên mẫu', email: 'reload-offline@example.test',
    role: 'STUDENT', authenticated: true,
  };
  const draft = {
    applicationId,
    status: 'draft',
    student: { studentId: 'reload-offline-test', fullName: actor.name, email: actor.email },
    criteria: [],
  };
  const submitted = await persistFirstIndividualSubmission(applicationId, draft, draft, null, actor);
  assert.equal(submitted.created, true);
  assert.ok(submitted.staff);
  assert.equal(submitted.application.status, 'under_review');
  assert.equal(submitted.application.submittedToSchoolAt, submitted.submittedAt.toISOString());
  const retried = await persistFirstIndividualSubmission(applicationId, draft, submitted.application, submitted.staff, actor);
  assert.equal(retried.created, false);
  assert.deepEqual(retried.application, submitted.application);
});
