import { SCHOOL_FORWARDING_TRACKS, type SchoolForwardingTrack } from '../schoolReviews/schoolForwardingBatch.types';
import { z } from 'zod';

export const explanationTracks = SCHOOL_FORWARDING_TRACKS;
export const explanationCriteria: Record<SchoolForwardingTrack, readonly string[]> = {
  INDIVIDUAL: ['ETHICS', 'ACADEMIC', 'PHYSICAL', 'VOLUNTEER', 'INTEGRATION', 'OTHER_ACHIEVEMENTS'],
  COLLECTIVE: ['TT01', 'TT02', 'TT03', 'TT04'],
  WHITE_BIRD: ['WB01', 'WB02', 'WB03'],
};

const windowSchema = z.object({
  seasonId: z.string().trim().min(1),
  track: z.enum(explanationTracks),
  unitIds: z.array(z.string().trim().min(1)).min(1),
  opensAt: z.iso.datetime({ offset: true }).transform((value) => new Date(value)),
  closesAt: z.iso.datetime({ offset: true }).transform((value) => new Date(value)),
}).strict().refine(({ opensAt, closesAt }) => opensAt < closesAt);

export type SchoolCityWindow = z.output<typeof windowSchema>;
export type SchoolCitySeason = { id: string; isActive: boolean; schoolForwardingDeadline: Date };

export function readSchoolCityWindows(raw = process.env.SCHOOL_CITY_EXPLANATIONS): SchoolCityWindow[] {
  if (!raw?.trim()) return [];
  try {
    const parsed = z.array(windowSchema).safeParse(JSON.parse(raw));
    if (!parsed.success) return [];
    const windows = parsed.data;
    const overlap = windows.some((window, index) => windows.slice(index + 1).some((other) =>
      window.track === other.track && window.seasonId === other.seasonId &&
      (window.unitIds.includes('*') || other.unitIds.includes('*') ||
        window.unitIds.some((unitId) => other.unitIds.includes(unitId)))));
    return overlap ? [] : windows;
  } catch {
    return [];
  }
}

export function findSchoolCityWindow(
  windows: readonly SchoolCityWindow[],
  season: SchoolCitySeason,
  track: SchoolForwardingTrack,
  unitId: string,
) {
  if (!season.isActive) return undefined;
  return windows.find((window) => window.seasonId === season.id && window.track === track &&
    (window.unitIds.includes('*') || window.unitIds.includes(unitId)));
}

export function schoolCityExplanationsPaused() {
  return process.env.SCHOOL_CITY_EXPLANATIONS_PAUSED === 'true';
}

export function effectiveExplanationStatus(
  status: 'REQUESTED' | 'RESPONDED' | 'RESOLVED',
  closesAt: Date,
  now: Date,
) {
  return status === 'REQUESTED' && now >= closesAt ? 'EXPIRED' as const : status;
}

export function schoolCityWindowAcceptsWrites(window: SchoolCityWindow | undefined, now: Date): boolean {
  return Boolean(window && now >= window.opensAt && now < window.closesAt && !schoolCityExplanationsPaused());
}
