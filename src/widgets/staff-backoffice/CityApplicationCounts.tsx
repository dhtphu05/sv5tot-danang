import React, { useEffect, useState } from 'react';
import { apiRequest } from '../../shared/api/httpClient';

interface Counts {
  created: number;
  draft: number;
  submitted: number;
}

const applicationTracks = [
  { key: 'individual', label: 'Sinh viên 5 tốt – Cá nhân' },
  { key: 'whiteBird', label: 'Giải thưởng 9/1' },
  { key: 'collective', label: 'Tập thể Sinh viên 5 tốt' },
] as const;

type ApplicationTrack = (typeof applicationTracks)[number]['key'];
type TrackCounts = Record<ApplicationTrack, Counts>;
type UnitCounts = TrackCounts & { unitId: string | null; unitName: string };
type ApplicationCounts = TrackCounts & { byUnit?: UnitCounts[] };
type CountsRow = Counts & { key: string; label: string };

type LoadState =
  | { status: 'loading' }
  | { status: 'loaded'; counts: ApplicationCounts }
  | { status: 'error' };

const numberFormat = new Intl.NumberFormat('vi-VN');

function sumCounts(counts: Counts[]): Counts {
  return counts.reduce((total, row) => ({
    created: total.created + row.created,
    draft: total.draft + row.draft,
    submitted: total.submitted + row.submitted,
  }), { created: 0, draft: 0, submitted: 0 });
}

function ApplicationCountsTable({ rows, label, rowHeading }: {
  rows: CountsRow[];
  label: string;
  rowHeading: string;
}) {
  const total = sumCounts(rows);

  return (
    <div className="overflow-x-auto rounded-[6px] border border-[#DFE5EC] bg-white">
      <table
        aria-label={label}
        className="w-full border-collapse text-left text-[12.5px] text-[#1E293B] [&_td]:px-3 [&_td]:py-2.5 [&_td]:text-right [&_td]:tabular-nums [&_th]:px-3 [&_th]:py-2.5"
      >
        <thead className="bg-[#F8FAFC] whitespace-nowrap">
          <tr>
            <th scope="col">{rowHeading}</th>
            <th scope="col" className="text-right">Đã tạo</th>
            <th scope="col" className="text-right">Bản nháp</th>
            <th scope="col" className="text-right">Đã nộp</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ key, label, created, draft, submitted }) => (
            <tr key={key} className="border-t border-[#DFE5EC] even:bg-[#F8FAFC]">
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
            <td>{numberFormat.format(total.created)}</td>
            <td>{numberFormat.format(total.draft)}</td>
            <td>{numberFormat.format(total.submitted)}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

export function CityApplicationCountsTable({ counts }: { counts: TrackCounts }) {
  const rows = applicationTracks.map(({ key, label }) => ({ key, label, ...counts[key] }));
  return <ApplicationCountsTable rows={rows} label="Số lượng hồ sơ theo loại" rowHeading="Loại hồ sơ" />;
}

export function CityUnitApplicationCountsTable({ units, track }: {
  units: UnitCounts[];
  track: ApplicationTrack | 'all';
}) {
  const rows = units.map((unit) => ({
    key: unit.unitId ?? 'unassigned',
    label: unit.unitName,
    ...(track === 'all' ? sumCounts(applicationTracks.map(({ key }) => unit[key])) : unit[track]),
  }));
  return (
    <ApplicationCountsTable
      rows={rows}
      label="Số lượng hồ sơ theo đơn vị sơ tuyển"
      rowHeading="Đơn vị sơ tuyển"
    />
  );
}

function CityUnitApplicationCounts({ units }: { units: UnitCounts[] }) {
  const [track, setTrack] = useState<ApplicationTrack | 'all'>('all');

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-[15.5px] font-extrabold text-[#0F172A]">Thống kê hồ sơ theo đơn vị sơ tuyển</h2>
        <label className="flex flex-wrap items-center gap-2 text-[12.5px] font-semibold text-[#1E293B]">
          <span>Loại hồ sơ</span>
          <select
            className="rounded-[6px] border border-[#DFE5EC] bg-white px-2 py-1.5"
            value={track}
            onChange={(event) => setTrack(event.target.value as ApplicationTrack | 'all')}
          >
            <option value="all">Tất cả</option>
            {applicationTracks.map(({ key, label }) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
      </div>
      {units.length > 0
        ? <CityUnitApplicationCountsTable units={units} track={track} />
        : <p className="text-[12.5px] text-[#64748B]">Chưa có số liệu theo đơn vị.</p>}
    </section>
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
    <div className="space-y-5">
      <section className="space-y-3">
        <h2 className="text-[15.5px] font-extrabold text-[#0F172A]">
          Thống kê hồ sơ toàn hệ thống
        </h2>
        {state.status === 'loading' && <p role="status">Đang tải số liệu…</p>}
        {state.status === 'error' && <p role="alert">Chưa tải được số liệu hồ sơ.</p>}
        {state.status === 'loaded' && <CityApplicationCountsTable counts={state.counts} />}
      </section>
      {state.status === 'loaded' && state.counts.byUnit &&
        <CityUnitApplicationCounts units={state.counts.byUnit} />}
    </div>
  );
}
