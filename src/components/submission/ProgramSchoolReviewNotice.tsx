import { PROGRAM_SCHOOL_REVIEW_LABELS, type ProgramSchoolReview } from '../../entities/application/programSchoolReview';

export function ProgramSchoolReviewNotice({ review, unitName }: {
  review: ProgramSchoolReview;
  unitName: string;
}) {
  const supplement = review.supplement;
  const awaitingSupplement = review.status === 'supplement_requested';

  return (
    <section className={`rounded-[12px] border p-4 text-[13px] ${awaitingSupplement
      ? 'border-[#FDE68A] bg-[#FFFBEB] text-[#92400E]'
      : 'border-[#BAE6FD] bg-[#F0F9FF] text-[#0C4A6E]'}`}>
      <h3 className="font-bold">{PROGRAM_SCHOOL_REVIEW_LABELS[review.status]}</h3>
      <p className="mt-1">{unitName}</p>
      {review.summaryNote && <p className="mt-2 whitespace-pre-wrap">{review.summaryNote}</p>}
      {supplement && (
        <div className="mt-2 space-y-1">
          <p className="font-semibold">Yêu cầu bổ sung {supplement.criteria.join(', ')}</p>
          <p className="whitespace-pre-wrap">{supplement.note}</p>
          {supplement.respondedAt && (
            <p>Đã gửi lại ngày {new Date(supplement.respondedAt).toLocaleDateString('vi-VN')}</p>
          )}
        </div>
      )}
    </section>
  );
}
