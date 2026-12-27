import type { ApplicationDeclaration, ApplicationRequirement } from '../../entities/application/studentApplicationTypes';

export function hasNamedEvidence(declaration: ApplicationDeclaration) {
  return (declaration.evidenceFiles || declaration.evidence || []).some(
    file => typeof file?.name === 'string' && file.name.trim().length > 0
  );
}

function volunteerDays({ value, detail, metadata }: ApplicationDeclaration): number {
  const text = [value, detail, metadata?.duration].join(' · ').toLowerCase();
  if (metadata?.volActivityType === 'blood_donation' || /hiến máu|hien mau/.test(text)) return 1;

  // Older declarations may only include the duration in the activity title or details.
  const days = metadata?.days || metadata?.volDaysCount || metadata?.volunteerDays ||
    text.match(/\b(\d{1,3})\s*ngày/)?.[1];
  const parsed = parseInt(days || '1', 10);
  return Number.isNaN(parsed) ? 1 : parsed;
}

export function volunteerProgress(requirements: ApplicationRequirement[]) {
  const activities = requirements.find(r => r.id === 'volunteer-activities');
  const award = requirements.find(r => r.id === 'volunteer-award');
  const days = (activities?.declarations || []).filter(hasNamedEvidence)
    .reduce((total, declaration) => total + volunteerDays(declaration), 0);
  const awardCount = (award?.declarations || []).filter(hasNamedEvidence).length;
  const missing = [days < 5 && 'TC4.1', awardCount === 0 && 'TC4.2'].filter(Boolean);
  return { days, awardCount, missing };
}
