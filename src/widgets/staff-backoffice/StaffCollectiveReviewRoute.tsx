/**
 * 5TOT Đà Nẵng — Staff Collective Review Route Widget (FSD Widgets Layer)
 */

import React from 'react';
import { ArrowRight, Download, Search, Users } from 'lucide-react';
import { DetailedExportButton } from './DetailedExportButton';
import { isBackendMode } from '../../shared/config/executionMode';
import { isProgramAtCommittee } from '../../staff/programReviewRecall';
import { StaffRouteId, StaffUser } from '../../staff/types';
import { CURRENT_STAFF_SEASON } from '../../staff/fixtures/staffDataset';
import {
  OperationalTableColumn,
  SharedOperationalTable,
} from '../../staff/components/shared/SharedOperationalTable';
import { CollectiveOfficerReviewWorkspace } from '../../staff/components/review/CollectiveOfficerReviewWorkspace';
import { CityAiContext, useCityAiReview } from '../../staff/components/review/CityAiReview';
import { CityAiPanel } from '../../staff/components/review/CityAiPanel';
import { useSchoolCityExplanationDetail } from '../../staff/components/school/useSchoolCityExplanations';
import { RelationalCollectiveCityWorkspace } from '../../staff/components/review/RelationalCollectiveCityWorkspace';
import { isRelationalCityCollective } from '../../staff/components/review/relationalCollectiveCity';
import { CollectiveCommitteeWorkspace } from '../../staff/components/committee/CollectiveCommitteeWorkspace';
import {
  getAllCollectiveApplications,
} from '../../staff/collectiveStore';
import { cacheCollectiveApplication } from '../../staff/collective/collectiveStoreCore';
import type { CollectiveApplication } from '../../staff/collectiveTypes';
import { Button } from '../../components/buttons/Button';
import { StaffReviewLink } from './StaffReviewLink';
import {
  isCollectiveCityEligible,
  isCollectiveWaitingForSchoolTransfer,
  WAITING_FOR_SCHOOL_TRANSFER_LABEL,
} from '../../staff/programCityEligibility';
import { loadWaitingCollectiveApplications, mergeCollectiveCityRows, useDeferredProgramQueue, useWaitingProgramApplications } from './useWaitingProgramApplications';
import {
  COLLECTIVE_LIST_STATUS_OPTIONS,
  collectiveListStatus,
  collectiveListStatusLabel,
  downloadCollectiveListExcel,
  filterCollectiveList,
} from '../../staff/export/collectiveListExport';

export interface StaffCollectiveReviewRouteProps {
  currentUser: StaffUser;
  isOfficer: boolean;
  isManager: boolean;
  selectedCollectiveId: string;
  onSelectCollectiveId: (id: string) => void;
  collectiveWorkspaceOpen: boolean;
  onSetCollectiveWorkspaceOpen: (open: boolean) => void;
  searchQuery: string;
  onChangeSearchQuery: (q: string) => void;
  statusFilter: string;
  onChangeStatusFilter: (s: string) => void;
  collectiveTableColumns: OperationalTableColumn<CollectiveApplication>[];
  onSelectRoute: (routeId: StaffRouteId) => void;
  activeSeasonLabel?: string;
}

export const StaffCollectiveReviewRoute: React.FC<
  StaffCollectiveReviewRouteProps
