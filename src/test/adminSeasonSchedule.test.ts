import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createServerSeason,
  mapServerSeason,
  toSeasonSchedulePayload,
  updateServerSeason,
  validateSeasonSchedule,
} from '../features/admin-control-plane/adminApiService';
import {
  generateStandardTimelineFromStart,
  parseVnDateTimeString,
} from '../staff/components/admin/VietnameseDateTimePicker';

const timeline = generateStandardTimelineFromStart('01/09/2026 · 08:00');

test('the season preset leaves time for T02 review after T04 and validates both cutoffs', () => {
  assert.deepEqual(validateSeasonSchedule(timeline), []);
  assert.match(validateSeasonSchedule({
    ...timeline,
    collectiveSubmissionDeadline: timeline.schoolReviewDeadline,
  }).join(' '), /T04.*T02/);
  assert.match(validateSeasonSchedule({
    ...timeline,
    schoolReviewDeadline: '30/09/2026 · 17:00',
  }).join(' '), /T02.*T03/);
  assert.match(validateSeasonSchedule({
    ...timeline,
    schoolReviewStart: '30/09/2026 · 17:00',
  }).join(' '), /bắt đầu sơ tuyển/);
});

test('admin season dates round-trip across Vietnam time and server UTC', () => {
  const payload = toSeasonSchedulePayload(timeline);
  assert.equal(payload.individualSubmissionStart, '2026-09-01T01:00:00.000Z');
  assert.equal(payload.schoolReviewStartAt, '2026-09-04T01:00:00.000Z');
  assert.equal(payload.schoolReviewEndAt, '2026-09-24T10:00:59.000Z');
  assert.equal(payload.collectiveSubmissionEnd, '2026-09-23T13:00:59.000Z');
  const season = mapServerSeason({
    ...payload, id: 'configured-season', code: '2026-2027', name: 'Mùa xét đã cấu hình', isActive: false,
  });
  assert.equal(season.schoolReviewDeadline, timeline.schoolReviewDeadline);
  assert.equal(season.collectiveSubmissionDeadline, timeline.collectiveSubmissionDeadline);
  assert.deepEqual(parseVnDateTimeString('2026-09-23T21:00:00.000Z'), {
    dateIso: '2026-09-24', timeHm: '04:00',
  });
});

test('create and copy send the canonical schedule while an update preserves server errors', async (context) => {
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  context.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    calls.push({ url, body });
    if (init.method === 'PUT') {
      return Response.json({ detail: 'Ngày sơ tuyển trên máy chủ bị xung đột.' }, { status: 400 });
    }
    return Response.json({ data: { season: { id: 'season-2026-2027', ...body } } });
  });
  const draft = { ...timeline, title: 'Mùa xét mới', schoolYear: '2026–2027' };
  await createServerSeason(draft);
  await createServerSeason({ ...draft, copyFromSeasonId: 'season-2025-2026' });
  await assert.rejects(
    updateServerSeason('season-2026-2027', { schoolReviewDeadline: '24/09/2026 · 17:00' }),
    /Ngày sơ tuyển trên máy chủ bị xung đột/
  );
  assert.equal(calls[0].url, '/api/v2/seasons');
  assert.equal(calls[0].body.code, '2026-2027');
  assert.equal(calls[0].body.schoolReviewEndAt, '2026-09-24T10:00:59.000Z');
  assert.equal(calls[1].url, '/api/v2/admin/seasons/copy-and-prepare');
  assert.equal(calls[1].body.sourceSeasonId, 'season-2025-2026');
  assert.deepEqual(calls[2].body, { schoolReviewEndAt: '2026-09-24T10:00:59.000Z' });
});
