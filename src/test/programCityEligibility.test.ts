import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CollectiveOfficerReviewWorkspace } from '../staff/components/review/CollectiveOfficerReviewWorkspace';
import { DEMO_ASSIGNED_COLLECTIVE_APPLICATION } from '../staff/collective/collectiveFixtures';
import {
  isCollectiveCityEligible,
  isCollectiveWaitingForSchoolTransfer,
  isWhiteBirdCityEligible,
  isWhiteBirdWaitingForSchoolTransfer,
} from '../staff/programCityEligibility';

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

test('Hồ sơ Tập thể và 9/1 chờ chuyển chỉ được tra cứu khi API xác nhận', () => {
  const pending = { status: 'school_review', cityReviewReadOnly: true };
  for (const check of [isCollectiveWaitingForSchoolTransfer, isWhiteBirdWaitingForSchoolTransfer]) {
    assert.equal(check(pending), true);
    assert.equal(check({ status: 'school_review' }), false);
    assert.equal(check({ ...pending, status: 'draft' }), false);
  }
  assert.equal(isCollectiveWaitingForSchoolTransfer({ ...pending, status: 'returned_for_correction' }), true);
  assert.equal(isWhiteBirdWaitingForSchoolTransfer({ ...pending, status: 'returned_for_correction' }), false);
  assert.equal(isCollectiveCityEligible({ ...pending, status: 'city_unassigned' }), false);
  assert.equal(isWhiteBirdCityEligible({ ...pending, status: 'submitted' }), false);
});

test('Bàn xem hồ sơ Tập thể chờ chuyển vẫn hiển thị kê khai và ẩn thao tác thẩm định', () => {
  const pending = renderToStaticMarkup(createElement(CollectiveOfficerReviewWorkspace, {
    application: { ...DEMO_ASSIGNED_COLLECTIVE_APPLICATION, status: 'school_review', cityReviewReadOnly: true },
    onBackToQueue() {},
  }));
  assert.match(pending, /Chờ Trường chuyển giao/);
  assert.match(pending, /Thông tin kê khai từ Tập thể/);
  assert.match(pending, /Tài liệu &amp; Minh chứng đính kèm/);
  assert.doesNotMatch(pending, /Bắt đầu xét hồ sơ|Hoàn tất xét hồ sơ tập thể|Gợi ý đối soát AI|Lưu kết quả xét/);

  const forwarded = renderToStaticMarkup(createElement(CollectiveOfficerReviewWorkspace, {
    application: DEMO_ASSIGNED_COLLECTIVE_APPLICATION,
    onBackToQueue() {},
  }));
  assert.match(forwarded, /Bắt đầu xét hồ sơ/);
});
