import assert from 'node:assert/strict';
import test from 'node:test';
import type { AuthenticatedActor } from '../../src/modules/authorization/authorization.types';
import type { RevisionTx } from '../../src/modules/applicationRevisions/revisionTypes';
import { assertExplanationAccess, canReviewExplanation, requireExplanationActor, type ExplanationActor } from '../../src/modules/schoolCityExplanations/authorization';

const city: ExplanationActor = { id: 'city', name: 'Cán bộ', email: 'city@example.test', role: 'CITY_OFFICER', unitId: null };
const school: ExplanationActor = { ...city, id: 'school', unitId: 'unit-a', role: 'SCHOOL_OFFICER' };

test('Shared city review queue, only the forwarding school may read or answer', () => {
  assert.equal(canReviewExplanation(city), true);
  assert.equal(canReviewExplanation(school), false);
  assert.doesNotThrow(() => assertExplanationAccess(city, { unitId: 'unit-a' }));
  assert.doesNotThrow(() => assertExplanationAccess(school, { unitId: 'unit-a' }));
  assert.throws(() => assertExplanationAccess(school, { unitId: 'unit-b' }), /phạm vi/);
});

test('No other active role gives access to the exchange, including a user with a second role', async () => {
  for (const activeRole of ['CITY_MANAGER', 'CITY_COMMITTEE', 'ADMIN', 'COLLECTIVE_PREPARER', 'STUDENT'] as const) {
    const actor = { activeRole, roles: [activeRole, 'CITY_OFFICER'] } as AuthenticatedActor;
    await assert.rejects(() => requireExplanationActor({} as RevisionTx, actor), (err: Error & { status: number }) => err.status === 403);
  }
});
