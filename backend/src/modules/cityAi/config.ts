export function cityAiScope() {
  const seasonId = process.env.CITY_AI_SEASON_ID?.trim();
  if (process.env.CITY_AI_ENABLED !== 'true' || !seasonId) return null;
  const units = process.env.CITY_AI_UNIT_IDS?.trim();
  const unitIds = units ? units.split(',').map(id => id.trim()) : [];
  if (unitIds.some(id => !id)) return null;
  return { seasonId, unitIds };
}

export function isCityAiEnabled(seasonId?: string, unitId?: string): boolean {
  const scope = cityAiScope();
  return !!scope && (!seasonId || seasonId === scope.seasonId)
    && (!unitId || !scope.unitIds.length || scope.unitIds.includes(unitId));
}
