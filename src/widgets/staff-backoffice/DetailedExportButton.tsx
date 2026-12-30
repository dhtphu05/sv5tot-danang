import { useId, useState } from 'react';
import { Download } from 'lucide-react';
import { Button } from '../../components/buttons/Button';
import { isBackendMode } from '../../shared/config/executionMode';
import { DetailedExportError } from '../../staff/export/detailedExport';
import { downloadIndividualDetailedExcel } from '../../staff/export/individualDetailedExport';
import { downloadCollectiveDetailedExcel } from '../../staff/export/collectiveDetailedExport';
import { downloadWhiteBirdDetailedExcel } from '../../staff/export/whiteBirdDetailedExport';
import type { StaffUser } from '../../staff/types';

const exportsByTrack = {
  individual: { label: 'cá nhân', download: downloadIndividualDetailedExcel },
  collective: { label: 'tập thể', download: downloadCollectiveDetailedExcel },
  whiteBird: { label: 'Giải thưởng 9/1', download: downloadWhiteBirdDetailedExcel },
};

export function DetailedExportButton({ user, year, track }: {
  user: StaffUser; year: string; track: keyof typeof exportsByTrack;
}) {
  const scopeId = useId();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  if (user.primaryRole !== 'CITY_OFFICER' || !isBackendMode()) return null;
  const { label, download } = exportsByTrack[track];
  const handleExport = async () => {
    setLoading(true);
    setError('');
    try {
      await download(user, year);
    } catch (cause) {
      setError(cause instanceof DetailedExportError ? cause.message : 'Không thể xuất Excel đầy đủ. Vui lòng thử lại.');
    } finally {
      setLoading(false);
    }
  };
  return (
    <div className="flex flex-col items-start sm:items-end gap-1.5">
      <Button variant="primary" size="sm" onClick={handleExport} isLoading={loading}
        iconLeading={<Download size={14} />} aria-describedby={scopeId}>
        {loading ? `Đang xuất hồ sơ ${label}…` : 'Xuất Excel đầy đủ'}
      </Button>
      <span id={scopeId} className="text-xs text-[#526B7C]">
        Tất cả hồ sơ {label}, chia theo kết quả xét · Bỏ qua bộ lọc
      </span>
      {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
    </div>
  );
}
