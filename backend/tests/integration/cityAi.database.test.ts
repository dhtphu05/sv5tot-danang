import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { ocrPdf } from '../fixtures/ocrPdf';
import { forwardedDossiers, programs } from './forwardedDossiers.fixture';
import { expireResults } from '../../src/modules/cityAi/monitor';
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
  process.env.CITY_AI_DAILY_MAX_CALLS = '100000';
  process.env.CITY_AI_DAILY_BUDGET_CENTS = '100000';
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
  assert.equal((await request(city, path)).data.pauseReason, 'WORKER');
  process.env.CITY_AI_APPLICATION_IDS = ids.INDIVIDUAL;
  assert.equal((await request(city, scope('WHITE_BIRD'))).data.enabled, false);
  assert.equal(await discoverJobs(db), 2);
  assert.equal(await db.cityAiJob.count({ where: { seasonId, track: { not: 'INDIVIDUAL' } } }), 0);
  delete process.env.CITY_AI_APPLICATION_IDS;
  await db.cityAiJob.deleteMany({ where: { seasonId } });
  assert.equal(await db.cityAiJob.count({ where: { seasonId } }), 0);
  assert.equal(await discoverJobs(db), 6);
  assert.equal(await discoverJobs(db), 0);
  const limited = await claimJob(db);
  assert.ok(limited);
  await processJob(db, limited, async () => { throw new Error('CITY_AI_PROVIDER_UNAVAILABLE'); });
  assert.equal(await claimJob(db), null, 'pause other consumers on quota and transport errors');
  const delayed = await db.cityAiJob.findUniqueOrThrow({ where: { key: limited.key } });
  assert.equal(delayed.attempts, 1);
  assert.equal((await request(city, path)).data.pauseReason, 'PROVIDER');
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

