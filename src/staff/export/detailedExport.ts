import { apiRequest, getApiActorContext } from '../../shared/api/httpClient';
import type { StaffUser } from '../types';
import { generateXlsxBinary, triggerBrowserDownload } from './exportGenerators';

export class DetailedExportError extends Error {}

export function column(key: string, label: string, excelWidth = 32) {
  return { key, label, excelWidth };
}

export function numbered(lines: Array<string | undefined>) {
  return lines.map(line => scalar(line)).filter(Boolean).map((line, i) => `${i + 1}. ${line}`).join('\n');
}

export function scalar(value: unknown) {
  return typeof value === 'number' || typeof value === 'string' ? String(value).trim() : '';
}

export function records<T extends object>(items?: T[]): T[] {
  return Array.isArray(items) ? items.filter(item => item && typeof item === 'object' && !Array.isArray(item)) : [];
}

export function field(label: string, value?: string | number) {
  const text = scalar(value);
  return text ? `${label}: ${text}` : undefined;
}

const incomplete = 'Chưa xét đủ';
const waiting = 'Chờ chuyển giao';
const completed = (passed: number, total: number) => `Đạt ${passed} trên ${total}`;

export function cityResult(readOnly: boolean | undefined, results: Array<{ name: string; outcome?: 'pass' | 'fail' }>) {
  if (readOnly) return { group: waiting, progress: 'Chờ trường chuyển giao', failed: '' };
  const total = results.length;
  const passed = results.filter(item => item.outcome === 'pass').length;
  const failed = results.filter(item => item.outcome === 'fail').map(item => item.name);
  const reviewed = passed + failed.length;
  return {
    group: reviewed === total ? completed(passed, total) : incomplete,
    progress: reviewed === total ? `Đạt ${passed}/${total}` : `Đã xét ${reviewed}/${total} · ${passed} đạt`,
    failed: failed.join('\n'),
  };
}

export function detailedWorkbook(
  label: string, totals: number[], columns: ReturnType<typeof column>[],
  rows: Array<{ group: string; applicationId: string } & Record<string, unknown>>,
  exporter: StaffUser, schoolYear?: string
) {
  if (exporter.primaryRole !== 'CITY_OFFICER') throw new DetailedExportError('Bạn không có quyền xuất danh sách này.');
  for (const row of rows) {
    for (const col of columns) {
      if (String(row[col.key] ?? '').length > 32767) {
        throw new DetailedExportError(`Hồ sơ ${row.applicationId} có phần ${col.label} vượt giới hạn 32.767 ký tự của một ô Excel.`);
      }
    }
  }
  const groups = totals.flatMap(total => Array.from({ length: total + 1 }, (_, i) => completed(total - i, total)));
  return generateXlsxBinary({
    report: { label: `Hồ sơ ${label} và nội dung kê khai` },
    columns, rows, exporter, schoolYear,
    groupSheets: [...groups, incomplete, waiting].map(name => ({ name, rows: rows.filter(row => row.group === name) })),
    scopeLabel: `Tất cả hồ sơ ${label} cán bộ Thành phố được xem`,
    filterSummaryLabel: 'Toàn bộ danh sách, chia theo kết luận từng tiêu chí cấp Thành phố',
    exportedAt: new Date().toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' }),
  });
}

export async function loadPortalRows<T>(path: string): Promise<T[]> {
  const response = await apiRequest<{ data: T[]; count: number }>(`/api/v2/portal/${path}`);
  if (!Array.isArray(response.data) || response.data.length !== response.count) {
    throw new DetailedExportError('Chưa tải đủ danh sách hồ sơ. Vui lòng thử lại.');
  }
  return response.data;
}

export async function downloadDetailedExcel<T>(
  exporter: StaffUser, schoolYear: string, filePrefix: string,
  load: () => Promise<T[]>, build: (rows: T[], user: StaffUser, year: string) => Uint8Array
) {
  const actor = getApiActorContext();
  if (actor?.role !== 'CITY_OFFICER' || exporter.primaryRole !== 'CITY_OFFICER' || actor.userId !== exporter.id) {
    throw new DetailedExportError('Bạn không có quyền xuất danh sách này.');
  }
  const rows = await load();
  const current = getApiActorContext();
  if (current?.role !== actor.role || current.userId !== actor.userId || current.token !== actor.token) {
    throw new DetailedExportError('Phiên đăng nhập đã thay đổi.');
  }
  if (!rows.length) throw new DetailedExportError('Chưa có hồ sơ để xuất.');
  const bytes = build(rows, exporter, schoolYear);
  const blob = new Blob([bytes.buffer as ArrayBuffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const date = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Ho_Chi_Minh' });
  triggerBrowserDownload(blob, `${filePrefix}_DayDu_${date}.xlsx`);
}
