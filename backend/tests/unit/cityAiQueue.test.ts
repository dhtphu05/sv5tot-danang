import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isCityAiEnabled } from '../../src/modules/cityAi/config';
import { cityAiKey, presentResults } from '../../src/modules/cityAi/jobs';
import type { AiDossier, AiResult } from '../../src/modules/cityAi/types';

const file = { evidenceId: 'e', criterionCode: 'TT01', fileName: 'demo.pdf', fingerprint: 'v1' };
const dossier = {
  seasonId: 'season', unitId: 'unit', applicationId: 'A', track: 'COLLECTIVE', submittedRevision: 3,
  files: [file, { ...file, evidenceId: 'b' }, { ...file, evidenceId: 'c' }],
} as AiDossier;

test('city AI is opt-in and restricted to the chosen season and pilot units', () => {
  delete process.env.CITY_AI_ENABLED;
  delete process.env.CITY_AI_SEASON_ID;
  assert.equal(isCityAiEnabled(), false);
  process.env.CITY_AI_ENABLED = 'true';
  assert.equal(isCityAiEnabled(), false);
  process.env.CITY_AI_SEASON_ID = 'season';
  process.env.CITY_AI_UNIT_IDS = 'unit, second';
  assert.equal(isCityAiEnabled('season', 'second'), true);
  assert.equal(isCityAiEnabled('old', 'unit'), false);
  assert.equal(isCityAiEnabled('season', 'other'), false);
  process.env.CITY_AI_UNIT_IDS = ' , ';
  assert.equal(isCityAiEnabled('season', 'other'), false);
  process.env.CITY_AI_UNIT_IDS = '';
  assert.equal(isCityAiEnabled('season', 'other'), true);
});

test('a new revision reuses unchanged files but never another placement or file version', () => {
  const key = cityAiKey(dossier, file);
  assert.equal(key, cityAiKey({ ...dossier, submittedRevision: 4 }, file));
  for (const changed of [{ fingerprint: 'v2' }, { declarationId: 'd' }, { requirementId: 'q' },
    { criterionCode: 'TT02' }, { evidenceId: 'new' }]) {
    assert.notEqual(key, cityAiKey(dossier, { ...file, ...changed }));
  }
  for (const changed of [{ seasonId: 'old' }, { unitId: 'other' }, { applicationId: 'other' }, { track: 'WHITE_BIRD' as const }]) {
    assert.notEqual(key, cityAiKey({ ...dossier, ...changed }, file));
  }
});

test('reports only current results and never the dossier or internal file metadata', () => {
  const result = { summary: 'sample' } as AiResult;
  const view = presentResults(dossier, [
    { key: cityAiKey(dossier, file), status: 'READY', result },
    { key: cityAiKey(dossier, dossier.files[1]), status: 'FAILED', result: null },
    { key: 'stale', status: 'READY', result },
  ]);
  assert.deepEqual([view.ready, view.failed, view.pending, view.total], [1, 1, 1, 3]);
  assert.equal(view.items[0].result, result);
  assert.equal(view.items[2].status, 'PENDING');
  assert.ok(!('target' in view) && !('fingerprint' in view.items[0]));
});
