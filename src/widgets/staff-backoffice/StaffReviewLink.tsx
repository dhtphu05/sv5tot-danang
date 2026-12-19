import React from 'react';
import { ExternalLink } from 'lucide-react';
import { getPathForStaffRoute } from '../../staff/permissions';

interface StaffReviewLinkProps {
  route: 'application_review' | 'collective_review' | 'white_bird_review';
  applicationId: string;
  variant?: 'primary' | 'secondary';
  children: React.ReactNode;
}

export function StaffReviewLink({ route, applicationId, variant = 'secondary', children }: StaffReviewLinkProps) {
  const color = variant === 'primary'
    ? 'bg-[#10A37F] text-white hover:bg-[#0D8C6D]'
    : 'bg-white text-[#1E293B] border border-[#CBD5E1] hover:bg-[#F8FAFC]';
  return (
    <a
      href={getPathForStaffRoute(route, applicationId)}
      target="_blank"
      rel="noopener noreferrer"
      title="Mở hồ sơ trong tab mới"
      onClick={(event) => event.stopPropagation()}
      className={`inline-flex items-center justify-center h-8 px-3 gap-1.5 rounded-[5px] text-[12.5px] font-semibold whitespace-nowrap ${color}`}
    >
      {children}
      <ExternalLink size={13} aria-hidden="true" />
      <span className="sr-only"> (mở trong tab mới)</span>
    </a>
  );
}
