import assert from 'node:assert/strict';
import { test } from 'node:test';
import { forwardedDossiers, programs } from './forwardedDossiers.fixture';
import { claimJob, settleJob } from '../../src/modules/cityAi/queue';
import { discoverJobs, processJob, runCityAiWorker } from '../../src/modules/cityAi/worker';
import type { AiInput, AiResult } from '../../src/modules/cityAi/types';

const analyze = async (file: AiInput): Promise<AiResult> => {
  assert.ok(file.fileBase64?.includes(Buffer.from('%PDF').toString('base64').slice(0, 5)));
  return {
    ocr: { evidenceId: file.evidenceId, fileName: file.fileName, isReadable: true, documentType: 'PDF',
      extractedValue: 'Mẫu', issuingAuthority: 'Trường', issueDate: '', hasRedStampOrSignature: 'verified',
      matchWithDeclaration: 'matched', extractedAt: new Date().toISOString(), aiSource: 'openai', modelUsed: 'mock' },
    preliminaryStatus: 'preliminary_meets', summary: 'Kiểm thử',
  };
};

test('background AI is scoped, leased, retryable and never edits official results', {
  skip: process.env.RUN_CITY_AI_DB_TESTS !== '1',
}, async (t) => {
  const { db, base, seasonId, unitId, ids, original, snapshot, city, school, applicant, request } =
    await forwardedDossiers(t, '/api/v2/city-ai');
  t.after(async () => { await db.cityAiJob.deleteMany({ where: { seasonId } }); });
  const scope = (track: keyof typeof ids) => '/' + track + '/' + ids[track];
  const path = scope('INDIVIDUAL');
  delete process.env.CITY_AI_ENABLED;
  assert.deepEqual((await request(city, path)).data, { enabled: false });
  process.env.CITY_AI_SEASON_ID = seasonId;
  process.env.CITY_AI_ENABLED = 'true';
  process.env.CITY_AI_UNIT_IDS = 'not-this-unit';
  assert.deepEqual((await request(city, path)).data, { enabled: false });
  assert.equal(await discoverJobs(db), 0);
  process.env.CITY_AI_UNIT_IDS = unitId;
  for (const token of [school, applicant]) {
    assert.equal((await request(token, path)).status, 403);
    assert.equal((await request(token, path + '/retry', {})).status, 403);
  }
  assert.equal((await request(city, path + '/retry', { fileUrl: 'invalid' })).status, 400);
  assert.equal((await request(city, path)).data.pending, 2);
  assert.equal(await db.cityAiJob.count({ where: { seasonId } }), 0);
  assert.equal(await discoverJobs(db), 6);
  assert.equal(await discoverJobs(db), 0);
  const limited = await claimJob(db);
  assert.ok(limited);
  await processJob(db, limited, async () => { throw new Error('CITY_AI_PROVIDER_UNAVAILABLE'); });
  assert.equal(await claimJob(db), null, 'pause other consumers on quota and transport errors');
  const delayed = await db.cityAiJob.findUniqueOrThrow({ where: { key: limited.key } });
  assert.equal(delayed.attempts, 0);
  await db.cityAiJob.update({ where: { key: limited.key }, data: { availableAt: new Date(0) } });
  const competing = await Promise.all(Array.from({ length: 4 }, () => claimJob(db)));
  const claims = competing.filter(job => job != null);
  assert.ok(claims.length >= 1 && claims.length <= 2);
  const first = claims[0];
  const second = claims[1] ?? await claimJob(db);
  assert.ok(first && second);
  assert.notEqual(first.key, second.key);
  assert.equal(await claimJob(db), null);
  await db.cityAiJob.update({ where: { key: first.key }, data: { leaseUntil: new Date(0) } });
  const recovery = await claimJob(db);
  assert.ok(recovery);
  assert.equal(await settleJob(db, first, null), false);
  await processJob(db, recovery, analyze);
  await processJob(db, second, analyze);
  const broken = await claimJob(db);
  assert.ok(broken);
  const fail = async () => { throw new Error('Provider unavailable'); };
  await processJob(db, broken, fail);
  const next = await db.cityAiJob.findUniqueOrThrow({ where: { key: broken.key } });
  assert.equal(next.status, 'QUEUED');
  assert.ok(next.availableAt > new Date());
  const finish = async () => {
    for (let i = 0; i < 10; i++) {
      const job = await claimJob(db);
      if (!job) break;
      await processJob(db, job, analyze);
    }
  };
  await finish();
  await db.cityAiJob.update({ where: { key: broken.key }, data: { attempts: 2, availableAt: new Date(0) } });
  const lastTry = await claimJob(db);
  assert.ok(lastTry);
  await processJob(db, lastTry, fail);
  const failedPath = scope(broken.track);
  assert.equal((await request(city, failedPath)).data.failed, 1);
  assert.equal(await discoverJobs(db), 0);
  const retry = () => fetch(base + '/api/v2/city-ai' + failedPath + '/retry', {
    method: 'POST', headers: { Authorization: 'Bearer ' + city },
  });
  const [retried, duplicate] = await Promise.all([retry(), retry()]);
  assert.equal(retried.status, 200);
  assert.equal((await retried.json()).data.pending, 1);
  assert.equal(duplicate.status, 200);
  assert.equal(await db.cityAiJob.count({ where: { seasonId, status: 'QUEUED' } }), 1);
  await finish();
  for (const { track } of programs) {
    const { data } = await request(city, scope(track));
    assert.equal(data.ready, 2, JSON.stringify(data));
    assert.equal(data.items[0].result.ocr.modelUsed, 'mock');
    assert.ok(!JSON.stringify(data).includes('base64'));
  }
  assert.deepEqual(await snapshot(), original);
  await db.$executeRaw`UPDATE portal_persistent_records SET payload = jsonb_set(payload, '{base64Content}',
    to_jsonb(${Buffer.from('%PDF-1.5 replaced').toString('base64')}::text))
    WHERE collection = 'evidence_record' AND record_key = ${ids.INDIVIDUAL + 'a'}`;
  const changed = (await request(city, path)).data;
  assert.equal(changed.ready, 1);
  assert.equal(changed.pending, 1);
  assert.equal(await discoverJobs(db), 1);
  const stale = await claimJob(db);
  assert.ok(stale);
  await db.schoolForwardingBatch.updateMany({ where: { seasonId, track: 'INDIVIDUAL' }, data: { selectedApplicationIds: [] } });
  let called = false;
  await processJob(db, stale, async input => { called = true; return analyze(input); });
  assert.equal(called, false);
  assert.equal((await request(city, path)).data.enabled, false);

  // Simulate a new transfer after the first scan. No browser request triggers discovery.
  const since = new Date(Date.now() - 1000);
  await db.schoolForwardingBatch.updateMany({
    where: { seasonId, track: 'INDIVIDUAL' }, data: { selectedApplicationIds: [ids.INDIVIDUAL] },
  });
  assert.equal(await discoverJobs(db, undefined, new Date(Date.now() + 60_000)), 0);
  assert.equal(await discoverJobs(db, undefined, since), 1);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  let processed = 0;
  try {
    await runCityAiWorker(db, controller.signal, async input => {
      processed++;
      const result = await analyze(input);
      controller.abort();
      return result;
    });
  } finally {
    clearTimeout(timeout);
  }
  assert.equal(processed, 1);
  assert.equal((await request(city, path)).data.ready, 2);
});
