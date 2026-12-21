import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertProgramCityUpdate, assertProgramCityWrite } from '../../src/modules/domainPortal/programCityRecall';

test('officers can regrade a recalled application but cannot decide or directly reopen it', () => {
  const open = { status: 'city_in_review', cityRecallId: 'new' };
  const pending = { ...open, status: 'city_review_completed' };
  const decided = { ...pending, status: 'finalized', committeeOutcome: 'recognized' };
  const grade = (incoming: object) => assertProgramCityUpdate(open, incoming, 'CITY_OFFICER');
  assert.doesNotThrow(() => grade(pending));
  assert.throws(() => grade({ ...pending, cityRecallId: 'old' }));
  assert.throws(() => grade(decided));
  assert.throws(() => assertProgramCityUpdate(pending, open, 'CITY_OFFICER'));
  assert.throws(() => assertProgramCityUpdate(pending, open, 'CITY_COMMITTEE'));
  assert.doesNotThrow(() => assertProgramCityUpdate(decided, { ...pending, status: 'committee_pending' }, 'CITY_COMMITTEE'));
  assert.throws(() => assertProgramCityWrite(pending, 'new', 'publish'));
  assert.throws(() => assertProgramCityWrite({ ...decided, status: 'published' }, 'new', 'reopenDecision'));
});