test('budget, concurrency, retry exhaustion and retention are independent of live grading', {
  skip: process.env.RUN_CITY_AI_DB_TESTS !== '1',
}, async t => {
  const { db, seasonId, unitId, ids, city, request, snapshot, original } = await forwardedDossiers(t, '/api/v2/city-ai');
  t.after(async () => { await db.cityAiJob.deleteMany({ where: { seasonId } }); });
  const today = async () => {
    const [row] = await db.$queryRaw`
      SELECT reservations AS calls, "costMicros"::float8 AS micros FROM "CityAiDailyUsage"
        WHERE day = (NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date` as Array<{ calls: number; micros: number }>;
    return row ?? { calls: 0, micros: 0 };
  };
  const before = await today();
  Object.assign(process.env, {
    CITY_AI_ENABLED: 'true', CITY_AI_UNIT_IDS: unitId, CITY_AI_SEASON_ID: seasonId,
    CITY_AI_DAILY_MAX_CALLS: String(before.calls + 1), CITY_AI_DAILY_BUDGET_CENTS: '100000',
  });
  const path = '/INDIVIDUAL/' + ids.INDIVIDUAL;
  assert.equal(await discoverJobs(db), 6);
  const jobs = (await Promise.all(Array.from({ length: 6 }, () => claimJob(db)))).filter(job => job !== null);
  assert.equal(jobs.length, 1);
  assert.equal(await claimJob(db), null);
  assert.equal((await request(city, path)).data.pauseReason, 'BUDGET');
  const reserved = await today();
  assert.equal(reserved.calls - before.calls, 1);
  assert.equal(reserved.micros - before.micros, 525_000);
  process.env.CITY_AI_DAILY_MAX_CALLS = '100000';
  process.env.CITY_AI_DAILY_BUDGET_CENTS = String(Math.ceil(reserved.micros / 10_000));
  assert.equal(await claimJob(db), null, 'second process cannot spend the same remaining budget');
  await processJob(db, jobs[0], async (input, options) => {
    options?.onUsage?.(1000, 100);
    return analyze(input);
  });
  assert.equal((await today()).micros - before.micros, 2250);
  assert.equal(await settleJob(db, jobs[0], null, { input: 1, output: 1 }), false);
  assert.equal((await today()).micros - before.micros, 2250, 'a repeated settlement cannot double refund');
  process.env.CITY_AI_DAILY_BUDGET_CENTS = String(Math.ceil((reserved.micros + 2250) / 10_000));
  const broken = await claimJob(db);
  assert.ok(broken);
  await processJob(db, broken, async (input, options) => {
    options?.onUsage?.(-10, 100);
    throw new Error('network');
  });
  assert.equal((await today()).micros - before.micros, 527250);
  assert.equal(await claimJob(db), null);
  process.env.CITY_AI_DAILY_BUDGET_CENTS = '100000';
  const where = { key: broken.key };
  await db.cityAiJob.update({ where, data: { attempts: 2, availableAt: new Date(0) } });
  const third = await claimJob(db);
  assert.equal(third?.key, broken.key);
  const outage = async () => { throw new Error('CITY_AI_PROVIDER_UNAVAILABLE'); };
  await processJob(db, third!, outage);
  assert.equal(await claimJob(db), null, 'last automatic attempt must also pause other jobs');
  const retry = '/' + broken.track + '/' + ids[broken.track] + '/retry';
  const freeze = { seasonId, key: { not: broken.key }, status: 'QUEUED' };
  await db.cityAiJob.updateMany({ where: freeze, data: { availableAt: new Date(Date.now() + 60_000) } });
  const queuedRetry = await request(city, retry, {});
  assert.equal(queuedRetry.data.pauseReason, 'PROVIDER');
  assert.equal(await claimJob(db), null, 'manual retries must respect the provider cooldown');
  await db.cityAiJob.update({ where, data: { availableAt: new Date(0) } });
  const last = await claimJob(db);
  assert.equal(last?.attempts, 4);
  await processJob(db, last!, outage);
  const exhausted = await request(city, retry, {});
  assert.equal(exhausted.data.retryable, 0);
  assert.equal((await db.cityAiJob.findUniqueOrThrow({ where })).status, 'FAILED');
  assert.equal(await claimJob(db), null);

  const old = { key: jobs[0].key };
  await db.cityAiJob.update({ where: old, data: { updatedAt: new Date(0) } });
  const oldPath = '/' + jobs[0].track + '/' + ids[jobs[0].track];
  assert.equal((await request(city, oldPath)).data.ready, 0, 'expired results hidden even before cleanup');
  assert.equal(await expireResults(db), 1);
  assert.equal((await db.cityAiJob.findUniqueOrThrow({ where: old })).result, null);
  assert.equal(await discoverJobs(db), 0);
  assert.equal((await request(city, oldPath + '/retry', {})).data.retryable, 0);
  assert.equal(await claimJob(db), null);
  assert.deepEqual(await snapshot(), original);
  const budgetAfterAttempts = await today();
  await db.cityAiJob.updateMany({ where: freeze, data: { availableAt: new Date(0) } });
  assert.equal(await claimJob(db), null, 'an outage on the last manual attempt must pause other files');
  await db.cityAiJob.update({ where, data: { availableAt: new Date(0) } });
  const badFile = await claimJob(db);
  assert.ok(badFile);
  await processJob(db, badFile, async () => { throw new Error('CITY_AI_INVALID_PDF'); });
  assert.deepEqual(await today(), budgetAfterAttempts);
  assert.equal(await settleJob(db, badFile, null, undefined, 'invalid'), false);
  const stale = await claimJob(db);
  assert.ok(stale);
  await db.schoolForwardingBatch.updateMany({
    where: { seasonId, track: stale.track }, data: { selectedApplicationIds: [] },
  });
  let called = false;
  await processJob(db, stale, async input => { called = true; return analyze(input); });
  assert.equal(called, false);
  assert.deepEqual(await today(), budgetAfterAttempts);
  const after = await snapshot();
  assert.deepEqual(after.portal, original.portal);
  assert.deepEqual(after.individual, original.individual);
});

