import assert from 'node:assert/strict';
import { test } from 'node:test';
import { backendServicesAdapter } from '../entities/services/backendAdapter';

const decision = {
  applicationId: 'pending-committee',
  outcome: 'not_recognized',
  internalNote: 'Đã đối chiếu hồ sơ',
  actor: { id: 'member', name: 'Hội đồng', role: 'CITY_COMMITTEE' },
} as const;

test('committee decisions send the cycle shown when reviewing the dossier, with zero for legacy records', async t => {
  const sent: number[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const { expectedCityReviewCycle, outcome } = JSON.parse(String(init.body));
    sent.push(expectedCityReviewCycle);
    return Response.json({ success: true, data: {
      applicationId: decision.applicationId,
      cityReviewCycle: expectedCityReviewCycle,
      finalResultSummary: { outcome },
    } });
  });
  const service = backendServicesAdapter.committeeDecision;
  await service.recordIndividualDecision(decision);
  await service.recordIndividualDecision({ ...decision, expectedCityReviewCycle: 2 });
  assert.deepEqual(sent, [0, 2]);
});

test('a stale committee decision cannot be displayed as saved after recall', async t => {
  const message = 'Hồ sơ đã được thu hồi để thẩm định lại.';
  const service = backendServicesAdapter.committeeDecision;
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    success: false, code: 'CITY_REVIEW_RECALLED', message,
  }, { status: 409 }));
  await assert.rejects(service.recordIndividualDecision(decision), { status: 409, message });
});

test('a successful HTTP response must confirm the same dossier, cycle and decision', async t => {
  const confirmed = { applicationId: decision.applicationId, finalResultSummary: { outcome: decision.outcome } };
  const service = backendServicesAdapter.committeeDecision;
  for (const data of [
    { ...confirmed, applicationId: 'other' },
    { ...confirmed, cityReviewCycle: 1 },
    { ...confirmed, finalResultSummary: null },
    { ...confirmed, finalResultSummary: { outcome: 'recognized' } },
  ]) {
    const request = t.mock.method(globalThis, 'fetch', async () => Response.json({ success: true, data }));
    await assert.rejects(service.recordIndividualDecision(decision), /chưa xác nhận/);
    request.mock.restore();
  }
});
