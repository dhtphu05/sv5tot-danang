import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadCityAiDossier, openCityAiFile } from '../../src/modules/cityAi/sources';
import { r2StorageClient } from '../../src/shared/storage/r2StorageClient';

const batch = {
  id: 'extra-batch', schoolReviewUnitId: 'u', selectedApplicationIds: ['APP1'],
  schoolReviewUnit: { officialName: 'Đơn vị' }, season: { id: 'season', isActive: true },
};
const app = {
  id: 'row', code: 'APP1', seasonId: 'season', unitId: 'u', batchId: batch.id,
  label: 'Sinh viên', studentCode: '01', stage: 'CITY_REVIEW', status: 'CITY_IN_REVIEW', completed: false,
};
const one = { id: 'e1', name: 'Xác nhận.pdf', url: 'https://invalid.test/client.pdf' };
const two = { id: 'e2', name: one.name };
const decl = { id: 'd', value: 'Điểm rèn luyện', detail: '90', evidenceFiles: [one, two] };
const req = { id: 'r', title: 'Rèn luyện', declarations: [decl] };
const portal = {
  applicationId: 'APP1', status: 'under_review', reviewStage: 'CITY', submittedRevision: 2,
  criteria: [{ id: 'ethics', name: 'Đạo đức', groups: [{ requirements: [req] }], requirements: [req] }],
  otherAchievements: [{ id: 'd2', value: 'Giải thưởng', evidence: [one] }],
};
const storage = [one, two].map(({ id }) => ({
  requestedId: id, id, recordKey: id, ownerTrack: 'INDIVIDUAL', applicationId: 'APP1', inlineVersion: 'v1',
}));
function db(results: unknown[], batches: unknown[] = [batch]) {
  const sql: string[] = [];
  const params: unknown[][] = [];
  return {
    sql, params, schoolForwardingBatch: { findMany: async () => batches },
    $queryRaw: async (query: TemplateStringsArray, ...args: unknown[]) => {
      sql.push(query.join('?'));
      params.push(args);
      assert.ok(results.length, 'unexpected SQL');
      return results.shift();
    },
  };
}
function individual(payload: unknown = portal, rows = storage, extra: unknown[] = []) {
  return db([[{ hasPortal: true }], [app], [{ collection: 'student_application', key: 'APP1', payload }], rows, ...extra]);
}

test('a single bulk storage query discovers exact files in grouped and flat projections, including separate uses', async () => {
  const tx = individual();
  const dossier = await loadCityAiDossier(tx, 'INDIVIDUAL', 'row');
  assert.ok(dossier);
  assert.equal(dossier.applicationId, 'APP1');
  assert.equal(dossier.batchId, 'extra-batch');
  assert.equal(dossier.submittedRevision, 2);
  assert.deepEqual(dossier.files.map(f => [f.criterionCode, f.requirementId, f.declarationId, f.evidenceId]), [
    ['ETHICS', 'r', 'd', 'e1'], ['ETHICS', 'r', 'd', 'e2'], ['OTHER_ACHIEVEMENTS', 'other-achievements-general', 'd2', 'e1'],
  ]);
  assert.equal(dossier.files[0].declaredDetail, '90');
  assert.equal(new Set(dossier.files.map(f => f.fingerprint)).size, 3);
  assert.equal(tx.sql.length, 4);
  assert.doesNotMatch(tx.sql.at(-1)!, /AS content/i);
  assert.doesNotMatch(JSON.stringify(dossier.files), /invalid.test/);
});

test('claim lookup hashes only the requested object and retains every declaration using it', async () => {
  const tx = individual(portal, [storage[0]]);
  const selected = await loadCityAiDossier(tx, 'INDIVIDUAL', 'APP1', { evidenceId: 'e1' });
  const all = await loadCityAiDossier(individual(), 'INDIVIDUAL', 'APP1');
  assert.deepEqual(selected!.files, all!.files.filter(file => file.evidenceId === 'e1'));
  assert.deepEqual(tx.params.at(-1)![0], ['e1']);
});

