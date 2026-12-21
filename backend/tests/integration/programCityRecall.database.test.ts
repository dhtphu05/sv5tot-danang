import assert from 'node:assert/strict';
import { test } from 'node:test';
import jwt from 'jsonwebtoken';
import { getEnvironment } from '../../src/config/environment';
import { forwardedDossiers } from './forwardedDossiers.fixture';

test('city recalls and regrades forwarded collective and 9/1 applications without overwriting a decision', {
  skip: process.env.RUN_SCHOOL_CITY_EXPLANATIONS_DB_TESTS !== '1',
}, async t => {
  const { db, city, school, applicant, ids, base, original, snapshot, seasonId, unitId, opens, closes, staff } =
    await forwardedDossiers(t, '/api/v2/portal');
  const local: NodeJS.ProcessEnv = {
    ...process.env, NODE_ENV: 'development',
    SCHOOL_CITY_EXPLANATIONS: JSON.stringify(['COLLECTIVE', 'WHITE_BIRD'].map(track =>
      ({ track, seasonId, unitIds: [unitId], opensAt: opens, closesAt: closes }))),
  };
  delete local.NODE_TEST_CONTEXT;
  delete local.npm_lifecycle_event;
  t.mock.property(process, 'env', local);
  const token = (role: string) => jwt.sign({ sub: role, activeRole: role }, getEnvironment().JWT_ACCESS_SECRET);
  const committee = token('CITY_COMMITTEE');

  for (const track of ['collective', 'white-bird']) {
    const collective = track === 'collective';
    const id = collective ? ids.COLLECTIVE : ids.WHITE_BIRD;
    const url = base + '/api/v2/portal/' + track + '/applications/' + id;
    const send = (actor: string, path = '', body?: object) => fetch(url + path, {
      method: !body ? 'GET' : path ? 'POST' : 'PUT',
      headers: { Authorization: 'Bearer ' + actor, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
    });
    const read = async () => (await (await send(city)).json()).data;
    const initial = await read();
    const timestamp = new Date().toISOString();
    const pending = collective ? 'city_review_completed' : 'awaiting_committee';
    const grade = collective ? { cityRequirementReviews: { TT01: { judgment: 'suitable' } }, cityReviewCompletedAt: timestamp }
      : { wb01Judgment: 'approved', committeeSubmittedAt: timestamp, reviewedAt: timestamp };
    assert.equal((await send(city, '', { ...initial, ...grade, status: pending })).status, 200);
    if (collective) {
      assert.equal((await send(committee, '', { ...await read(), status: 'committee_pending',
        committeeDecidedAt: timestamp, committeeNotes: 'Rà soát' })).status, 200);
    }
    const submitted = await read();
    const command = { expectedSubmittedRevision: 3, expectedUpdatedAt: submitted.updatedAt, reason: 'Rà soát lại' };
    const recall = (extra = {}) => send(city, '/recall', { ...command, ...extra });
    const decided = collective ? { status: 'finalized', committeeOutcome: 'not_recognized' }
      : { status: 'not_recognized', decisionDate: timestamp, decisionNumber: '1' };
    for (const actor of [school, applicant, token('CITY_MANAGER'), committee, token('CITY_OFFICER')]) {
      assert.equal((await send(actor, '/recall', command)).status, 403);
    }
    assert.equal((await recall({ reason: '  ' })).status, 400);
    assert.equal((await recall({ requirements: {} })).status, 400);
    assert.equal((await recall({ expectedSubmittedRevision: 1 })).status, 409);
    assert.equal((await recall({ expectedUpdatedAt: 'outdated' })).status, 409);
    assert.equal((await send(city, '', initial)).status, 409);
    await db.awardSeason.update({ where: { id: seasonId }, data: { isActive: false } });
    assert.equal((await recall()).status, 409);
    await db.awardSeason.update({ where: { id: seasonId }, data: { isActive: true } });
    assert.deepEqual(await read(), submitted);

    const duplicate = await Promise.all([recall(), recall()]);
    assert.deepEqual(duplicate.map(r => r.status).sort(), [200, 409]);
    const open = await read();
    assert.deepEqual(open, (await duplicate.find(r => r.ok)!.json()).data);
    assert.equal(open.status, initial.status);
    assert.ok(open.cityRecallId);
    assert.ok(!open.cityReviewCompletedAt && !open.committeeSubmittedAt && !open.reviewedAt);
    for (const key of ['schoolReview', 'submittedRevision', 'requirements', 'cityRequirementReviews', 'committeeNotes', 'wb01Judgment']) {
      assert.deepEqual(open[key], submitted[key]);
    }
    const audit = await db.auditLogEvent.findMany({ where: { applicationId: id, actionCode: 'RECALL_PROGRAM_CITY_REVIEW' } });
    assert.equal(audit.length, 1);
    assert.equal(audit[0].actorUserId, staff[0].id);
    assert.deepEqual(audit[0].metadata, { reason: command.reason, track: collective ? 'COLLECTIVE' : 'WHITE_BIRD' });
    assert.equal((await send(committee, '', { ...submitted, ...decided })).status, 409);
    assert.equal((await send(committee, '', { ...open, ...decided })).status, 409);
    assert.equal((await send(city, '', submitted)).status, 409);
    if (collective) {
      for (const key of ['decision', 'publish', 'reopen']) {
        assert.equal((await send(committee, '/committee/' + key, { outcome: 'recognized' })).status, 409);
      }
      assert.equal((await send(city, '/review/complete', {})).status, 409);
    }
    assert.deepEqual(await read(), open);
    const change = collective ? { cityRequirementReviews: { TT01: { judgment: 'unsuitable' } } } : { wb01Judgment: 'rejected' };
    assert.equal((await send(city, '', { ...open, ...change })).status, 200);
    assert.equal((await send(city, '', { ...await read(), status: pending })).status, 200);
    assert.equal((await send(committee, '', { ...submitted, ...decided })).status, 409);
    const current = await read();
    const race = await Promise.all([
      send(committee, '', { ...current, ...decided }),
      recall({ expectedUpdatedAt: current.updatedAt }),
    ]);
    assert.deepEqual(race.map(r => r.status).sort(), [200, 409]);
    if (race[1].ok) {
      const reopened = await read();
      assert.notEqual(reopened.cityRecallId, current.cityRecallId);
      assert.equal((await send(city, '', { ...reopened, status: pending })).status, 200);
      assert.equal((await send(committee, '', { ...await read(), ...decided })).status, 200);
    }
    const closed = await read();
    assert.equal(closed.status, decided.status);
    assert.deepEqual(closed.requirements, initial.requirements);
    assert.deepEqual(closed.schoolReview, initial.schoolReview);
    assert.deepEqual(closed.cityRequirementReviews, collective ? change.cityRequirementReviews : undefined);
    if (!collective) assert.equal(closed.wb01Judgment, 'rejected');
    assert.equal((await recall({ expectedUpdatedAt: closed.updatedAt })).status, 409);
    assert.deepEqual(await read(), closed);
    if (collective) {
      assert.equal((await send(city, '/review/reopen', { ...command, expectedUpdatedAt: closed.updatedAt })).status, 409);
      assert.equal((await send(city, '/review/start', { cityRecallId: open.cityRecallId })).status, 409);
      assert.equal((await send(committee, '/committee/publish', { cityRecallId: closed.cityRecallId })).status, 200);
      const published = await read();
      assert.equal(published.finalResult.outcome, 'not_recognized');
      assert.equal((await recall({ expectedUpdatedAt: published.updatedAt })).status, 409);
    }
  }
  const after = await snapshot();
  assert.deepEqual(after.batches, original.batches);
  assert.deepEqual(after.individual, original.individual);
});
