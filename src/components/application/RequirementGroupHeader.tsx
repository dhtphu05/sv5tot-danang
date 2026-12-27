import React from 'react';
import { ChevronDown } from 'lucide-react';
import type { ApplicationRequirementGroup } from '../../demo/fixtures/studentApplication';
import { isMandatoryForDisplay } from '../../demo/fixtures/criteriaDefinitions';
import { hasNamedEvidence, volunteerProgress } from './declarationProgress';
import { CriterionDefinition } from '../../tokens';

export interface RequirementGroupHeaderProps {
  group: ApplicationRequirementGroup;
  criterionToken?: CriterionDefinition;
  isCollapsed?: boolean;
  onToggleCollapse?: () => void;
  className?: string;
}

/**
 * Administrative Sub-Group Rule Band (Inside Cols 3–5 of CriterionSection)
 * Renders bold official condition lines matching the Central HSV table:
 * - "Tiêu chí bắt buộc:"
 * - "Tiêu chí đạt thêm (đạt thêm 01 trong các điều kiện sau):"
 */
export const RequirementGroupHeader: React.FC<RequirementGroupHeaderProps> = ({
  group,
  isCollapsed = false,
  onToggleCollapse,
  className = '',
}) => {
  const volunteer = group.criterionId === 'volunteer' ? volunteerProgress(group.requirements) : null;
  const allRequired = isMandatoryForDisplay(group);
  const totalCount = volunteer ? 2 : group.requirements.length;
  const getAdministrativeRuleTitle = (): string => {
    if (allRequired) {
      return totalCount > 1
        ? `Tiêu chí bắt buộc (đạt đồng thời cả ${String(totalCount).padStart(2, '0')} điều kiện sau):`
        : 'Tiêu chí bắt buộc:';
    }
    if (group.groupType === 'REPEATABLE_COLLECTION' || (group.groupType as string) === 'REPEATABLE') {
      return `${group.title} (${group.ruleBadge}):`;
    }
    if (group.groupType === 'OPTIONAL') {
      return `${group.title} (không bắt buộc):`;
    }
    const minSel = group.minSelections || 1;
    return totalCount > 0
      ? `Tiêu chí đạt thêm (đạt ít nhất ${String(minSel).padStart(2, '0')} trong ${String(totalCount).padStart(2, '0')} điều kiện sau):`
      : `Tiêu chí đạt thêm (đạt ít nhất ${String(minSel).padStart(2, '0')} trong các điều kiện sau):`;
  };

  const declaredRequirements = group.requirements.filter(
    (r) => r.declarations && r.declarations.length > 0
  );
  const declaredCount = declaredRequirements.length;

  const validDeclaredCount = volunteer
    ? totalCount - volunteer.missing.length
    : declaredRequirements.filter(r =>
        r.id === 'ethics-law' || r.code === 'TC1.2' || r.declarations.some(hasNamedEvidence)
      ).length;
  const minSel = group.minSelections || 1;

  const isGroupSatisfiedByDeclaration = allRequired
    ? totalCount > 0 && validDeclaredCount >= totalCount
    : group.groupType === 'AT_LEAST_N'
      ? validDeclaredCount >= minSel
      : true;

  let progressText = '';
  if (group.groupType === 'REPEATABLE_COLLECTION' || (group.groupType as string) === 'REPEATABLE') {
    progressText = `${group.requirements.reduce((sum, r) => sum + (r.declarations?.length || 0), 0)} hoạt động`;
  } else if (volunteer && !isGroupSatisfiedByDeclaration) {
    progressText = `${validDeclaredCount}/2 điều kiện · Chưa đủ ${volunteer.missing.join(' và ')}`;
  } else if (allRequired) {
    progressText = isGroupSatisfiedByDeclaration
      ? `Đã hoàn thiện ${validDeclaredCount}/${totalCount} điều kiện bắt buộc`
      : validDeclaredCount < declaredCount
      ? `Chưa đủ minh chứng: ${validDeclaredCount}/${totalCount} mục hợp lệ (Đã kê khai ${declaredCount}/${totalCount})`
      : `Thiếu điều kiện bắt buộc: Đã khai ${declaredCount}/${totalCount} mục`;
  } else if (group.groupType === 'AT_LEAST_N') {
    progressText = isGroupSatisfiedByDeclaration
      ? `Đã hoàn thiện ${validDeclaredCount}/${totalCount} hình thức (Yêu cầu >= 0${minSel})`
      : validDeclaredCount < declaredCount
      ? `Chưa đủ minh chứng: ${validDeclaredCount}/${minSel} hình thức hợp lệ (Đã kê khai ${declaredCount} mục)`
      : `Chưa đủ điều kiện nhóm: Cần ít nhất 0${minSel}/${String(totalCount).padStart(2, '0')} hình thức (Hiện ${validDeclaredCount} mục có minh chứng)`;
  } else if (validDeclaredCount > 0) {
    progressText = `Đã hoàn thiện ${validDeclaredCount} mục có minh chứng`;
  } else if (declaredCount > 0) {
    progressText = `Đã kê khai ${declaredCount} mục (Chưa có minh chứng)`;
  }

  return (
    <div
      onClick={onToggleCollapse}
      className={`px-4 py-2 bg-[#F8FAFC] border-b border-[#DFE5EC] flex ${volunteer ? 'flex-wrap' : ''} items-center justify-between gap-3 cursor-pointer hover:bg-[#F1F5F9]/70 transition-colors select-none ${className}`}
    >
      <div className="flex items-center gap-2 min-w-0">
        {onToggleCollapse && (
          <ChevronDown
            size={13.5}
            strokeWidth={2.3}
            className="text-[#475569] shrink-0 transition-transform duration-150"
            style={{ transform: isCollapsed ? 'rotate(-90deg)' : 'rotate(0deg)' }}
          />
        )}
        <span className="text-[12.5px] font-bold text-[#0F172A] leading-snug">
          {getAdministrativeRuleTitle()}
        </span>
      </div>

      {progressText && (
        <span
          className={`text-[11px] font-semibold px-2 py-0.5 rounded-[4px] shrink-0 border ${
            isGroupSatisfiedByDeclaration
              ? 'text-[#047857] bg-[#ECFDF5] border-[#A7F3D0]'
              : 'text-[#B45309] bg-[#FEF3C7] border-[#FCD34D]'
          }`}
        >
          {progressText}
        </span>
      )}
    </div>
  );
};
