import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CollectiveWorkspaceHeader } from '../components/collective/forms/CollectiveWorkspaceHeader';
import {
  cacheWhiteBirdApplication,
  createWhiteBirdApplication,
  getAllWhiteBirdApplications,
  removeWhiteBirdEvidence,
  updateWhiteBirdWB02,
} from '../components/white-bird/whiteBirdStore';
import type { WhiteBirdApplication } from '../components/white-bird/whiteBirdTypes';
import { INITIAL_DEMO_COLLECTIVE_APPLICATION } from '../staff/collective/collectiveFixtures';
import { applyCollectiveRequirementPatch } from '../staff/collective/collectiveOperations';

test('9/1 working copy edits and unlinks evidence without changing the submitted record', () => {
  const initial = createWhiteBirdApplication({
    category: 'TRUYEN_LUA',
    nomineeType: 'INDIVIDUAL',
    nomineeName: 'Sinh viên kiểm thử',
  });
  const evidence = {
    id: 'revision-test-evidence',
    name: 'minh-chung.pdf',
    fileType: 'pdf' as const,
    size: '1 KB',
    status: 'has_evidence' as const,
    uploadedAt: '2026-12-01',
  };
  const submitted: WhiteBirdApplication = {
    ...initial,
    status: 'school_review',
    requirements: {
      ...initial.requirements,
      wb02: { ...initial.requirements.wb02, evidenceFiles: [evidence] },
    },
  };
  cacheWhiteBirdApplication(submitted);

  let workingCopy = submitted;
  const apply = (change: (current: WhiteBirdApplication | null) => WhiteBirdApplication | null) => {
    workingCopy = change(workingCopy) ?? workingCopy;
  };

  assert.equal(updateWhiteBirdWB02(submitted.id, { reportTitle: 'Ghi trực tiếp' }), null);
  updateWhiteBirdWB02(submitted.id, { reportTitle: 'Nội dung đã sửa' }, apply);
  removeWhiteBirdEvidence(submitted.id, 'WB02', evidence.id, apply);
  updateWhiteBirdWB02('different-application', { reportTitle: 'Chỉnh nhầm hồ sơ' }, apply);

  assert.equal(workingCopy.id, submitted.id);
  assert.equal(workingCopy.status, 'school_review');
  assert.equal(workingCopy.requirements.wb02.reportTitle, 'Nội dung đã sửa');
  assert.deepEqual(workingCopy.requirements.wb02.evidenceFiles, []);
  assert.deepEqual(getAllWhiteBirdApplications().find(({ id }) => id === submitted.id), submitted);
});

test('collective working copy updates the shared denominator without modifying the submitted record', () => {
  const submitted = { ...INITIAL_DEMO_COLLECTIVE_APPLICATION, status: 'school_review' as const };
  const revised = applyCollectiveRequirementPatch(submitted, 'tt02', {
    totalMembers: 15.6,
    evidenceFiles: [],
  });

  assert.equal(revised.id, submitted.id);
  assert.equal(revised.status, 'school_review');
  assert.equal(revised.tt02.totalMembers, 15);
  assert.notEqual(revised.tt02, submitted.tt02);
  assert.equal(revised.tt03, submitted.tt03);
  assert.equal(revised.auditHistory, submitted.auditHistory);
  assert.deepEqual(revised.tt02.evidenceFiles, []);
});

test('collective revision header offers only the update action', () => {
  const markup = renderToStaticMarkup(createElement(CollectiveWorkspaceHeader, {
    application: INITIAL_DEMO_COLLECTIVE_APPLICATION,
    status: 'school_review',
    isReadOnly: false,
    statusBadge: { label: 'Chờ sơ tuyển', style: '' },
    onOpenPreSubmit: () => {},
    onOpenResult: () => {},
    revisionAction: { canUpdate: true, submitting: false, onUpdate: () => {} },
  }));

  assert.equal((markup.match(/<button\b/g) ?? []).length, 1);
  assert.match(markup, />Cập nhật</);
  assert.doesNotMatch(markup, /Kiểm tra hồ sơ|Nộp hồ sơ|Gửi bổ sung/);
});
