import React, { useState } from 'react';
import type { RevisionTrack } from '../../../entities/application/revisionEvidence';
import { apiRequest, getApiActorContext } from '../../../shared/api/httpClient';
import { getEvidenceBlobUrl } from '../../demoEvidenceStorage';
import { openProgramDocument } from './programReviewApi';

interface HistoryEntry {
  version: number;
  publishedAt: string;
  actorName: string;
  unitName: string;
  reason: string;
  criteria: string[];
  closedRequests: Array<{ id: string; criteria: string[] }>;
  previousEvidence: Array<{ id: string; name: string }>;
}

const describeError = (error: unknown) => error instanceof Error ? error.message : 'Không đọc được lịch sử bổ sung.';
const dateTime = new Intl.DateTimeFormat('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', dateStyle: 'short', timeStyle: 'short' });

interface UnitAmendmentHistoryProps {
  track: RevisionTrack;
  applicationId: string;
  hasHistory?: boolean;
}

export function UnitAmendmentHistory(props: UnitAmendmentHistoryProps) {
  if (!props.hasHistory) return null;
  return <HistoryPanel key={`${props.track}:${props.applicationId}`} {...props} />;
}

function HistoryPanel({ track, applicationId }: UnitAmendmentHistoryProps) {
  const [entries, setEntries] = useState<HistoryEntry[]>();
  const [nextBefore, setNextBefore] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  async function load(before?: number) {
    setBusy(true);
    setError(undefined);
    const userId = getApiActorContext()?.userId;
    try {
      const query = before ? `?before=${before}` : '';
      const response = await apiRequest<{
        success: boolean;
        data: { entries: HistoryEntry[]; nextBefore: number | null };
      }>(`/api/v2/portal/unit-amendments/${track}/${encodeURIComponent(applicationId)}/history${query}`);
      if (!userId || getApiActorContext()?.userId !== userId) return;
      setEntries((previous) => before ? [...(previous ?? []), ...response.data.entries] : response.data.entries);
      setNextBefore(response.data.nextBefore);
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setBusy(false);
    }
  }

  const openFile = (id: string) => {
    const userId = getApiActorContext()?.userId;
    void openProgramDocument(async () => {
      const url = await getEvidenceBlobUrl(id);
      if (!url || !userId || getApiActorContext()?.userId !== userId) {
        throw new Error('Không mở được minh chứng trong lịch sử.');
      }
      return url;
    }).catch((cause: unknown) => setError(describeError(cause)));
  };

  return (
    <section className="rounded-xl border border-[#DCE7EE] bg-white p-4 text-sm">
      <button type="button" className="font-semibold text-[#096892]" disabled={busy} aria-expanded={Boolean(entries)}
        onClick={() => entries ? setEntries(undefined) : void load()}>
        {busy ? 'Đang tải lịch sử…' : entries ? 'Ẩn lịch sử bổ sung' : 'Xem lịch sử bổ sung'}
      </button>
      {error && <p role="alert" className="mt-2 text-red-700">{error}</p>}
      {entries && (
        <ul className="mt-3 space-y-3">
          {entries.map((entry) => (
            <li key={entry.version} className="border-t border-[#DCE7EE] pt-3">
              <p className="font-semibold">
                Phiên bản {entry.version} · {entry.actorName} · {entry.unitName} · {dateTime.format(new Date(entry.publishedAt))}
              </p>
              <p className="mt-1 whitespace-pre-wrap">{entry.reason}</p>
              {entry.criteria.length > 0 && <p className="mt-1">Mục đã sửa · {entry.criteria.join(', ')}</p>}
              {entry.closedRequests.map((request) => (
                <p key={request.id} className="mt-1">Đơn vị đã xử lý · {request.criteria.join(', ')}</p>
              ))}
              {entry.previousEvidence.length > 0 && (
                <ul className="mt-2 list-inside list-disc">
                  {entry.previousEvidence.map((file) => (
                    <li key={file.id}>
                      <button type="button" className="text-left underline text-[#096892]" onClick={() => openFile(file.id)}>
                        Minh chứng bản trước · {file.name}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
      {entries && nextBefore && (
        <button className="mt-3 text-[#096892]" type="button" disabled={busy} onClick={() => void load(nextBefore)}>
          Xem thêm
        </button>
      )}
    </section>
  );
}
