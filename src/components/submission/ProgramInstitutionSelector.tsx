import { DANANG_INSTITUTION_REGISTRY } from '../../demo/fixtures/institutionRegistry';
import { resolveProgramSchoolUnit } from '../../entities/application/programSchoolReview';
import type { SchoolReviewUnitId } from '../../staff/schoolReviewTypes';

interface ProgramInstitution {
  institutionId: string;
  institutionName: string;
  schoolReviewUnitId: SchoolReviewUnitId;
  schoolReviewUnitName: string;
}

export function ProgramInstitutionSelector({ institutionId, onSelect }: {
  institutionId: string;
  onSelect: (institution: ProgramInstitution) => void;
}) {
  if (resolveProgramSchoolUnit(institutionId).resolved) return null;

  return (
    <label className="block rounded-[12px] border border-[#FDE68A] bg-[#FFFBEB] p-4 text-[13px] text-[#92400E]">
      <span>Chọn trường có đơn vị sơ tuyển để nộp hồ sơ</span>
      <select
        value=""
        className="mt-2 block w-full rounded-md border border-[#CBD5E1] bg-white p-2 text-[#172A3A]"
        onChange={(event) => {
          const institution = DANANG_INSTITUTION_REGISTRY.find((item) => item.id === event.target.value);
          const { unit } = resolveProgramSchoolUnit(event.target.value);
          if (institution && unit) onSelect({
            institutionId: institution.id,
            institutionName: institution.officialName,
            schoolReviewUnitId: unit.id,
            schoolReviewUnitName: unit.officialName,
          });
        }}
      >
        <option value="" disabled>Chọn trường đào tạo</option>
        {DANANG_INSTITUTION_REGISTRY.filter((item) => resolveProgramSchoolUnit(item.id).resolved).map((item) => (
          <option key={item.id} value={item.id}>{item.officialName}</option>
        ))}
      </select>
    </label>
  );
}