test('fingerprints ignore resubmission and reviewer metadata but invalidate changed content and declaration only', async () => {
  const load = async (data: unknown, rows = storage) =>
    (await loadCityAiDossier(individual(data, rows), 'INDIVIDUAL', 'APP1'))!.files.map(f => f.fingerprint);
  const initial = await load(portal);
  assert.deepEqual(await load({ ...portal, submittedRevision: 3, reviewerNote: 'new' }), initial);
  const replaced = await load(portal, [storage[0], { ...storage[1], inlineVersion: 'v2' }]);
  assert.notEqual(replaced[1], initial[1]);
  assert.equal(replaced[0], initial[0]);
  const changed = await load({ ...portal, otherAchievements: [{ ...portal.otherAchievements[0], value: 'Mới' }] });
  assert.notEqual(changed[2], initial[2]);
  assert.equal(changed[0], initial[0]);
});

test('inactive, unselected, completed, draft and cross-dossier sources are not queued', async () => {
  for (const [source, selected] of [
    [{ ...app, completed: true }, batch],
    [app, { ...batch, selectedApplicationIds: [] }],
    [app, { ...batch, season: { ...batch.season, isActive: false } }],
  ] as const) {
    assert.equal(await loadCityAiDossier(db([[{ hasPortal: false }], [source]], [selected]), 'INDIVIDUAL', 'APP1'), null);
  }
  for (const data of [{ status: 'draft' }, { status: 'all_reviewed' }, { reviewStage: 'SCHOOL' }, { applicationId: 'other' }]) {
    assert.equal(await loadCityAiDossier(individual({ ...portal, ...data }), 'INDIVIDUAL', 'APP1'), null);
  }
});

test('portal TT and WB use only published sections and forwarded status, ignoring removed and staged files', async () => {
  for (const track of ['COLLECTIVE', 'WHITE_BIRD'] as const) {
    const schoolReview = { status: 'forwarded', seasonId: 'season', unitId: 'u', forwardingBatchId: batch.id };
    const payload = {
      schoolReview, id: 'APP1', status: track === 'COLLECTIVE' ? 'city_in_review' : 'submitted',
      tt01: { evidenceFiles: [] }, tt02: { totalMembers: 12, participatingCount: 12, evidenceFiles: [one] },
      requirements: { tt01: { evidenceFiles: [two] }, tt03: { evidenceFiles: [two] },
        wb02: { reportTitle: 'Sáng kiến', nomineePhone: 'secret', evidenceFiles: [one] } },
    };
    const load = (data: unknown) => loadCityAiDossier(db([[{ hasPortal: true }], ...(track === 'COLLECTIVE' ? [[]] : []),
      [{ key: 'APP1', payload: data }], []]), track, 'APP1');
    assert.equal(await load({ ...payload, status: 'draft' }), null);
    assert.equal(await load({ ...payload, committeeSubmittedAt: '2026-12-18' }), null);
    const dossier = await load(payload);
    assert.ok(dossier);
    assert.deepEqual(dossier.files.map(f => f.criterionCode), track === 'COLLECTIVE' ? ['TT02', 'TT03'] : ['WB02']);
    assert.doesNotMatch(JSON.stringify(dossier.files), /secret/);
    if (track === 'WHITE_BIRD') {
      assert.equal(dossier.files[0].declaredValue, 'Sáng kiến');
      const project = (await load({ ...payload, category: 'UOM_MAM' }))!.files[0];
      const officer = (await load({ ...payload, category: 'TRUYEN_LUA' }))!.files[0];
      assert.equal(project.category, 'UOM_MAM');
      assert.equal(officer.category, 'TRUYEN_LUA');
      assert.notEqual(project.fingerprint, officer.fingerprint);
    }
    else {
      assert.match(dossier.files[0].declaredValue!, /Tham gia 12.*Tổng số 12/);
      assert.equal(dossier.files[1].declaredValue, 'Tổng số 12');
    }
  }
});

