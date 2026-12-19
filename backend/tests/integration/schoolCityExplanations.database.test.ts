import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { forwardedDossiers, programs } from './forwardedDossiers.fixture';

test('school and city staff resolve explanations without rewriting the forwarded dossier', {
  skip: process.env.RUN_SCHOOL_CITY_EXPLANATIONS_DB_TESTS !== '1',
}, async (t) => {
  const {
    db, tag, seasonId, unitId, institutionId, ids, before, opens, closes, examplePdf, relationalId,
    city, school, otherStaff, outside, applicant, request, staff, student, snapshot, original,
  } = await forwardedDossiers(t, '/api/v2/school-city-explanations');
  delete process.env.SCHOOL_CITY_EXPLANATIONS;
  delete process.env.SCHOOL_CITY_EXPLANATIONS_PAUSED;
  const options = programs.map(({ track }) => ({
    seasonId, track, unitIds: [unitId], opensAt: opens.toISOString(), closesAt: closes.toISOString(),
  }));
  const enable = () => { process.env.SCHOOL_CITY_EXPLANATIONS = JSON.stringify(options); };

  for (const { track, criterionCode } of programs) {
    const applicationId = ids[track];
    const queue = `?track=${track}&seasonId=${seasonId}`;
    const suffix = queue + '&applicationId=' + applicationId;
    const payload = {
      track, applicationId, criterionCode, evidenceId: applicationId + 'a',
      ...(track === 'INDIVIDUAL' ? { requirementId: 'req', declarationId: 'decl' } : {}),
      forwardingBatchId: original.batches.find((batch: { track: string }) => batch.track === track)!.id,
      submittedRevision: track === 'INDIVIDUAL' ? 1 : 3,
      question: 'Đề nghị làm rõ nội dung theo quy chế.', requestId: randomUUID(),
    };
    delete process.env.SCHOOL_CITY_EXPLANATIONS;
    assert.equal((await request(city, '', payload)).ok, false);
    enable();
    const detail = await request(city, suffix);
    assert.equal(detail.data?.capabilities?.canRequest, true, JSON.stringify(detail));
    assert.equal(detail.data.capabilities.forwardingBatchId, payload.forwardingBatchId);
    assert.equal(detail.data.capabilities.submittedRevision, payload.submittedRevision);
    assert.equal((await request(school, '', payload)).ok, false);
    assert.equal((await request(applicant, suffix)).status, 403);
    for (const mismatch of [
      { evidenceId: 'unknown' }, { applicationId: 'unforwarded' }, { submittedRevision: 8 },
      { forwardingBatchId: 'elsewhere' }, { question: '  ' }, { file: 'unexpected' },
    ]) {
      const bad = await request(city, '', { ...payload, ...mismatch });
      assert.ok(bad.status >= 400 && bad.status < 500, JSON.stringify(bad));
    }

    const [opened, retry] = await Promise.all([request(city, '', payload), request(city, '', payload)]);
    assert.equal(opened.success, true, JSON.stringify(opened));
    const { id } = opened.data;
    assert.equal(retry.data?.id, id, JSON.stringify(retry));
    assert.equal((await request(city, '', { ...payload, requestId: randomUUID() })).status, 409);
    const questionB = { ...payload, evidenceId: applicationId + 'b', requestId: randomUUID() };
    const second = await request(city, '', questionB);
    assert.equal(second.success, true, JSON.stringify(second));
    assert.notEqual(second.data.id, id);
    assert.equal(second.data.fileName, opened.data.fileName);
    for (const actor of [school, city]) {
      const list = await request(actor, queue);
      assert.equal(list.data?.items.length, 2, JSON.stringify(list));
      assert.equal(list.data.items[0].question, undefined);
    }
    assert.equal((await request(outside, suffix)).data?.items?.length ?? 0, 0);
    assert.equal((await request(outside, queue)).data?.items?.length ?? 0, 0);
    assert.equal((await request(school, suffix)).data.items[0].status, 'REQUESTED');
    const originalFile = '/' + id + '/evidence';
    for (const actor of [city, school]) {
      const file = await request(actor, originalFile);
      assert.equal(file.data?.base64Content, examplePdf, JSON.stringify(file));
    }
    for (const actor of [outside, applicant]) {
      const file = await request(actor, originalFile);
      assert.ok([403, 404].includes(file.status));
      assert.equal(file.data?.base64Content, undefined);
    }
    const send = '/' + id + '/response';
    const response = { text: 'Đối chiếu với bản gốc.', requestId: randomUUID() };
    for (const actor of [city, outside, applicant]) assert.equal((await request(actor, send, response)).ok, false);
    for (const wrong of [{ text: '  ' }, { attachedEvidenceIds: ['invalid'] }, { url: 'invalid' }, { text: 'x'.repeat(5001) }]) {
      assert.equal((await request(school, send, { ...response, ...wrong })).status, 400);
    }
    process.env.SCHOOL_CITY_EXPLANATIONS_PAUSED = 'true';
    assert.equal((await request(school, send, response)).ok, false);
    assert.equal((await request(school, suffix)).data.items[0].canRespond, false);
    delete process.env.SCHOOL_CITY_EXPLANATIONS_PAUSED;
    const otherResponse = { text: 'Cán bộ thứ hai.', requestId: randomUUID() };
    const writes = await Promise.all([request(school, send, response), request(otherStaff, send, otherResponse)]);
    assert.deepEqual(writes.map(result => result.status).sort(), [200, 409]);
    const [actor, answer] = writes[0].ok ? [school, response] : [otherStaff, otherResponse];
    assert.equal((await request(actor, send, answer)).data?.id, id);
    const cityView = await request(city, suffix);
    const received = cityView.data.items.find((item: { id: string }) => item.id === id);
    assert.equal(received.responseText, answer.text);
    assert.equal(received.canResolve, true);
    assert.equal(cityView.data.capabilities.canAdvance, false);
    const resolution = { note: 'Đã xem xét nội dung giải trình.', requestId: randomUUID() };
    assert.equal((await request(school, '/' + id + '/resolve', resolution)).ok, false);
    for (let n = 0; n < 2; n++) {
      const done = await request(city, '/' + id + '/resolve', resolution);
      assert.equal(done.data?.status, 'RESOLVED', JSON.stringify(done));
    }

    await db.schoolCityExplanation.update({ where: { id: second.data.id }, data: { closesAt: new Date(Date.now() - 1000) } });
    assert.equal((await request(school, '/' + second.data.id + '/response', { ...response, requestId: randomUUID() })).status, 409);
    const expired = (await request(city, suffix)).data;
    assert.equal(expired.items.find((i: { id: string }) => i.id === second.data.id).status, 'EXPIRED');
    assert.equal(expired.capabilities.canAdvance, false);
    const closure = await request(city, '/' + second.data.id + '/resolve', { ...resolution, requestId: randomUUID() });
    assert.equal(closure.data?.status, 'RESOLVED', JSON.stringify(closure));
    assert.equal((await request(city, suffix)).data.capabilities.canAdvance, true);
    assert.equal(await db.auditLogEvent.count({ where: { entityId: id, entityType: 'SchoolCityExplanation' } }), 3);
    assert.deepEqual(await snapshot(), original);
  }

  // The same forwarded batch can contain both portal and relational collectives.
  const batch = original.batches.find((row: { track: string }) => row.track === 'COLLECTIVE')!;
  await db.collectiveUnit.create({ data: {
    id: relationalId, code: relationalId, officialName: 'Chi hội mẫu', collectiveType: 'CHI_HOI',
    schoolReviewUnitId: unitId, institutionId, facultyOrParentName: 'Khoa mẫu',
  } });
  const group = await db.collectiveApplication.create({ data: {
    id: relationalId, applicationCode: 'CODE-' + tag, seasonId, institutionId, schoolReviewUnitId: unitId,
    collectiveUnitId: relationalId, preparerUserId: student.id, collectiveNameSnapshot: 'Chi hội mẫu',
    collectiveTypeSnapshot: 'CHI_HOI', academicYear: '2025–2026', workflowStatus: 'CITY_IN_REVIEW',
    forwardingBatchId: batch.id, submittedToCityAt: before, totalMembers: 20, recognizedMembers: 8,
  } });
  const criterion = await db.collectiveRequirementRecord.create({ data: {
    collectiveApplicationId: group.id, requirementCode: 'TT03', selfStatus: 'READY',
  } });
  const file = await db.evidenceObject.create({ data: {
    track: 'COLLECTIVE', ownerUserId: student.id, collectiveAppId: group.id, originalFileName: 'TT03.pdf',
    extension: 'pdf', mimeType: 'application/pdf', sizeBytes: 100, sha256Checksum: tag, bucketName: 'test',
    objectKey: tag, isFinalized: true, scanStatus: 'CLEAN',
  } });
  const link = await db.applicationEvidenceLink.create({ data: {
    collectiveRequirementId: criterion.id, evidenceObjectId: file.id, linkedByUserId: student.id,
  } });
  const ask = {
    track: 'COLLECTIVE', applicationId: group.id, forwardingBatchId: batch.id, submittedRevision: 1,
    criterionCode: 'TT03', evidenceId: file.id, requestId: randomUUID(), question: 'Đề nghị làm rõ tỷ lệ theo danh sách.',
  };
  assert.equal((await request(city, '', { ...ask, criterionCode: 'TT02' })).ok, false);
  const asked = await request(city, '', ask);
  assert.equal(asked.data?.status, 'REQUESTED', JSON.stringify(asked));
  const detailPrefix = '?track=COLLECTIVE&applicationId=';
  assert.equal((await request(city, detailPrefix + group.id)).data.capabilities.canAdvance, false);
  assert.equal((await request(city, detailPrefix + ids.COLLECTIVE)).data.capabilities.canAdvance, true);
  const reply = { text: 'Có 8 thành viên đạt trên tổng số 20.', requestId: randomUUID() };
  assert.equal((await request(school, '/' + asked.data.id + '/response', reply)).data.status, 'RESPONDED');
  const done = { note: 'Đã đối chiếu.', requestId: randomUUID() };
  assert.equal((await request(city, '/' + asked.data.id + '/resolve', done)).data.status, 'RESOLVED');
  assert.equal((await request(city, detailPrefix + group.id)).data.capabilities.canAdvance, true);
  assert.deepEqual(await db.collectiveApplication.findUnique({ where: { id: group.id } }), group);
  assert.deepEqual(await db.collectiveRequirementRecord.findUnique({ where: { id: criterion.id } }), criterion);
  assert.deepEqual(await db.applicationEvidenceLink.findUnique({ where: { id: link.id } }), link);
  assert.deepEqual(await snapshot(), original);

  const schoolId = staff[1].id;
  await db.userRoleAssignment.updateMany({ where: { userId: schoolId }, data: { isActive: false } });
  const revoked = await request(school, '?track=INDIVIDUAL&seasonId=' + seasonId);
  assert.ok([401, 403].includes(revoked.status));
  assert.equal(revoked.data?.items, undefined);
});
