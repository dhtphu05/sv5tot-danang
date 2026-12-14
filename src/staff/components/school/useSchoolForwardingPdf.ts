import { useEffect, useState } from 'react';
import { getApiActorContext, getApiBaseUrl, notifySessionExpired } from '../../../shared/api/httpClient';

const documentPath = /^\/api\/v2\/school-forwarding-batch\/decision-document\/[a-zA-Z0-9_-]+$/;

export function readSchoolForwardingPdf(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => typeof reader.result === 'string'
      ? resolve(reader.result)
      : reject(new Error('Không đọc được tệp PDF.'));
    reader.onerror = () => reject(new Error('Không đọc được tệp PDF.'));
    reader.readAsDataURL(file);
  });
}

type PdfResolution = { path: string; url?: string; error?: string };

export function useSchoolForwardingPdf(fileUrl?: string) {
  const path = fileUrl && documentPath.test(fileUrl) ? fileUrl : undefined;
  const [resolved, setResolved] = useState<PdfResolution>();

  useEffect(() => {
    if (!path) return;
    const abort = new AbortController();
    let blobUrl: string | undefined;
    setResolved(undefined);

    async function load(requestPath: string) {
      const token = getApiActorContext()?.token;
      const response = await fetch(getApiBaseUrl() + requestPath, {
        headers: token ? { Authorization: 'Bearer ' + token, Accept: 'application/pdf' } : { Accept: 'application/pdf' },
        signal: abort.signal,
        redirect: 'error',
      });
      if (abort.signal.aborted) return;
      if (response.status === 401) notifySessionExpired();
      if (!response.ok || !response.headers.get('content-type')?.includes('application/pdf')) {
        throw new Error('Không tải được văn bản PDF. Vui lòng mở lại để thử lại.');
      }
      const blob = await response.blob();
      if (abort.signal.aborted) return;
      blobUrl = URL.createObjectURL(blob);
      setResolved({ path: requestPath, url: blobUrl });
    }

    void load(path).catch(() => {
      if (!abort.signal.aborted) {
        setResolved({ path, error: 'Không tải được văn bản PDF. Vui lòng mở lại để thử lại.' });
      }
    });
    return () => {
      abort.abort();
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    };
  }, [path]);

  const current = resolved?.path === path ? resolved : undefined;
  return { internal: Boolean(path), url: path ? current?.url : fileUrl, error: current?.error, loading: Boolean(path && !current) };
}