> = ({
  currentUser,
  isManager,
  selectedCollectiveId,
  onSelectCollectiveId,
  collectiveWorkspaceOpen,
  onSetCollectiveWorkspaceOpen,
  searchQuery,
  onChangeSearchQuery,
  statusFilter,
  onChangeStatusFilter,
  collectiveTableColumns,
  onSelectRoute,
  activeSeasonLabel,
}) => {
  const isCommitteeRole = currentUser.primaryRole === 'CITY_COMMITTEE';
  const queue = useDeferredProgramQueue(currentUser, collectiveWorkspaceOpen, 'collective');
  const waitingApps = useWaitingProgramApplications(currentUser, loadWaitingCollectiveApplications, !queue.deferred);
  const intake = getAllCollectiveApplications().filter(isCollectiveCityEligible);
  const collectiveApps = isCommitteeRole && isBackendMode()
    ? intake.filter(isProgramAtCommittee)
    : mergeCollectiveCityRows(intake, waitingApps);
  const selectedApp = collectiveApps.find((a) => a.id === selectedCollectiveId);
  const currentApp = selectedApp || (!collectiveWorkspaceOpen || !selectedCollectiveId
    ? collectiveApps.find((a) => a.assignedOfficerId === currentUser.id) || collectiveApps[0]
    : undefined);
  const currentAppIsWaiting = Boolean(currentApp && isCollectiveWaitingForSchoolTransfer(currentApp));
  const cityReviewId = collectiveWorkspaceOpen && !currentAppIsWaiting && currentUser.primaryRole === 'CITY_OFFICER'
    ? currentApp?.id : undefined;
  const cityAi = useCityAiReview('COLLECTIVE', currentUser.id, cityReviewId, currentApp?.submittedRevision);
  const explanations = useSchoolCityExplanationDetail(
    'COLLECTIVE', `${currentUser.id}:${currentUser.primaryRole}`,
    cityReviewId,
    currentApp?.submittedRevision,
  );

  // Simplified for SRW-4 Business Correction: All authorized City reviewers access the shared collective review queue
  const assignedCollectiveApps = collectiveApps;
  const collectiveStatusFilter =
    COLLECTIVE_LIST_STATUS_OPTIONS.some((status) => status === statusFilter) ||
    (currentUser.primaryRole === 'CITY_OFFICER' && statusFilter === 'waiting_school_transfer')
      ? statusFilter
      : 'all';
  const filteredCollectiveApps = filterCollectiveList(assignedCollectiveApps, {
    searchQuery,
    statusFilter: collectiveStatusFilter,
  });

  if (collectiveWorkspaceOpen && currentApp) {
    return (
      <div className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto w-full space-y-4">
        <div className="flex items-center justify-between gap-3 p-3 bg-white border border-[#DCE7EE] rounded-[12px] shadow-2xs flex-wrap">
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => onSetCollectiveWorkspaceOpen(false)}
              className="text-[12.5px] font-semibold text-[#0D78AE] hover:underline flex items-center gap-1 cursor-pointer"
            >
              <ArrowRight size={14} className="rotate-180" />
              <span>
                Danh sách hồ sơ tập thể{!queue.deferred && ` (${assignedCollectiveApps.length})`}
              </span>
            </button>
            <span className="text-[#B9CCD9]">·</span>
            <span className="text-[12.5px] font-bold text-[#172A3A]">
              Chuyển hồ sơ nhanh:
            </span>
            {queue.deferred ? (
              <Button type="button" variant="secondary" size="sm" disabled={queue.requested} onClick={queue.requestQueue}>
                {queue.requested ? 'Đang tải…' : 'Chọn hồ sơ'}
              </Button>
            ) : <select
              value={currentApp.id}
              onChange={(e) => onSelectCollectiveId(e.target.value)}
              className="h-8 px-2.5 text-[12px] font-medium bg-[#F8FBFD] border border-[#DCE7EE] rounded-[6px]"
            >
              {collectiveApps.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.collectiveName} ({a.institutionName}) —{' '}
                  {collectiveListStatusLabel(collectiveListStatus(a))}
                </option>
              ))}
            </select>}
          </div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => onSetCollectiveWorkspaceOpen(false)}
            className="text-[12px]"
          >
            Mở hàng đợi danh sách
          </Button>
        </div>

        <CityAiPanel review={cityAi} />
        <CityAiContext.Provider value={cityAi}>
        {isRelationalCityCollective(currentApp) ? (
          <RelationalCollectiveCityWorkspace
            key={currentApp.id}
            application={currentApp}
            currentUser={currentUser}
            onApplicationUpdated={cacheCollectiveApplication}
            explanations={explanations}
          />
        ) : isCommitteeRole ? (
          <CollectiveCommitteeWorkspace
            application={currentApp}
            onBackToQueue={() => onSetCollectiveWorkspaceOpen(false)}
            currentUser={currentUser}
          />
        ) : (
          <CollectiveOfficerReviewWorkspace
            key={`${currentApp.id}:${currentAppIsWaiting}`}
            application={currentApp}
            onBackToQueue={() => onSetCollectiveWorkspaceOpen(false)}
            currentOfficerName={currentUser.fullName}
            currentOfficerId={currentUser.id}
            currentUserRole={currentUser.roleLabel}
            isManager={isManager}
            canRecall={currentUser.primaryRole === 'CITY_OFFICER'}
            explanations={explanations}
          />
        )}
        </CityAiContext.Provider>
      </div>
    );
  }

  return (
    <div className="p-6 max-w-[1360px] w-full mx-auto space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#DCE7EE] pb-4">
        <div>
          <div className="text-[12px] font-semibold text-[#526B7C]">
            {activeSeasonLabel || CURRENT_STAFF_SEASON.schoolYear} · {currentUser.roleLabel}:{' '}
            <strong className="text-[#172A3A]">{currentUser.fullName}</strong>
          </div>
          <h1 className="text-[20px] font-extrabold text-[#0F2335] mt-0.5 flex items-center gap-2">
            <Users size={20} className="text-[#0D78AE]" />
            <span>Xét Tập thể Sinh viên 5 tốt cấp Thành phố Đà Nẵng</span>
          </h1>
        </div>

        <DetailedExportButton user={currentUser} year={activeSeasonLabel || CURRENT_STAFF_SEASON.schoolYear} track="collective" />
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => onSelectRoute('overview')}
          >
            Quay lại Tổng quan
          </Button>
          {currentApp && currentUser.primaryRole === 'CITY_OFFICER' && !currentAppIsWaiting ? (
            <StaffReviewLink route="collective_review" applicationId={currentApp.id} variant="primary">
              Vào bàn thẩm định · {currentApp.collectiveName}
            </StaffReviewLink>
          ) : currentApp && (
            <Button
              type="button"
              variant="primary"
              size="sm"
              onClick={() => {
                onSelectCollectiveId(currentApp.id);
                onSetCollectiveWorkspaceOpen(true);
              }}
              className="gap-1.5"
            >
              <span>
                {currentAppIsWaiting ? 'Xem hồ sơ' : isCommitteeRole ? 'Vào bàn xét chọn Hội đồng' : 'Vào bàn thẩm định'}:{' '}
                {currentApp.collectiveName}
              </span>
              <ArrowRight size={14} />
            </Button>
          )}
        </div>
      </div>

      {/* Filter Bar */}
      <div className="bg-white p-3.5 rounded-[12px] border border-[#D4E2EC] flex flex-wrap items-center justify-between gap-3">
        <div className="relative flex-1 min-w-[240px] max-w-[380px]">
          <Search
            size={15}
            className="absolute left-3 top-1/2 -translate-y-1/2 text-[#607483]"
          />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => onChangeSearchQuery(e.target.value)}
            placeholder="Tìm tên tập thể, đơn vị, năm học, mã hồ sơ..."
            className="w-full h-[36px] pl-9 pr-3 text-[13px] bg-[#F8FBFD] border border-[#DCE7EE] rounded-[8px] outline-none focus:border-[#0D78AE] focus:bg-white"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={collectiveStatusFilter}
            onChange={(e) => onChangeStatusFilter(e.target.value)}
            className="h-[36px] px-3 text-[12.5px] font-semibold text-[#172A3A] bg-[#F8FBFD] border border-[#DCE7EE] rounded-[8px] outline-none cursor-pointer"
          >
            <option value="all">
              Tất cả trạng thái ({assignedCollectiveApps.length})
            </option>
            {currentUser.primaryRole === 'CITY_OFFICER' && (
              <option value="waiting_school_transfer">{WAITING_FOR_SCHOOL_TRANSFER_LABEL}</option>
            )}
            {COLLECTIVE_LIST_STATUS_OPTIONS.map((status) => (
              <option key={status} value={status}>{collectiveListStatusLabel(status)}</option>
            ))}
          </select>
          {currentUser.primaryRole === 'CITY_OFFICER' && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={filteredCollectiveApps.length === 0}
              iconLeading={<Download size={13} />}
              onClick={() => downloadCollectiveListExcel(
                filteredCollectiveApps,
                currentUser,
                [collectiveListStatusLabel(collectiveStatusFilter), searchQuery.trim()].filter(Boolean).join(' · '),
                activeSeasonLabel || CURRENT_STAFF_SEASON.schoolYear
              )}
            >
              Xuất Excel (.xlsx)
            </Button>
          )}
        </div>
      </div>

      <SharedOperationalTable
        variant="operational"
        ariaLabel="Danh sách hồ sơ Tập thể Sinh viên 5 tốt"
        columns={collectiveTableColumns}
        data={filteredCollectiveApps}
        getRowKey={(r) => r.id}
        selectedRowKey={selectedCollectiveId}
        onSelectRow={(r) => onSelectCollectiveId(r.id)}
        pageSize={10}
      />
    </div>
  );
};
