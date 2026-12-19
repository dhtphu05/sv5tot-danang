import { createHash } from 'node:crypto';

// Standard GPT-5 pricing, micro-USD. Reserve the full context plus the output cap
// before a call, including while another worker is still waiting for its response.
export const maxOutputTokens = 2500;
export const maxInputTokens = 400_000;
export const priceMicros = (input: number, output: number) => Math.ceil(input * 1.25) + output * 10;
export const reservationMicros = priceMicros(maxInputTokens, maxOutputTokens);

function positiveInteger(value?: string) {
  return value && /^[1-9]\d{0,5}$/.test(value) ? Number(value) : 0;
}

function ids(value: string) {
  return Array.from(new Set(value.split(',').map(id => id.trim()))).sort();
}

export function cityAiScope() {
  const seasonId = process.env.CITY_AI_SEASON_ID?.trim();
  if (process.env.CITY_AI_ENABLED !== 'true' || !seasonId) return null;
  const unitIds = ids(process.env.CITY_AI_UNIT_IDS ?? '');
  const applications = process.env.CITY_AI_APPLICATION_IDS?.trim();
  const applicationIds = applications ? ids(applications) : [];
  const maxCalls = positiveInteger(process.env.CITY_AI_DAILY_MAX_CALLS);
  const budgetMicros = positiveInteger(process.env.CITY_AI_DAILY_BUDGET_CENTS) * 10_000;
  if (!maxCalls || budgetMicros < reservationMicros ||
      [...unitIds, ...applicationIds].some(id => !id || id === '*' || id.length > 200)) return null;
  const scope = { seasonId, unitIds, applicationIds, maxCalls, budgetMicros };
  return { ...scope, scopeId: createHash('sha256').update(JSON.stringify(scope)).digest('hex') };
}

export type CityAiScope = NonNullable<ReturnType<typeof cityAiScope>>;

export function isCityAiEnabled(seasonId?: string, unitId?: string, applicationId?: string): boolean {
  const scope = cityAiScope();
  return !!scope && (seasonId === undefined || seasonId === scope.seasonId)
    && (unitId === undefined || scope.unitIds.includes(unitId))
    && (applicationId === undefined || !scope.applicationIds.length || scope.applicationIds.includes(applicationId));
}
