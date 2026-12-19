import assert from 'node:assert/strict';
import test from 'node:test';
import { effectiveExplanationStatus, findSchoolCityWindow, readSchoolCityWindows, schoolCityWindowAcceptsWrites } from '../../src/modules/schoolCityExplanations/policy';

const closesAt = '2026-12-19T17:00:00.000Z';
const entry = {
  seasonId: 'season-2025-2026',
  track: 'INDIVIDUAL',
  unitIds: ['unit-udn'],
  opensAt: '2026-12-15T17:00:00.000Z',
  closesAt,
};

test('rollout is restricted to its season, track and forwarding unit even while T03 is open', () => {
  const windows = readSchoolCityWindows(JSON.stringify([entry]));
  const season = { id: entry.seasonId, isActive: true, schoolForwardingDeadline: new Date('2026-12-15T16:59:59.999Z') };
  assert.equal(findSchoolCityWindow(windows, season, 'INDIVIDUAL', 'unit-udn')?.closesAt.toISOString(), closesAt);
  assert.equal(findSchoolCityWindow(windows, season, 'COLLECTIVE', 'unit-udn'), undefined);
  assert.equal(findSchoolCityWindow(windows, season, 'INDIVIDUAL', 'unit-other'), undefined);
  assert.equal(findSchoolCityWindow(windows, { ...season, isActive: false }, 'INDIVIDUAL', 'unit-udn'), undefined);
  assert.equal(findSchoolCityWindow(windows, { ...season, schoolForwardingDeadline: new Date(closesAt) }, 'INDIVIDUAL', 'unit-udn')?.closesAt.toISOString(), closesAt);
});

test('unconfigured, malformed and ambiguous rollout fails closed', () => {
  assert.deepEqual(readSchoolCityWindows(''), []);
  assert.deepEqual(readSchoolCityWindows('invalid'), []);
  assert.deepEqual(readSchoolCityWindows(JSON.stringify([{ ...entry, opensAt: closesAt }])), []);
  assert.deepEqual(readSchoolCityWindows(JSON.stringify([entry, { ...entry, unitIds: ['*'] }])), []);
});

test('only unanswered requests expire at the closing instant', () => {
  const closes = new Date(closesAt);
  assert.equal(effectiveExplanationStatus('REQUESTED', closes, new Date(closes.getTime() - 1)), 'REQUESTED');
  assert.equal(effectiveExplanationStatus('REQUESTED', closes, closes), 'EXPIRED');
  assert.equal(effectiveExplanationStatus('RESPONDED', closes, closes), 'RESPONDED');
  assert.equal(effectiveExplanationStatus('RESOLVED', closes, closes), 'RESOLVED');
});

test('the opening instant is inclusive, the closing instant is exclusive, and pause stops writes', () => {
  const previousPause = process.env.SCHOOL_CITY_EXPLANATIONS_PAUSED;
  const [window] = readSchoolCityWindows(JSON.stringify([entry]));
  try {
    delete process.env.SCHOOL_CITY_EXPLANATIONS_PAUSED;
    assert.equal(schoolCityWindowAcceptsWrites(window, new Date(window.opensAt.getTime() - 1)), false);
    assert.equal(schoolCityWindowAcceptsWrites(window, window.opensAt), true);
    assert.equal(schoolCityWindowAcceptsWrites(window, window.closesAt), false);
    process.env.SCHOOL_CITY_EXPLANATIONS_PAUSED = 'true';
    assert.equal(schoolCityWindowAcceptsWrites(window, window.opensAt), false);
  } finally {
    if (previousPause === undefined) delete process.env.SCHOOL_CITY_EXPLANATIONS_PAUSED;
    else process.env.SCHOOL_CITY_EXPLANATIONS_PAUSED = previousPause;
  }
});
