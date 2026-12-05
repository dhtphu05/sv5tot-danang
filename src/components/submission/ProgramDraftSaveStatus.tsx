import { useSyncExternalStore } from 'react';
import { Button } from '../buttons/Button';

type SaveStatus = 'saving' | 'saved' | 'failed';

const statusLabels: Record<SaveStatus, string> = {
  saving: 'Đang lưu hồ sơ…',
  saved: 'Đã lưu hồ sơ',
  failed: 'Chưa lưu thay đổi',
};

interface ProgramDraftSaveStatusProps {
  applicationId: string;
  writer: {
    getSaveStatus: (id: string) => SaveStatus | undefined;
    subscribeToSaveStatus: (listener: () => void) => () => void;
  };
  onRetry: () => void;
  retryDisabled?: boolean;
  className?: string;
}

export function ProgramDraftSaveStatus({
  applicationId,
  writer,
  onRetry,
  retryDisabled,
  className = '',
}: ProgramDraftSaveStatusProps) {
  const status = useSyncExternalStore(
    writer.subscribeToSaveStatus,
    () => writer.getSaveStatus(applicationId),
    () => undefined,
  );
  const failed = status === 'failed';

  return (
    <div className={status
      ? `flex flex-wrap items-center gap-2 rounded-[6px] border px-3 py-2 text-[12.5px] font-medium ${failed
        ? 'border-[#FDE68A] bg-[#FFFBEB] text-[#92400E]'
        : 'border-[#E2E8F0] bg-[#F8FAFC] text-[#334155]'} ${className}`
      : 'sr-only'}>
      <span role="status">{status && statusLabels[status]}</span>
      {failed && (
        <Button type="button" variant="secondary" size="sm" disabled={retryDisabled} onClick={onRetry}>
          Thử lại
        </Button>
      )}
    </div>
  );
}
