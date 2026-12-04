import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isCollectiveCityEligible, isWhiteBirdCityEligible } from '../staff/programCityEligibility';

test('Tập thể và 9/1 ở cấp đơn vị chưa được tiếp nhận ở Thành phố', () => {
  for (const status of ['pending', 'supplement_requested', 'supplement_returned', 'recommended', 'not_recommended']) {
    assert.equal(isCollectiveCityEligible({ status: 'city_unassigned', schoolReview: { status } }), false);
    assert.equal(isWhiteBirdCityEligible({ status: 'submitted', schoolReview: { status } }), false);
  }
  assert.equal(isCollectiveCityEligible({ status: 'submitted_for_unit_confirmation' }), false);
  assert.equal(isCollectiveCityEligible({ status: 'returned_for_correction' }), false);
  assert.equal(isWhiteBirdCityEligible({ status: 'draft' }), false);
});

test('Thành phố tiếp tục xử lý hồ sơ cũ và tiếp nhận hồ sơ mới đã chốt đợt', () => {
  const forwarded = { status: 'forwarded', forwardingBatchId: 'batch-1' };
  assert.equal(isCollectiveCityEligible({ status: 'city_unassigned', schoolReview: forwarded }), true);
  assert.equal(isWhiteBirdCityEligible({ status: 'submitted', schoolReview: forwarded }), true);
  assert.equal(isCollectiveCityEligible({ status: 'school_review', schoolReview: forwarded }), false);
  assert.equal(isWhiteBirdCityEligible({ status: 'submitted', schoolReview: { status: 'forwarded' } }), false);
  assert.equal(isCollectiveCityEligible({ status: 'city_supplement_returned' }), true);
  assert.equal(isCollectiveCityEligible({ status: 'unit_confirmed_and_forwarded' }), true);
  assert.equal(isWhiteBirdCityEligible({ status: 'recognized' }), true);
});
