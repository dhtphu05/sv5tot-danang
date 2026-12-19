import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { EvidenceExplanationPanel, ExplanationResponse } from '../staff/components/school/EvidenceExplanationPanel';
import { explanationBlocksCommittee, type ExplanationDetail } from '../staff/components/school/useSchoolCityExplanations';
import { sameExplanationAttempt, type SchoolCityExplanation } from '../staff/components/school/schoolCityExplanationApi';

const item: SchoolCityExplanation = {
  id: 'ask', track: 'INDIVIDUAL', applicationId: 'app', evidenceId: 'file1', criterionCode: 'ETHICS',
  declarationId: 'd1', requirementId: 'r', submittedRevision: 3, forwardingBatchId: 'batch', unitName: 'Đơn vị mẫu',
  fileName: 'proof.pdf', status: 'REQUESTED', canRespond: true, canResolve: false, question: 'Làm rõ <b>thời gian</b>',
  requestedAt: '2026-12-18T01:00:00Z', closesAt: '2099-12-24T16:59:00Z',
};

const detail = {
  actorId: 'city', track: item.track, applicationId: item.applicationId,
  capabilities: { enabled: true, canRequest: true, opensAt: item.requestedAt, closesAt: item.closesAt,
    submittedRevision: 3, forwardingBatchId: 'batch', unitName: item.unitName },
  items: [{ ...item, canRespond: false }],
  writes: { busy: false }, reload() {},
} as ExplanationDetail;
const panel = (current: ExplanationDetail, file = 'file1', declaration = 'd1') =>
  renderToStaticMarkup(createElement(EvidenceExplanationPanel, {
    detail: current, evidenceId: file, declarationId: declaration, criterionCode: 'ETHICS', requirementId: 'r',
  }));

test('city binds questions to the exact file occurrence, never to its name or the first declaration', () => {
  assert.match(panel(detail), /Làm rõ &lt;b&gt;/);
  assert.doesNotMatch(panel(detail), /Gửi yêu cầu|Gửi giải trình/);
  for (const markup of [panel(detail, 'file2'), panel(detail, 'file1', 'd2')]) {
    assert.doesNotMatch(markup, /Làm rõ/);
    assert.match(markup, /Yêu cầu giải trình/);
  }
  assert.equal(panel({ ...detail, capabilities: undefined, items: [] }), '');
});

test('reply is text only, limited to school permission; city can close unanswered expired requests', () => {
  const render = (overrides: Partial<SchoolCityExplanation>) => renderToStaticMarkup(createElement(ExplanationResponse,
    { item: { ...item, ...overrides }, actorId: 'actor', onSaved() {} }));
  assert.match(render({}), /Gửi giải trình/);
  assert.doesNotMatch(render({}), /type="file"|<b>thời gian/);
  assert.doesNotMatch(render({ canRespond: false }), /textarea/);
  assert.match(render({ canRespond: false, canResolve: true, status: 'EXPIRED' }), /Đánh dấu đã xử lý/);
});

test('only unresolved requests block completion and retry keys belong to a specific action', () => {
  for (const status of ['REQUESTED', 'EXPIRED', 'RESPONDED', 'RESOLVED'] as const) {
    assert.equal(explanationBlocksCommittee({ ...detail, items: [{ ...item, status }] }), status !== 'RESOLVED');
  }
  assert.equal(explanationBlocksCommittee({ ...detail, items: [] }), false);
  const attempt = sameExplanationAttempt(null, ['a', 'nội dung']);
  assert.equal(sameExplanationAttempt(attempt, ['a', 'nội dung']).requestId, attempt.requestId);
  assert.notEqual(sameExplanationAttempt(attempt, ['b', 'nội dung']).requestId, attempt.requestId);
});
