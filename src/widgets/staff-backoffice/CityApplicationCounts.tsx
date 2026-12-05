import React, { useEffect, useState } from 'react';
import { apiRequest } from '../../shared/api/httpClient';

interface Counts {
  created: number;
  draft: number;
  submitted: number;
}

interface ApplicationCounts {
  individual: Counts;
  whiteBird: Counts;
  collective: Counts;
}

type LoadState =
  | { status: 'loading' }
  | { status: 'loaded'; counts: ApplicationCounts }
  | { status: 'error' };

const numberFormat = new Intl.NumberFormat('vi-VN');

export function CityApplicationCountsTable({ counts }: { counts: ApplicationCounts }) {
  const rows = [
    { label: 'Sinh viên 5 tốt – Cá nhân', ...counts.individual },
    { label: 'Giải thưởng 9/1', ...counts.whiteBird },
    { label: 'Tập thể Sinh viên 5 tốt', ...counts.collective },
  ];
  const totalCreated = rows.reduce((sum, row) => sum + row.created, 0);
  const totalDraft = rows.reduce((sum, row) => sum + row.draft, 0);
  const totalSubmitted = rows.reduce((sum, row) => sum + row.submitted, 0);

  return (
    <div className="overflow-x-auto rounded-[6px] border border-[#DFE5EC] bg-white">
      <table
        aria-label="Số lượng hồ sơ theo loại"
        className="w-full border-collapse text-left text-[12.5px] text-[#1E293B] [&_td]:px-3 [&_td]:py-2.5 [&_td]:text-right [&_td]:tabular-nums [&_th]:px-3 [&_th]:py-2.5"
      >
        <thead className="bg-[#F8FAFC] whitespace-nowrap">
          <tr>
            <th scope="col">Loại hồ sơ</th>
            <th scope="col" className="text-right">Đã tạo</th>
            <th scope="col" className="text-right">Bản nháp</th>
            <th scope="col" className="text-right">Đã nộp</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ label, created, draft, submitted }) => (
            <tr key={label} className="border-t border-[#DFE5EC] even:bg-[#F8FAFC]">
              <th scope="row" className="font-medium">{label}</th>
              <td>{numberFormat.format(created)}</td>
              <td>{numberFormat.format(draft)}</td>
              <td>{numberFormat.format(submitted)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot className="border-t border-[#DFE5EC] bg-[#F8FAFC] font-bold">
          <tr>
            <th scope="row">Tổng</th>
            <td>{numberFormat.format(totalCreated)}</td>
            <td>{numberFormat.format(totalDraft)}</td>
            <td>{numberFormat.format(totalSubmitted)}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

export function CityApplicationCounts() {
  const [state, setState] = useState<LoadState>({ status: 'loading' });

  useEffect(() => {
    let mounted = true;
    apiRequest<{ data: ApplicationCounts }>('/api/v2/city-workflow/application-counts')
      .then(({ data }) => {
        if (mounted) setState({ status: 'loaded', counts: data });
      })
      .catch(() => {
        if (mounted) setState({ status: 'error' });
      });
    return () => {
      mounted = false;
    };
  }, []);

  return (
    <section className="space-y-3">
      <h2 className="text-[15.5px] font-extrabold text-[#0F172A]">
        Thống kê hồ sơ toàn hệ thống
      </h2>
      {state.status === 'loading' && <p role="status">Đang tải số liệu…</p>}
      {state.status === 'error' && <p role="alert">Chưa tải được số liệu hồ sơ.</p>}
      {state.status === 'loaded' && <CityApplicationCountsTable counts={state.counts} />}
    </section>
  );
}