test('worker process reads official files through local PostgreSQL and an isolated loopback provider', {
  skip: process.env.RUN_CITY_AI_DB_TESTS !== '1',
}, async t => {
  const { db, seasonId, unitId, ids, city, request, snapshot } = await forwardedDossiers(t, '/api/v2/city-ai');
  const pdf = ocrPdf().toString('base64');
  await db.$executeRaw`UPDATE portal_persistent_records SET payload =
    jsonb_set(payload, '{base64Content}', to_jsonb(${pdf}::text))
    WHERE collection = 'evidence_record' AND payload->>'applicationId' IN
      (${ids.INDIVIDUAL}, ${ids.COLLECTIVE}, ${ids.WHITE_BIRD})`;
  let reviewed = await snapshot();
  const stats = () => db.cityAiDailyUsage.aggregate({ _sum: { measured: true, costMicros: true } });
  const start = (await stats())._sum;
  let calls = 0;
  const mock = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk.toString();
    const body = JSON.parse(raw);
    assert.equal(req.url, '/v1/chat/completions');
    assert.equal(body.store, false);
    assert.equal(body.messages[1].content[1].file.file_data, 'data:application/pdf;base64,' + pdf);
    assert.doesNotMatch(raw, /Xác nhận\.pdf|Cá nhân mẫu|Tập thể mẫu/);
    calls++;
    // Simulate a human update while the first OCR request is still awaiting a response.
    if (calls === 1) {
      await db.$executeRaw`UPDATE portal_persistent_records SET payload =
        jsonb_set(payload, '{requirements,tt01,cityJudgment}', '"revised-by-officer"'::jsonb)
        WHERE collection = 'collective_application' AND record_key = ${ids.COLLECTIVE}`;
      const changed = await snapshot();
      assert.notDeepEqual(changed, reviewed);
      reviewed = changed;
    }
    const facts = { isReadable: true, documentType: 'pdf', extractedStudentName: 'PRIVATE',
      extractedStudentCode: '', extractedValue: 'PRIVATE', numericMetric: null, issuingAuthority: '',
      issueDate: '', hasRedStampOrSignature: 'verified', matchWithDeclaration: 'matched', discrepancyNote: null };
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ usage: { prompt_tokens: 500, completion_tokens: 100 },
      choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(facts) } }] }));
  }).listen(0, '127.0.0.1');
  await once(mock, 'listening');
  const address = mock.address();
  assert.ok(address && typeof address !== 'string');
  const flags = { CITY_AI_ENABLED: 'true', CITY_AI_SEASON_ID: seasonId, CITY_AI_UNIT_IDS: unitId,
    CITY_AI_DAILY_MAX_CALLS: '100000', CITY_AI_DAILY_BUDGET_CENTS: '100000' };
  Object.assign(process.env, flags);
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/scripts/cityAiWorker.ts'], {
    stdio: 'inherit', env: {
      ...flags, NODE_ENV: 'test', BACKEND_DATABASE_MODE: 'online',
      DATABASE_URL: process.env.DATABASE_URL, DIRECT_URL: process.env.DATABASE_URL,
      CITY_AI_API_KEY: 'local-only-mock', OPENAI_BASE_URL: 'http://127.0.0.1:' + address.port + '/v1',
      PATH: process.env.PATH, DOTENV_CONFIG_PATH: '/dev/null',
    },
  });
  const done = once(child, 'exit');
  try {
    for (let n = 0; n < 100 && child.exitCode === null; n++) {
      await delay(200);
      if (await db.cityAiJob.count({ where: { seasonId, status: 'READY' } }) === 6) break;
    }
    assert.equal(calls, 6);
    for (const { track } of programs) {
      const { data } = await request(city, '/' + track + '/' + ids[track]);
      assert.equal(data.ready, 2);
      assert.doesNotMatch(JSON.stringify(data), /PRIVATE|preliminary_meets/);
    }
    const end = (await stats())._sum;
    assert.equal(end.measured - (start.measured ?? 0), 6);
    assert.equal(end.costMicros - (start.costMicros ?? 0n), 9750n);
    assert.deepEqual(await snapshot(), reviewed);
    assert.equal(await discoverJobs(db), 0, 'a judgment alone does not re-enqueue OCR');
  } finally {
    child.kill('SIGTERM');
    const [exit] = await done;
    mock.close();
    await db.cityAiJob.deleteMany({ where: { seasonId } });
    assert.equal(exit, 0);
  }
});
