import React, { useContext } from 'react';
import { Sparkles } from 'lucide-react';
import { canRetryCityAi, CityAiContext, isCityAiMatch, type CityAiItem, type CityAiReview } from './CityAiReview';

const criterionNames: Record<string, string> = {
  ETHICS: 'Đạo đức tốt', ACADEMIC: 'Học tập tốt', PHYSICAL: 'Thể lực tốt',
  VOLUNTEER: 'Tình nguyện tốt', INTEGRATION: 'Hội nhập tốt', OTHER_ACHIEVEMENTS: 'Thành tích khác',
};
const pauseMessages = {
  BUDGET: 'AI tạm dừng do đã hết ngân sách.',
  PROVIDER: 'AI tạm dừng do dịch vụ chưa sẵn sàng.',
  WORKER: 'AI tạm dừng do tiến trình nền chưa hoạt động.',
};

function FileResult({ item, paused }: { item: CityAiItem; paused: boolean }) {
  if (item.status === 'PENDING') return <span>{paused ? 'Chờ AI hoạt động trở lại' : 'Đang xử lý'}</span>;
  if (item.status === 'FAILED' || !item.result) return <span className="text-[#9A4300]">Chưa đọc được tệp</span>;
  const matches = isCityAiMatch(item);
  const summary = !matches && item.result.preliminaryStatus === 'preliminary_meets'
    ? 'Cần đối chiếu trực tiếp với tệp gốc.' : item.result.summary;
  return <span><strong>{matches ? 'Khớp sơ bộ' : 'Cần kiểm tra thêm'}</strong> · {summary}</span>;
}

export function CityAiFile({ criterionCode, evidenceId, requirementId, declarationId }: {
  criterionCode: string; evidenceId: string; requirementId?: string; declarationId?: string;
}) {
  const { data } = useContext(CityAiContext);
  const matches = data?.items.filter(entry => entry.criterionCode === criterionCode && entry.evidenceId === evidenceId &&
    (data.track !== 'INDIVIDUAL' || (entry.requirementId === requirementId && entry.declarationId === declarationId)));
  if (matches?.length !== 1) return null;
  const item = matches[0];
  return <div className="rounded-lg border border-[#DCE7EE] bg-[#F4F9FC] p-3 text-[13px] text-[#334E68] break-words">
    <div className="font-semibold text-[#0D658F]">AI tham khảo</div>
    <FileResult item={item} paused={Boolean(data?.pauseReason)} />
  </div>;
}

const actionClass = 'rounded-md border border-[#B9D8E9] bg-white px-2.5 py-1 font-semibold text-[#0D658F] hover:bg-[#EAF6FC] disabled:opacity-60';

export function CityAiPanel({ review }: { review: CityAiReview }) {
  const { data, loading, error, retrying, refresh } = review;
  if (!loading && !error && !data?.total) return null;
  return (
    <section aria-label="Đánh giá AI sơ bộ" className="rounded-lg border border-[#DCE7EE] bg-white px-4 py-3 text-[13px] text-[#334E68]">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <span className="inline-flex items-center gap-1.5 font-semibold text-[#0D658F]">
          <Sparkles aria-hidden size={15} /> AI đọc minh chứng
        </span>
        <span role="status">
          {loading && 'Đang tải kết quả…'}
          {error && 'Chưa tải được kết quả AI. Bạn vẫn có thể thẩm định.'}
          {data && <>Đã phân tích {data.ready}/{data.total} minh chứng
            {data.pending > 0 && <> · {data.pending} {data.pauseReason ? 'đang chờ' : 'đang xử lý'}</>}
            {data.failed > 0 && <span className="text-[#9A4300]"> · {data.failed} tệp lỗi</span>}
          </>}
          {data?.pauseReason && <span className="block text-[#9A4300]">
            {pauseMessages[data.pauseReason]} Bạn vẫn có thể thẩm định.
          </span>}
        </span>
        {error && <button type="button" className={actionClass} onClick={() => refresh()}>Tải lại</button>}
        {canRetryCityAi(data) && <button type="button" className={actionClass} disabled={retrying}
          onClick={() => refresh(true)}>{retrying ? 'Đang gửi…' : 'Thử lại tệp lỗi'}</button>}
        {data && <span className="ml-auto text-xs text-[#526B7C]">Chỉ tham khảo. Cán bộ quyết định kết quả.</span>}
      </div>
      {data && <details className="mt-1.5">
        <summary className="w-fit cursor-pointer font-medium text-[#0D658F]">Xem kết quả từng minh chứng</summary>
        <ul className="mt-2 max-h-72 divide-y divide-[#E4EDF3] overflow-auto">
          {data.items.map((item, index) => (
            <li key={index} className="grid gap-x-3 gap-y-1 py-2 md:grid-cols-[9rem_1fr_1.5fr] [overflow-wrap:anywhere]">
              <span className="font-semibold">{criterionNames[item.criterionCode] || item.criterionCode}</span>
              <span>{item.fileName}</span>
              <FileResult item={item} paused={Boolean(data?.pauseReason)} />
            </li>
          ))}
        </ul>
      </details>}
    </section>
  );
}
