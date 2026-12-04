import { useState } from 'react';
import { FileText } from 'lucide-react';
import { openProgramDocument, resolveProgramDecisionFile } from '../school/programReviewApi';

export function ProgramForwardingDocumentButton({ batchId }: { batchId: string }) {
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  async function openDocument() {
    setError('');
    setLoading(true);
    try {
      await openProgramDocument(() => resolveProgramDecisionFile({ id: batchId }));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không tải được công văn.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div>
      <button type="button" disabled={loading} onClick={() => void openDocument()}
        className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#0D78AE] hover:underline disabled:text-slate-500">
        <FileText size={14} />
        {loading ? 'Đang mở công văn…' : 'Xem công văn chuyển đợt (PDF)'}
      </button>
      {error && <p role="alert" className="mt-1 text-xs text-red-700">{error}</p>}
    </div>
  );
}
