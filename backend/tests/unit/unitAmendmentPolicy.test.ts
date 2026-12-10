import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { unitAmendmentBlockReason, assertUnitAmendmentRequestSelection } from '../../src/modules/unitAmendments/unitAmendmentPolicy';

describe('unit amendment policy', () => {
  const opened = new Date('2026-12-04T00:00:00+07:00');
  const closed = new Date('2026-12-15T23:59:59.999+07:00');
  const season = {
    isActive: true,
    schoolReviewStartAt: opened,
    schoolReviewEndAt: closed,
    individualSubmissionStart: new Date('2026-11-04T00:00:00+07:00'),
    schoolForwardingDeadline: new Date('2026-12-16T00:00:00+07:00'),
  };

  it('uses the T02 bounds even when initial submission windows have closed', () => {
    assert.equal(unitAmendmentBlockReason(true, season, new Date('2026-12-12T00:00:00+07:00')), null);
    assert.equal(unitAmendmentBlockReason(true, season, closed), null);
    assert.equal(unitAmendmentBlockReason(true, season, new Date(closed.getTime() + 1)), 'UNIT_AMENDMENT_T02_CLOSED');
    assert.equal(unitAmendmentBlockReason(true, season, new Date(opened.getTime() - 1)), 'UNIT_AMENDMENT_T02_CLOSED');
    assert.equal(unitAmendmentBlockReason(true, { ...season, isActive: false }, opened), 'UNIT_AMENDMENT_T02_CLOSED');
    assert.equal(unitAmendmentBlockReason(true, null, opened), 'UNIT_AMENDMENT_T02_CLOSED');
  });

  it('protects a concluded or forwarded dossier while T02 is still open', () => {
    assert.equal(unitAmendmentBlockReason(false, season, opened), 'UNIT_AMENDMENT_REVIEW_LOCKED');
  });

  it('closes only requests that are both explicitly selected and currently open on this dossier', () => {
    const open = [{ id: 'request-one', criteria: ['TT01', 'TT02'] }, { id: 'request-two', criteria: ['TT03'] }];
    assert.deepEqual(assertUnitAmendmentRequestSelection(open, []), []);
    assert.deepEqual(assertUnitAmendmentRequestSelection(open, ['request-two']), [open[1]]);
    assert.throws(() => assertUnitAmendmentRequestSelection(open, ['wrong-request']), { code: 'UNIT_AMENDMENT_SUPPLEMENT_CONFLICT' });
    assert.throws(() => assertUnitAmendmentRequestSelection(open, ['request-two', 'request-two']), { code: 'UNIT_AMENDMENT_SUPPLEMENT_CONFLICT' });
  });
});
