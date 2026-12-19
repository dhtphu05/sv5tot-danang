export const UDN_EQUIVALENT_UNIT_IDS = new Set([
  'unit-udn',
  'unit-dut',
  'unit-due',
  'unit-ued',
  'unit-ufl',
  'unit-ufls',
  'unit-ute',
  'unit-vku',
  'unit-vnuk',
  'unit-udck',
  'unit-smp',
]);

export function normalizeCanonicalUnitId(unitId?: string | null): string {
  const raw = String(unitId || '').trim();
  if (!raw) return '';
  if (UDN_EQUIVALENT_UNIT_IDS.has(raw)) return 'unit-udn';
  if (raw === 'unit-cd-nghe-dn') return 'unit-cddn';
  return raw;
}