test('WB02 uses bounded declaration content, WB03 references invalidate only the corresponding file', async () => {
  const load = async (documentReference: string) => {
    const payload = {
      id: 'APP1', status: 'under_review',
      schoolReview: { status: 'forwarded', seasonId: 'season', unitId: 'u', forwardingBatchId: batch.id },
      requirements: {
        wb02: { reportTitle: 'Báo cáo', leadEmail: 'secret', evidenceFiles: [one],
          officerTerms: [{ position: 'Bí thư', startMonthYear: '12/2024' }],
          annualAchievements: [{ academicYear: '2025', achievementSummary: 'Chiến dịch' }],
          impactAndResults: 'Kết quả'.repeat(600) },
        wb03: { evidenceFiles: [{ ...one, documentReference, academicYear: '2025' }, two] },
      },
    };
    const tx = db([[{ hasPortal: true }], [{ key: 'APP1', payload }], []]);
    return (await loadCityAiDossier(tx, 'WHITE_BIRD', 'APP1'))!.files;
  };
  const baseline = await load('QD-1');
  const next = await load('QD-2');
  assert.equal(baseline[0].officerTerms?.[0].position, 'Bí thư');
  assert.match(baseline[0].declaredDetail!, /Chiến dịch.*Kết quả/);
  assert.ok(baseline[0].declaredDetail!.length <= 2000);
  assert.doesNotMatch(JSON.stringify(baseline), /secret/);
  assert.match(next[1].declaredDetail!, /QD-2/);
  assert.notEqual(baseline[1].fingerprint, next[1].fingerprint);
  assert.equal(baseline[2].fingerprint, next[2].fingerprint);
});

test('WB02 fingerprints all officer term fields locally, excluding contact, notes and organizational names', async () => {
  const term = { position: 'Chi hội trưởng', unitType: 'WITH_HOI', startMonthYear: '09/2022', endMonthYear: '08/2024', isCurrent: false };
  const load = async (change: object = {}) => {
    const payload = {
      id: 'APP1', status: 'submitted', category: 'TRUYEN_LUA',
      schoolReview: { status: 'forwarded', seasonId: 'season', unitId: 'u', forwardingBatchId: batch.id },
      requirements: {
        wb02: { evidenceFiles: [one], officerTerms: [{ ...term, unit: 'private unit', notes: 'private notes', ...change }] },
        wb03: { evidenceFiles: [two] },
      },
    };
    const tx = db([[{ hasPortal: true }], [{ key: 'APP1', payload }], []]);
    return (await loadCityAiDossier(tx, 'WHITE_BIRD', 'APP1'))!.files;
  };
  const [report, other] = await load();
  assert.deepEqual(report.officerTerms, [term]);
  assert.doesNotMatch(JSON.stringify(report), /private/);
  assert.equal(other.officerTerms, undefined);
  for (const change of [{ unitType: 'WITHOUT_HOI' }, { position: 'Bí thư Chi đoàn' }, { isCurrent: true },
    { startMonthYear: '09/2021' }, { endMonthYear: '08/2025' }]) {
    const next = await load(change);
    assert.notEqual(next[0].fingerprint, report.fingerprint);
    assert.equal(next[1].fingerprint, other.fingerprint);
  }
  assert.equal((await load({ unit: 'unrelated', notes: 'updated' }))[0].fingerprint, report.fingerprint);
});

test('a missing or unsupported attachment cannot prevent analysis of another submitted file', async () => {
  const otherAchievements = [{ id: 'd', evidenceFiles: [one, { ...two, name: 'File.xls' }] }];
  const dossier = (await loadCityAiDossier(individual({ ...portal, criteria: [], otherAchievements }), 'INDIVIDUAL', 'APP1'))!;
  await assert.rejects(openCityAiFile(db([[]]), dossier, dossier.files[0]), { status: 409 });
  await assert.rejects(openCityAiFile(db([[storage[1]]]), dossier, dossier.files[1]), { status: 400 });
  const read = await openCityAiFile(db([[storage[0]], [{ content: 'JVBERi0xLjQ=' }]]), dossier, dossier.files[0]);
  assert.equal(read.fileName, one.name);
});

