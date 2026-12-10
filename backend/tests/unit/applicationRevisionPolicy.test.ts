import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { canUseApplicationRevision, getRevisionWindowReason } from '../../src/modules/applicationRevisions/revisionPolicy';

describe('submitted application revision policy', () => {
  it('requires an exact track, season and school unit match in an explicit allowlist', () => {
    const requested = { track: 'collective' as const, seasonId: 'season-1', unitId: 'unit-udn' };
    assert.equal(canUseApplicationRevision(undefined, requested), false);
    assert.equal(canUseApplicationRevision('collective:*:unit-udn', requested), false);
    assert.equal(canUseApplicationRevision('individual:season-1:unit-udn; collective:season-1:unit-udn ', requested), true);
    assert.equal(canUseApplicationRevision('collective:season-2:unit-udn', requested), false);
    assert.equal(canUseApplicationRevision('collective:season-1:unit-other', requested), false);
  });

  it('uses T01 for individual applications and T04 for both programmes', () => {
    const season = {
      isActive: true,
      individualSubmissionStart: new Date('2026-11-01T00:00:00Z'),
      individualSubmissionEnd: new Date('2026-11-30T13:00:00Z'),
      collectiveSubmissionStart: new Date('2026-11-01T00:00:00Z'),
      collectiveSubmissionEnd: new Date('2026-12-06T13:00:00Z'),
    };
    const afterT01 = new Date('2026-12-01T00:00:00Z');
    assert.equal(getRevisionWindowReason('individual', season, afterT01), 'INDIVIDUAL_SUBMISSION_WINDOW_CLOSED');
    assert.equal(getRevisionWindowReason('white-bird', season, afterT01), null);
    assert.equal(getRevisionWindowReason('collective', season, season.collectiveSubmissionEnd), null);
    assert.equal(getRevisionWindowReason('collective', season, new Date('2026-12-06T13:00:00.001Z')), 'COLLECTIVE_SUBMISSION_WINDOW_CLOSED');
    assert.equal(getRevisionWindowReason('white-bird', { ...season, isActive: false }, afterT01), 'INACTIVE_SEASON');
    assert.equal(getRevisionWindowReason('individual', null, afterT01), 'INACTIVE_SEASON');
  });
});
