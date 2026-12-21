import React, { useEffect, useRef, useState } from 'react';
import { Button } from '../../../components/buttons/Button';

interface RecallReviewDialogProps {
  onClose: () => void;
  onConfirm: (reason: string) => Promise<void>;
}

export function RecallReviewDialog({ onClose, onConfirm }: RecallReviewDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [reason, setReason] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (pending || !reason.trim()) return;
    setPending(true);
    setError('');
    try {
      await onConfirm(reason.trim());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không thể thu hồi hồ sơ. Vui lòng thử lại.');
    } finally {
      setPending(false);
    }
  };

  return (
    <dialog
      ref={dialog}
      aria-labelledby="recall-review-title"
      onCancel={event => { event.preventDefault(); if (!pending) onClose(); }}
      className="m-auto w-[calc(100%-2rem)] max-w-md rounded-[16px] border border-[#DCE7EE] bg-white p-6 text-[#172A3A] shadow-2xl backdrop:bg-black/40"
    >
      <form onSubmit={submit} className="space-y-4">
        <h3 id="recall-review-title" className="text-[16px] font-extrabold">Thu hồi và xét lại</h3>
        <p className="text-[13px] text-[#526B7C]">
          Hồ sơ sẽ rời danh sách chờ Hội đồng. Minh chứng và kết quả đã chấm được giữ nguyên.
          Sau khi xét lại, bạn cần trình Hội đồng lần nữa.
        </p>
        <label className="block text-[13px] font-bold">
          Lý do thu hồi
          <textarea required rows={3} maxLength={1000} disabled={pending}
            value={reason} onChange={event => setReason(event.target.value)}
            className="mt-1 w-full rounded-lg border border-[#C8D9E6] p-2.5 font-normal" />
        </label>
        {error && <p role="alert" className="text-[13px] text-[#B91C1C]">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="quiet" disabled={pending} onClick={onClose}>Hủy</Button>
          <Button type="submit" variant="primary" isLoading={pending} disabled={!reason.trim()}>Xác nhận thu hồi</Button>
        </div>
      </form>
    </dialog>
  );
}