test('supports JSON-only projected declaration attachments while keeping removed evidence excluded', async () => {
  const tx = {
    ...db([[{ hasPortal: true }], [app], [], [storage[0]], [storage[0]], [{ content: 'JVBERi0xLjQ=' }]]),
    individualDeclarationItem: { findMany: async () => [{
      id: 'row__d', criterionCode: 'ETHICS', requirementCode: 'r',
      structuredAttributes: { originalDeclarationId: 'd', ...decl },
      evidenceLinks: [{ evidenceObjectId: 'e2', unlinkedAt: new Date() }],
    }] },
    applicationEvidenceLink: { findMany: async () => [] },
  };
  const dossier = (await loadCityAiDossier(tx, 'INDIVIDUAL', 'APP1'))!;
  assert.equal(dossier.files.length, 1);
  assert.equal(dossier.files[0].declarationId, 'd');
  assert.equal((await openCityAiFile(tx, dossier, dossier.files[0])).fileName, one.name);
});

test('open reads only the submitted ID, refuses moved or replaced storage and never falls back to a client URL', async () => {
  const dossier = (await loadCityAiDossier(individual(), 'INDIVIDUAL', 'APP1'))!;
  const tx = db([[storage[0]], [{ content: 'JVBERi0xLjQ=' }]]);
  const read = await openCityAiFile(tx, dossier, dossier.files[0]);
  assert.equal(read.mimeType, 'application/pdf');
  assert.ok(read.fileBase64?.endsWith('JVBERi0xLjQ='));
  assert.equal(read.fileUrl, undefined);
  for (const mutation of [{ inlineVersion: 'changed' }, { applicationId: 'other' }, { ownerTrack: 'WHITE_BIRD' }]) {
    await assert.rejects(openCityAiFile(db([[{ ...storage[0], ...mutation }]]), dossier, dossier.files[0]), { status: 409 });
  }
  await assert.rejects(openCityAiFile(db([]), dossier, { ...dossier.files[0], evidenceId: 'alien' }), { status: 409 });
});

test('relational records bind exact declaration IDs, reject removed links, and sign only the matching object', async t => {
  const object = {
    id: 'e1', originalFileName: one.name, currentVersionNo: 3, sha256Checksum: 'sha',
    bucketName: 'expected', objectKey: 'verified/e1', isFinalized: true, deletedAt: null, scanStatus: 'CLEAN',
  };
  t.mock.method(r2StorageClient, 'isConfigured', () => true);
  t.mock.method(r2StorageClient, 'getBucketName', () => 'expected');
  const signer = t.mock.method(r2StorageClient, 'createPresignedGetUrl', async (_request: { objectKey: string }) =>
    ({ viewUrl: 'https://signed.test/e1' }));
  for (const track of ['INDIVIDUAL', 'COLLECTIVE'] as const) {
    const individualTrack = track === 'INDIVIDUAL';
    const link = { id: 'link', evidenceObjectId: 'e1', unlinkedAt: null,
      evidenceObject: { ...object, track, individualAppId: 'row', collectiveAppId: 'row' } };
    const declaration = {
      id: 'db__d', criterionCode: 'ETHICS', requirementCode: individualTrack ? 'r' : 'TT02',
      structuredAttributes: { originalDeclarationId: 'd', evidenceFiles: [one, two] }, title: 'Đợt 1',
      evidenceLinks: [link, { ...link, evidenceObjectId: 'e2', unlinkedAt: new Date() }],
    };
    const tx = {
      ...db([[{ hasPortal: false }], [app]]),
      individualDeclarationItem: { findMany: async () => [declaration] },
      collectiveRequirementRecord: { findMany: async () => [declaration] },
      applicationEvidenceLink: { findMany: async () => [{ ...link, individualDeclarationItem: declaration }] },
    };
    const dossier = (await loadCityAiDossier(tx, track, 'APP1'))!;
    assert.equal(dossier.files.length, 1);
    assert.equal(dossier.files[0].declarationId, individualTrack ? 'd' : null);
    assert.equal((await openCityAiFile(tx, dossier, dossier.files[0])).fileUrl, 'https://signed.test/e1');
    assert.equal(signer.mock.calls.at(-1)!.arguments[0].objectKey, object.objectKey);
  }
});
