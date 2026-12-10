import React from 'react';
import type { UnitAmendmentNoticeData } from '../unitAmendmentTypes';

const labels: Record<string, string> = {
  ethics: 'Đạo đức tốt',
  academic: 'Học tập tốt',
  physical: 'Thể lực tốt',
  volunteer: 'Tình nguyện tốt',
  integration: 'Hội nhập tốt',
  'other-achievements': 'Thành tích khác',
};

const vietnamDateTime = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh',
  dateStyle: 'short',
  timeStyle: 'short',
});

export function UnitAmendmentNotice({ amendment }: { amendment?: UnitAmendmentNoticeData | null }) {
  if (!amendment) return null;
  const published = new Date(amendment.publishedAt);
  const criteria = amendment.criteria.map((code) => labels[code] ?? code).join(', ');
  return (
    <aside role="status" className="rounded-xl border border-[#BBD9EB] bg-[#F1F8FC] p-3 text-sm text-[#234859]">
      <p className="font-semibold">{amendment.unitName} đã bổ sung hồ sơ</p>
      <p className="mt-1">
        {criteria}
        {Number.isFinite(published.getTime()) && <> · {vietnamDateTime.format(published)}</>}
      </p>
      {amendment.closedRequestIds.length > 0 && <p className="mt-1">Yêu cầu bổ sung · Đơn vị đã xử lý</p>}
    </aside>
  );
}
