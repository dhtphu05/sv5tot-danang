import { COLLECTIVE_REQUIREMENTS_META } from '../../collectiveTypes';
import { CRITERIA } from '../../../tokens';
import { WHITE_BIRD_CATEGORIES, type WhiteBirdCategory } from '../../../components/white-bird/whiteBirdTypes';

export type UnitAmendmentTrack = 'collective' | 'individual' | 'white-bird';
export type UnitProgramTrack = Exclude<UnitAmendmentTrack, 'individual'>;
export type UnitApplication = Record<string, unknown>;

export interface UnitAmendmentRequest {
  id: string;
  criteria: string[];
  note?: string;
}

export interface UnitAmendmentContext {
  enabled: boolean;
  eligible: boolean;
  reason: string | null;
  application: UnitApplication | null;
  submittedRevision: number | null;
  reviewVersion: string | null;
  openRequests: UnitAmendmentRequest[];
}

export function asUnitRecord(value: unknown): UnitApplication {
  return isRecord(value) ? value : {};
}

function isRecord(value: unknown): value is UnitApplication {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function getProgramSection(application: UnitApplication, track: UnitProgramTrack, criterion: string): UnitApplication {
  const key = criterion.toLowerCase();
  const section = asUnitRecord(application.requirements)[key];
  return asUnitRecord(track === 'collective' ? application[key] ?? section : section);
}

export function updateProgramSection(
  application: UnitApplication,
  track: UnitProgramTrack,
  criterion: string,
  update: (previous: UnitApplication) => UnitApplication,
): UnitApplication {
  const key = criterion.toLowerCase();
  const next = update(getProgramSection(application, track, criterion));
  return {
    ...application,
    ...(track === 'collective' ? { [key]: next } : {}),
    requirements: { ...asUnitRecord(application.requirements), [key]: next },
  };
}

export function getAmendmentCriterionLabel(id: string, track: UnitAmendmentTrack, category?: unknown): string {
  if (track === 'individual') {
    if (id === 'other-achievements' || id === 'other') return 'Thành tích khác';
    const found = Object.values(CRITERIA).find((criterion) => criterion.id === id);
    if (found) return found.name;
  } else if (track === 'collective') {
    const found = Object.values(COLLECTIVE_REQUIREMENTS_META).find((criterion) => criterion.id === id.toUpperCase());
    if (found) return `${found.id} · ${found.title}`;
  } else {
    const found = whiteBirdCriterionList(category).find((criterion) => criterion.code === id.toUpperCase());
    if (found) return `${found.code} · ${found.title}`;
  }
  return id;
}

export function whiteBirdCriterionList(category: unknown) {
  const officialCategory = typeof category === 'string' && Object.hasOwn(WHITE_BIRD_CATEGORIES, category)
    ? WHITE_BIRD_CATEGORIES[category as WhiteBirdCategory]
    : WHITE_BIRD_CATEGORIES.TRUYEN_LUA;
  return officialCategory.dossierItems;
}

export function unitAmendmentValuesEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((value, index) => unitAmendmentValuesEqual(value, b[index]));
  }
  if (!isRecord(a) || !isRecord(b)) return false;
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])];
  return keys.every((key) => unitAmendmentValuesEqual(a[key], b[key]));
}

const conflict = Symbol('amendmentConflict');

function mergeAmendmentValue(base: unknown, draft: unknown, latest: unknown): unknown {
  if (unitAmendmentValuesEqual(base, draft)) return latest;
  if (unitAmendmentValuesEqual(base, latest) || unitAmendmentValuesEqual(draft, latest)) return draft;
  if (!isRecord(base) || !isRecord(draft) || !isRecord(latest)) return conflict;

  const entries = Object.keys({ ...base, ...draft, ...latest }).map((key) => (
    [key, mergeAmendmentValue(base[key], draft[key], latest[key])] as const
  ));
  return entries.some(([, value]) => value === conflict)
    ? conflict : Object.fromEntries(entries.filter(([, value]) => value !== undefined));
}

/** Arrays are treated as one edit so a refreshed dossier can never silently lose another user's rows. */
export function rebaseUnitAmendment(base: UnitApplication, draft: UnitApplication, latest: UnitApplication): UnitApplication | null {
  const rebased = mergeAmendmentValue(base, draft, latest);
  return isRecord(rebased) ? rebased : null;
}
