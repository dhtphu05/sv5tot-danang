import { useEffect, useRef, useState } from 'react';
import { EXPLANATION_STATUS_LABELS, type SchoolCityExplanation } from '../school/schoolCityExplanationApi';
import type { ExplanationDetail } from '../school/useSchoolCityExplanations';

interface Props {
  detail: ExplanationDetail;
  onInspect: (item: SchoolCityExplanation) => boolean;
}

export function ReviewExplanationNotice({ detail, onInspect }: Props) {
  const opened = useRef<string | null>(null);
  const [missing, setMissing] = useState(false);
  const pending = detail.items.filter((item) => item.status !== 'RESOLVED');
  const focus = detail.focusItem;
  useEffect(() => {
    if (!focus || opened.current === focus.id) return;
    opened.current = focus.id;
    setMissing(!onInspect(focus));
  }, [focus, onInspect]);

  if (detail.error) {
    return (
      <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
        {detail.error}{' '}
        <button type="button" className="font-semibold underline" onClick={() => detail.reload()}>Thử lại</button>
      </p>
    );
  }
  if (!pending.length && !missing) return null;
  return (
    <section className="space-y-2 rounded-lg border border-sky-200 bg-sky-50 p-3 text-sm text-[#075985]">
      {missing && <p role="alert">Không tìm thấy đúng minh chứng trên phiên bản hồ sơ này. Vui lòng tải lại hồ sơ.</p>}
      {pending.length > 0 && <>
        <p className="font-semibold">Còn {pending.length} yêu cầu giải trình cần xử lý trước khi trình Hội đồng</p>
        <div className="flex flex-wrap gap-2">
          {pending.map((item, index) => (
            <button key={item.id} type="button" onClick={() => setMissing(!onInspect(item))}
              className="max-w-full truncate rounded-md border border-sky-200 bg-white px-2 py-1 text-xs hover:underline">
              {index + 1}. {item.contextLabel || item.criterionCode} · {item.fileName} · {item.status === 'RESPONDED' ? 'Xem phản hồi' : EXPLANATION_STATUS_LABELS[item.status]}
            </button>
          ))}
        </div>
      </>}
    </section>
  );
}
